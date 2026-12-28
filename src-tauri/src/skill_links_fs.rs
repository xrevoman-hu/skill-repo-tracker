//! Filesystem operations used only by explicit skill-link actions. All writes
//! are relative to a pinned directory, and none replace an existing name.
use crate::{
    backup_fs::{
        entry_exists_at, identity_at, identity_from_metadata, identity_from_path, mkdir_at,
        open_directory_at, open_directory_path, open_new_file_at, unlink_at,
    },
    validate_skill_directory_name, AppError,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::CString,
    fs::{self, File, Metadata, Permissions},
    io::{self, Read, Write},
    os::unix::{
        ffi::OsStrExt,
        fs::{MetadataExt, PermissionsExt},
        io::{AsRawFd, FromRawFd},
    },
    path::{Component, Path, PathBuf},
};
use walkdir::WalkDir;

pub(crate) fn changed() -> AppError {
    AppError::new(
        "skill_link_changed",
        "目录、链接、文件内容或登记已变化，请重新检查。原有项目不会被覆盖。",
    )
}

pub(crate) fn safe_name(value: &str) -> Result<(), AppError> {
    validate_skill_directory_name(value).map_err(|_| changed())?;
    if value.starts_with(".srt-") {
        return Err(changed());
    }
    Ok(())
}

fn c_name(name: &str) -> Result<CString, AppError> {
    validate_skill_directory_name(name).map_err(|_| changed())?;
    CString::new(name).map_err(|_| changed())
}

fn stamp(m: &Metadata) -> String {
    // birth time prevents a recreated link with a recycled inode being
    // treated as the one we published. Never use target metadata here.
    format!("{}:{}:{:?}", m.dev(), m.ino(), m.created().ok())
}

pub(crate) fn optional_metadata(path: &Path) -> Result<Option<Metadata>, AppError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

pub(crate) struct Dir {
    pub(crate) path: PathBuf,
    fd: File,
    pub(crate) id: String,
    mode: u32,
}

impl Dir {
    fn from_file(path: PathBuf, fd: File) -> Result<Self, AppError> {
        let meta = fd.metadata()?;
        if identity_from_metadata(&meta)? != identity_from_path(&path)? {
            return Err(changed());
        }
        Ok(Self {
            path,
            fd,
            id: stamp(&meta),
            mode: meta.mode() & 0o7777,
        })
    }

    pub(crate) fn lookup(path: &Path, create: bool) -> Result<Option<Self>, AppError> {
        if !path.is_absolute()
            || path
                .components()
                .any(|part| matches!(part, Component::ParentDir))
        {
            return Err(changed());
        }
        let mut folder = Self::from_file("/".into(), open_directory_path(Path::new("/"))?)?;
        for part in path.components() {
            if let Component::Normal(name) = part {
                let name = name.to_str().ok_or_else(changed)?;
                if !entry_exists_at(&folder.fd, name)? {
                    if !create {
                        return Ok(None);
                    }
                    mkdir_at(&folder.fd, name)?;
                }
                folder = folder.subdir(name)?;
            }
        }
        Ok(Some(folder))
    }

    pub(crate) fn open_root(path: &Path) -> Result<Self, AppError> {
        Self::lookup(path, false)?.ok_or_else(changed)
    }

    pub(crate) fn prepare(path: &Path) -> Result<Self, AppError> {
        Self::lookup(path, true)?.ok_or_else(changed)
    }

    pub(crate) fn check(&self) -> Result<(), AppError> {
        if identity_from_metadata(&self.fd.metadata()?)? != identity_from_path(&self.path)?
            || stamp(&fs::symlink_metadata(&self.path)?) != self.id
        {
            return Err(changed());
        }
        Ok(())
    }

    fn subdir(&self, name: &str) -> Result<Self, AppError> {
        c_name(name)?;
        let fd = open_directory_at(&self.fd, name)?;
        if identity_at(&self.fd, name)? != identity_from_metadata(&fd.metadata()?)? {
            return Err(changed());
        }
        Self::from_file(self.path.join(name), fd)
    }

    pub(crate) fn make(&self, name: &str) -> Result<Self, AppError> {
        self.check()?;
        c_name(name)?;
        mkdir_at(&self.fd, name)?;
        self.subdir(name)
    }

    fn parent(&self, relative: &Path) -> Result<Self, AppError> {
        let mut cursor = Self::from_file(self.path.clone(), self.fd.try_clone()?)?;
        for part in relative.parent().ok_or_else(changed)?.components() {
            match part {
                Component::Normal(word) => {
                    cursor = cursor.subdir(word.to_str().ok_or_else(changed)?)?
                }
                _ => return Err(changed()),
            }
        }
        Ok(cursor)
    }

    pub(crate) fn create_link(&self, name: &str, path: &Path) -> Result<(), AppError> {
        self.check()?;
        let name = c_name(name)?;
        let target = CString::new(path.as_os_str().as_bytes()).map_err(|_| changed())?;
        // SAFETY: Both C strings and the pinned directory live through the call.
        let result =
            unsafe { libc::symlinkat(target.as_ptr(), self.fd.as_raw_fd(), name.as_ptr()) };
        if result != 0 {
            return Err(io::Error::last_os_error().into());
        }
        self.fd.sync_all()?;
        self.check()
    }

    pub(crate) fn move_to(&self, from: &str, dest: &Dir, to: &str) -> Result<(), AppError> {
        self.check()?;
        dest.check()?;
        let src = c_name(from)?;
        let target = c_name(to)?;
        #[cfg(target_os = "macos")]
        // SAFETY: Both names are single components; both descriptors are owned.
        let rc = unsafe {
            libc::renameatx_np(
                self.fd.as_raw_fd(),
                src.as_ptr(),
                dest.fd.as_raw_fd(),
                target.as_ptr(),
                libc::RENAME_EXCL,
            )
        };
        #[cfg(target_os = "linux")]
        // SAFETY: Same guarantees as the macOS exclusive rename above.
        let rc = unsafe {
            libc::renameat2(
                self.fd.as_raw_fd(),
                src.as_ptr(),
                dest.fd.as_raw_fd(),
                target.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        let rc = -1;
        if rc != 0 {
            return Err(io::Error::last_os_error().into());
        }
        self.fd.sync_all()?;
        dest.fd.sync_all()?;
        self.check()?;
        dest.check()
    }

    pub(crate) fn entry(&self, name: &str) -> Result<Option<Identity>, AppError> {
        self.check()?;
        c_name(name)?;
        let path = self.path.join(name);
        let Some(meta) = optional_metadata(&path)? else {
            return Ok(None);
        };
        let target = if meta.file_type().is_symlink() {
            Some(fs::read_link(&path)?)
        } else {
            None
        };
        let directory = meta.is_dir();
        let value = Identity {
            id: stamp(&meta),
            target,
            directory,
            // Folder link counts change when an empty child is removed
            // during cleanup. For symlinks a second name is never allowed.
            links: if directory { 0 } else { meta.nlink() },
        };
        self.check()?;
        if stamp(&fs::symlink_metadata(&path)?) != value.id {
            return Err(changed());
        }
        Ok(Some(value))
    }

    pub(crate) fn clear_link(&self, name: &str, expected: &Identity) -> Result<(), AppError> {
        if expected.target.is_none() || self.entry(name)?.as_ref() != Some(expected) {
            return Err(changed());
        }
        unlink_at(&self.fd, name, 0)?;
        self.fd.sync_all()?;
        Ok(())
    }

    pub(crate) fn clear_empty(&self, name: &str, id: &str) -> Result<(), AppError> {
        self.check()?;
        if self.subdir(name)?.id != id {
            return Err(changed());
        }
        unlink_at(&self.fd, name, libc::AT_REMOVEDIR)?;
        self.fd.sync_all()?;
        Ok(())
    }

    pub(crate) fn write_note(&self, bytes: &[u8]) -> Result<(), AppError> {
        self.check()?;
        let mut file = open_new_file_at(&self.fd, "manifest.json")?;
        file.write_all(bytes)?;
        file.sync_all()?;
        self.fd.sync_all()?;
        self.check()
    }

    pub(crate) fn verify_note(&self, expected: &str) -> Result<(), AppError> {
        self.check()?;
        let mut bytes = Vec::new();
        self.read_regular("manifest.json")?
            .take(expected.len() as u64 + 1)
            .read_to_end(&mut bytes)?;
        if bytes != expected.as_bytes() {
            return Err(changed());
        }
        self.check()
    }

    fn read_regular(&self, name: &str) -> Result<File, AppError> {
        let name = c_name(name)?;
        // SAFETY: the supplied fd and the NUL-terminated name outlive openat.
        let fd = unsafe {
            libc::openat(
                self.fd.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_CLOEXEC | libc::O_NOFOLLOW | libc::O_NONBLOCK,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error().into());
        }
        // SAFETY: openat returned ownership of this descriptor exactly once.
        let result = unsafe { File::from_raw_fd(fd) };
        let meta = result.metadata()?;
        if !meta.is_file() || meta.nlink() != 1 || meta.mode() & 0o7000 != 0 {
            return Err(changed());
        }
        Ok(result)
    }
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub(crate) struct Identity {
    pub(crate) id: String,
    pub(crate) target: Option<PathBuf>,
    pub(crate) directory: bool,
    links: u64,
}

impl Identity {
    pub(crate) fn points_to(&self, path: &Path) -> bool {
        self.links == 1 && self.target.as_deref() == Some(path)
    }
}

#[derive(Serialize)]
struct Item {
    relative: PathBuf,
    id: String,
    mode: u32,
    file: bool,
    content: String,
}

fn item_name(path: &Path) -> Result<&str, AppError> {
    path.file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(changed)
}

fn scan(root: &Dir) -> Result<Vec<Item>, AppError> {
    root.check()?;
    let mut result = Vec::new();
    for entry in WalkDir::new(&root.path)
        .follow_links(false)
        .min_depth(1)
        .sort_by_file_name()
    {
        let entry = entry.map_err(|_| changed())?;
        let relative = entry
            .path()
            .strip_prefix(&root.path)
            .map_err(|_| changed())?
            .to_path_buf();
        let dir = root.parent(&relative)?;
        let name = item_name(&relative)?;
        let (meta, content) = if entry.file_type().is_dir() {
            (dir.subdir(name)?.fd.metadata()?, String::new())
        } else if entry.file_type().is_file() {
            let mut read = dir.read_regular(name)?;
            let mut digest = Sha256::new();
            io::copy(&mut read, &mut digest)?;
            (read.metadata()?, hex::encode(digest.finalize()))
        } else {
            return Err(changed());
        };
        if meta.mode() & 0o7000 != 0 {
            return Err(changed());
        }
        result.push(Item {
            relative,
            id: stamp(&meta),
            mode: meta.mode() & 0o777,
            file: meta.is_file(),
            content,
        });
    }
    root.check()?;
    Ok(result)
}

// A length-framed digest supplements the legacy hash, which did not bind
// empty directories, file types or permissions.
fn digest(root: &Dir, items: &[Item]) -> String {
    let mut hash = Sha256::new();
    hash.update(root.mode.to_le_bytes());
    for item in items {
        let name = item.relative.as_os_str().as_bytes();
        hash.update((name.len() as u64).to_le_bytes());
        hash.update(name);
        hash.update(item.mode.to_le_bytes());
        hash.update([u8::from(item.file)]);
        hash.update(item.content.as_bytes());
    }
    hex::encode(hash.finalize())
}

pub(crate) fn manifest(root: &Path) -> Result<String, AppError> {
    let root = Dir::open_root(root)?;
    if root.mode & 0o7000 != 0 {
        return Err(changed());
    }
    let items = scan(&root)?;
    if !items
        .iter()
        .any(|item| item.relative == Path::new("SKILL.md") && item.file)
    {
        return Err(changed());
    }
    Ok(digest(&root, &items))
}

pub(crate) fn copy_tree(
    src: &Path,
    parent: &Dir,
    name: &str,
    expected: &str,
) -> Result<(), AppError> {
    let source = Dir::open_root(src)?;
    let items = scan(&source)?;
    if digest(&source, &items) != expected || source.mode & 0o7000 != 0 {
        return Err(changed());
    }
    let out = parent.make(name)?;
    for item in &items {
        let dir = out.parent(&item.relative)?;
        let leaf = item_name(&item.relative)?;
        if item.file {
            let mut input = source.parent(&item.relative)?.read_regular(leaf)?;
            if stamp(&input.metadata()?) != item.id {
                return Err(changed());
            }
            let mut output = open_new_file_at(&dir.fd, leaf)?;
            io::copy(&mut input, &mut output)?;
            output.set_permissions(Permissions::from_mode(item.mode))?;
            output.sync_all()?;
        } else {
            dir.make(leaf)?;
        }
    }
    for item in items.iter().rev().filter(|item| !item.file) {
        let sub = out
            .parent(&item.relative)?
            .subdir(item_name(&item.relative)?)?;
        sub.fd.set_permissions(Permissions::from_mode(item.mode))?;
        sub.fd.sync_all()?;
    }
    out.fd
        .set_permissions(Permissions::from_mode(source.mode))?;
    out.fd.sync_all()?;
    source.check()?;
    if manifest(&out.path)? != expected || manifest(src)? != expected {
        return Err(changed());
    }
    Ok(())
}

// Remove only the verified displaced copy in the operation's private stage.
// Do not follow links, skip unknown files, or recurse into newly added entries.
pub(crate) fn clear_tree(
    stage: &Dir,
    name: &str,
    expected: &Identity,
    hash: &str,
    record_or_resume: impl FnOnce(bool, &[String]) -> Result<(), AppError>,
) -> Result<(), AppError> {
    let root = stage.subdir(name)?;
    let items = scan(&root)?;
    if stage.entry(name)?.as_ref() != Some(expected) {
        return Err(changed());
    }
    // Removal goes from the end toward the beginning. After interruption,
    // only an exact prefix of the same files (including inode and content)
    // can be resumed. The caller persists hashes, not filenames or contents.
    let evidence = items
        .iter()
        .map(|it| {
            let bytes = serde_json::to_vec(&(root.mode, it)).map_err(|_| changed())?;
            Ok(crate::sha256_hex(&bytes))
        })
        .collect::<Result<Vec<_>, AppError>>()?;
    record_or_resume(digest(&root, &items) == hash, &evidence)?;
    for item in items.iter().rev() {
        let dir = root.parent(&item.relative)?;
        let leaf = item_name(&item.relative)?;
        if item.file {
            let mut file = dir.read_regular(leaf)?;
            let meta = file.metadata()?;
            if stamp(&meta) != item.id || meta.mode() & 0o777 != item.mode {
                return Err(changed());
            }
            let mut digest = Sha256::new();
            io::copy(&mut file, &mut digest)?;
            if hex::encode(digest.finalize()) != item.content {
                return Err(changed());
            }
            unlink_at(&dir.fd, leaf, 0)?;
        } else {
            dir.clear_empty(leaf, &item.id)?;
        }
    }
    stage.clear_empty(name, &root.id)
}
