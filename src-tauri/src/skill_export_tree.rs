//! Strict shared representation of a selected subtree. Paths are relative and
//! every parent directory is explicit, even when the ZIP omitted its entry.
use crate::{backup_fs, AppError};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    ffi::CString,
    fs::{self, File},
    io::{Cursor, Read, Write},
    os::unix::{
        fs::{MetadataExt, PermissionsExt},
        io::{AsRawFd, FromRawFd},
    },
    path::Path,
};
use unicode_normalization::UnicodeNormalization;
use walkdir::WalkDir;
use zip::ZipArchive;

const MAX_SOURCE_BYTES: usize = 128 * 1024 * 1024;
const MAX_FILE: u64 = 64 * 1024 * 1024;
const MAX_BYTES: u64 = 512 * 1024 * 1024;
const MAX_ENTRIES: usize = 20_000;
const MAX_PATH_BYTES: usize = 2048;

fn limit() -> AppError {
    AppError::new(
        "skill_export_limit",
        "文件、源码包或条目数量超限，请拆分后重试。",
    )
}

fn invalid(path: &str) -> AppError {
    AppError::new(
        "skill_export_unsafe",
        format!("技能含缺失、重复、嵌套或不安全的文件，请检查 {path}。"),
    )
}

pub(crate) fn check_total(bytes: u64, entries: usize) -> Result<(), AppError> {
    if entries > MAX_ENTRIES || bytes > MAX_BYTES {
        return Err(limit());
    }
    Ok(())
}

pub(crate) fn name_key(value: &str) -> String {
    value
        .nfc()
        .collect::<String>()
        .to_lowercase()
        .nfc()
        .collect()
}

pub(crate) fn validate_name(name: &str) -> Result<(), AppError> {
    if !safe_component(name) || sensitive(name) {
        return Err(invalid(name));
    }
    Ok(())
}

fn safe_component(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 255
        && !value.ends_with(['.', ' '])
        && !value.contains(['/', '\\', ':'])
        && !value.chars().any(char::is_control)
        && !value
            .chars()
            .any(|ch| matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
}

fn sensitive(name: &str) -> bool {
    let value = name.to_ascii_lowercase();
    matches!(
        value.as_str(),
        ".git"
            | ".hg"
            | ".svn"
            | ".env"
            | ".npmrc"
            | ".netrc"
            | ".pypirc"
            | ".ssh"
            | ".aws"
            | ".gnupg"
            | "id_rsa"
            | "id_dsa"
            | "id_ed25519"
            | "id_ecdsa"
            | "credentials.json"
    ) || value.starts_with(".srt-")
        || (value.starts_with(".env.") && value != ".env.example")
        || [".p12", ".pfx", ".pem", ".key"]
            .iter()
            .any(|ext| value.ends_with(ext))
}

fn safe_relative(path: &str) -> bool {
    path.len() <= MAX_PATH_BYTES && path.split('/').all(safe_component)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TreeEntry {
    pub(crate) bytes: Option<Vec<u8>>,
    pub(crate) exec: u32,
}

impl TreeEntry {
    pub(crate) fn mode(&self) -> u32 {
        if self.bytes.is_some() {
            0o644 | self.exec
        } else {
            0o755
        }
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct SkillTree {
    pub(crate) entries: BTreeMap<String, TreeEntry>,
    bytes: u64,
    pub(crate) missing_permissions: bool,
}

impl SkillTree {
    pub(crate) fn skill_md(&self) -> &[u8] {
        self.entries["SKILL.md"]
            .bytes
            .as_deref()
            .expect("verified skill")
    }

    pub(crate) fn byte_len(&self) -> u64 {
        self.bytes
    }

    pub(crate) fn len(&self) -> usize {
        self.entries.len()
    }

    pub(crate) fn digest(&self) -> String {
        let mut hash = Sha256::new();
        hash.update(b"skill-tree-v1");
        for (path, item) in &self.entries {
            hash.update((path.len() as u64).to_be_bytes());
            hash.update(path.as_bytes());
            hash.update([u8::from(item.bytes.is_some())]);
            hash.update(item.exec.to_be_bytes());
            if let Some(bytes) = &item.bytes {
                hash.update((bytes.len() as u64).to_be_bytes());
                hash.update(bytes);
            }
        }
        hex::encode(hash.finalize())
    }

    // Retain the old installation digest solely for comparing legacy records.
    pub(crate) fn canonical_hash(&self) -> String {
        let mut files = self.entries.iter().collect::<Vec<_>>();
        files.sort_by(|(a, _), (b, _)| a.split('/').cmp(b.split('/')));
        let mut hash = Sha256::new();
        for (path, item) in files {
            if let Some(bytes) = &item.bytes {
                hash.update(path.as_bytes());
                hash.update(bytes);
            }
        }
        hex::encode(hash.finalize())
    }

    /// Destination must be a new, empty directory inside the installer's private staging area.
    pub(crate) fn write_to(&self, path: &Path) -> Result<(), AppError> {
        let root = backup_fs::open_directory_path(path)?;
        if fs::read_dir(path)?.next().is_some() {
            return Err(invalid("staging"));
        }
        for (name, item) in &self.entries {
            let (dir, leaf) = parent_for(&root, name)?;
            if let Some(bytes) = &item.bytes {
                let mut file = backup_fs::open_new_file_at(&dir, leaf)?;
                file.write_all(bytes)?;
                file.set_permissions(fs::Permissions::from_mode(item.mode()))?;
                file.sync_all()?;
            } else {
                backup_fs::mkdir_at(&dir, leaf)?;
            }
        }
        root.sync_all()?;
        Ok(())
    }
}

fn parent_for<'a>(root: &File, relative: &'a str) -> Result<(File, &'a str), AppError> {
    let mut dir = root.try_clone()?;
    let mut parts = relative.split('/').peekable();
    while let Some(part) = parts.next() {
        if parts.peek().is_none() {
            return Ok((dir, part));
        }
        dir = backup_fs::open_directory_at(&dir, part)?;
    }
    Err(invalid(relative))
}

/// Caller supplies a single, previously validated component. Never resolve a
/// symlink or block on a FIFO that appeared after directory enumeration.
pub(crate) fn open_regular(dir: &File, leaf: &str) -> Result<File, AppError> {
    if leaf.contains('/') || leaf == ".." || leaf == "." {
        return Err(invalid(leaf));
    }
    let name = CString::new(leaf).map_err(|_| invalid(leaf))?;
    // SAFETY: dir remains open and the component is NUL terminated.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    // SAFETY: openat returned an owned descriptor above.
    let file = unsafe { File::from_raw_fd(fd) };
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.nlink() != 1 {
        return Err(invalid(leaf));
    }
    Ok(file)
}

#[derive(Default)]
struct Builder {
    tree: SkillTree,
    names: HashMap<String, String>,
    explicit: HashSet<String>,
}

impl Builder {
    fn add(&mut self, path: &str, entry: TreeEntry) -> Result<(), AppError> {
        if !safe_relative(path)
            || path.split('/').any(sensitive)
            || !self.explicit.insert(path.to_owned())
            || (path != "SKILL.md"
                && path
                    .rsplit('/')
                    .next()
                    .is_some_and(|s| s.eq_ignore_ascii_case("SKILL.md")))
        {
            return Err(invalid(path));
        }
        for end in path
            .match_indices('/')
            .map(|(offset, _)| offset)
            .chain([path.len()])
        {
            let current = &path[..end];
            let spelling = self
                .names
                .entry(name_key(current))
                .or_insert_with(|| current.to_owned());
            if spelling != current {
                return Err(invalid(path));
            }
            // Implicit ancestors are directories. An explicit file at the same
            // path in either insertion order would otherwise shadow its children.
            if let Some(previous) = self.tree.entries.get(current) {
                if previous.bytes.is_some() || (end == path.len() && entry.bytes.is_some()) {
                    return Err(invalid(path));
                }
            } else if end < path.len() {
                self.tree.entries.insert(
                    current.to_owned(),
                    TreeEntry {
                        bytes: None,
                        exec: 0,
                    },
                );
            }
            check_total(self.tree.bytes, self.tree.len())?;
        }
        self.tree.entries.insert(path.to_owned(), entry);
        check_total(self.tree.bytes, self.tree.len())
    }

    fn file(
        &mut self,
        path: &str,
        mut reader: impl Read,
        size: u64,
        mode: Option<u32>,
    ) -> Result<(), AppError> {
        if size > MAX_FILE || size > MAX_BYTES - self.tree.bytes {
            return Err(limit());
        }
        let mut bytes = vec![0; size as usize];
        reader.read_exact(&mut bytes)?;
        // Read through EOF so ZIP CRC and expanded size are both checked.
        if reader.read(&mut [0u8; 1])? != 0 {
            return Err(invalid(path));
        }
        self.tree.bytes += size;
        self.tree.missing_permissions |= mode.is_none();
        self.add(
            path,
            TreeEntry {
                bytes: Some(bytes),
                exec: mode.unwrap_or(0) & 0o111,
            },
        )
    }

    fn directory(&mut self, path: &str) -> Result<(), AppError> {
        self.add(
            path,
            TreeEntry {
                bytes: None,
                exec: 0,
            },
        )
    }

    fn finish(self) -> Result<SkillTree, AppError> {
        if self
            .tree
            .entries
            .get("SKILL.md")
            .is_none_or(|e| e.bytes.is_none())
        {
            return Err(invalid("SKILL.md"));
        }
        Ok(self.tree)
    }
}

pub(crate) fn read_directory(path: &Path) -> Result<SkillTree, AppError> {
    let root = backup_fs::open_directory_path(path)?;
    let identity = backup_fs::identity_from_metadata(&root.metadata()?)?;
    let mut builder = Builder::default();
    for item in WalkDir::new(path).follow_root_links(false).min_depth(1) {
        let item = item.map_err(|_| invalid("directory"))?;
        let relative = item
            .path()
            .strip_prefix(path)
            .ok()
            .and_then(Path::to_str)
            .ok_or_else(|| invalid("path"))?;
        if !safe_relative(relative) || relative.split('/').any(sensitive) {
            return Err(invalid(relative));
        }
        let (directory, leaf) = parent_for(&root, relative)?;
        if item.file_type().is_dir() {
            backup_fs::open_directory_at(&directory, leaf)?;
            builder.directory(relative)?;
        } else if item.file_type().is_file() {
            let file = open_regular(&directory, leaf)?;
            let meta = file.metadata()?;
            builder.file(relative, &file, meta.len(), Some(meta.mode()))?;
            let after = file.metadata()?;
            if (meta.mtime(), meta.mtime_nsec(), meta.len())
                != (after.mtime(), after.mtime_nsec(), after.len())
            {
                return Err(invalid(relative));
            }
        } else {
            return Err(invalid(relative));
        }
    }
    if identity != backup_fs::identity_from_path(path)? {
        return Err(invalid("directory"));
    }
    builder.finish()
}

// GitHub archives fitting our size and entry limits need neither ZIP64 nor
// multi-disk fields. Count raw directory rows before the parser deduplicates them.
pub(crate) fn archive_count(bytes: &[u8]) -> Result<usize, AppError> {
    if bytes.len() > MAX_SOURCE_BYTES || bytes.len() < 22 {
        return Err(limit());
    }
    let end = bytes.len() - 22;
    let offset = (end.saturating_sub(u16::MAX as usize)..=end)
        .rev()
        .find(|&i| {
            bytes[i..].starts_with(b"PK\x05\x06")
                && u16::from_le_bytes([bytes[i + 20], bytes[i + 21]]) as usize == end - i
        })
        .ok_or_else(|| invalid("ZIP"))?;
    let field = |n: usize| u16::from_le_bytes([bytes[offset + n], bytes[offset + n + 1]]) as usize;
    let count = field(10);
    let size = u32::from_le_bytes(
        bytes[offset + 12..offset + 16]
            .try_into()
            .expect("end record"),
    ) as usize;
    let start = u32::from_le_bytes(
        bytes[offset + 16..offset + 20]
            .try_into()
            .expect("end record"),
    ) as usize;
    if count == 0
        || count > MAX_ENTRIES
        || field(4) != 0
        || field(6) != 0
        || field(8) != count
        || start.checked_add(size) != Some(offset)
    {
        return Err(limit());
    }
    let mut cursor = start;
    for _ in 0..count {
        if cursor + 46 > offset || !bytes[cursor..].starts_with(b"PK\x01\x02") {
            return Err(invalid("ZIP"));
        }
        let length =
            |n: usize| u16::from_le_bytes([bytes[cursor + n], bytes[cursor + n + 1]]) as usize;
        if length(28) > MAX_PATH_BYTES {
            return Err(limit());
        }
        cursor += 46 + length(28) + length(30) + length(32);
    }
    if cursor != offset {
        return Err(invalid("ZIP"));
    }
    Ok(count)
}

pub(crate) fn read_archive(bytes: &[u8], path: &str) -> Result<SkillTree, AppError> {
    let prefix = if path == "." {
        String::new()
    } else if safe_relative(path) {
        format!("{path}/")
    } else {
        return Err(invalid(path));
    };
    let count = archive_count(bytes)?;
    let mut archive = ZipArchive::new(Cursor::new(bytes))?;
    if archive.len() != count || archive.has_overlapping_files()? {
        return Err(invalid("ZIP"));
    }
    let mut builder = Builder::default();
    let mut root = None;
    let mut declared = 0_u64;
    for index in 0..count {
        let mut item = archive.by_index(index)?;
        let name = item.name()?.into_owned();
        let (first, rest) = name.split_once('/').ok_or_else(|| invalid(&name))?;
        if !safe_component(first) || root.get_or_insert_with(|| first.to_owned()) != first {
            return Err(invalid(&name));
        }
        let directory = item.is_dir();
        let raw = rest.strip_suffix('/').unwrap_or(rest);
        if (!rest.is_empty() && !safe_relative(raw)) || directory != name.ends_with('/') {
            return Err(invalid(&name));
        }
        declared = declared.checked_add(item.size()).ok_or_else(limit)?;
        check_total(declared, count)?;
        let mode = item.unix_mode();
        let kind = mode.unwrap_or(0) & 0o170000;
        if rest.is_empty() || (!prefix.is_empty() && directory && prefix.starts_with(rest)) {
            if !directory
                || item.encrypted()
                || item.is_symlink()
                || item.size() != 0
                || (kind != 0 && kind != 0o040000)
            {
                return Err(invalid(&name));
            }
            continue;
        }
        let Some(relative) = rest.strip_prefix(&prefix) else {
            if !prefix.is_empty() && !directory && prefix.starts_with(&format!("{rest}/")) {
                return Err(invalid(&name));
            }
            continue;
        };
        if item.encrypted()
            || item.is_symlink()
            || (kind != 0 && kind != if directory { 0o040000 } else { 0o100000 })
        {
            return Err(invalid(&name));
        }
        let size = item.size();
        if directory {
            if size != 0 {
                return Err(invalid(&name));
            }
            builder.directory(relative.trim_end_matches('/'))?;
        } else {
            builder.file(relative, &mut item, size, mode)?;
        }
    }
    builder.finish()
}

#[cfg(test)]
#[path = "skill_export_tree_tests.rs"]
mod skill_export_tree_tests;
