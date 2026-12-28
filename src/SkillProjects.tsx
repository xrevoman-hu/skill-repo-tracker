import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Pencil, Plus, X } from "lucide-react";
import type { UiSkill } from "./api";
import { getCopy } from "./appCopy";
import { localizedApiErrorMessage } from "./apiErrors";
import { operationId } from "./skillDistribution";
import type {
  ExportResult, FolderChange, SkillDistribution, SkillFolder, SkillFolderMember,
} from "./skillDistribution";
import { Button, EmptyState, Modal } from "./UiPrimitives";

type ProjectProps = {
  service: SkillDistribution;
  skills: UiSkill[];
  language: "zh" | "en";
  onRefresh: () => Promise<void>;
};
type Editor = { action: "create" } | {
  action: "rename" | "delete" | "replaceMembers";
  folder: SkillFolder;
};
type Job = { id: string; cancelling?: boolean; result?: ExportResult; problem?: string };
type ProjectMember = SkillFolderMember & { skill?: UiSkill };
const foldersPerPage = 10;

function memberFields(row: ProjectMember, zh: boolean) {
  const { skill } = row;
  const version = skill?.installed ? skill.localVersion : skill?.remoteVersion;
  const source = row.missing || !skill ? zh ? "已失联" : "Unavailable"
    : skill.installed ? zh ? "主库" : "Library"
    : skill.sourceType === "local_repo" ? zh ? "本地仓库" : "Local repo"
    : zh ? "GitHub · 按需获取" : "GitHub · on demand";
  return <>
    <span className="skill-member-info">
      <strong>{row.name}</strong>
      <span className="skill-origin">{row.repoName}{skill && " · " + skill.path}</span>
      {skill?.note && <span className="skill-member-note">{skill.note}</span>}
    </span>
    <span className={row.missing || !skill ? "skill-alert" : "skill-origin"}>
      {source}{version && <span className="skill-version">{version}</span>}
    </span>
  </>;
}

function statusLabel(result: ExportResult, zh: boolean) {
  switch (result.status) {
    case "completed": return zh ? "已导出 " + result.count + " 个技能" : "Exported " + result.count + " skills";
    case "cancelled": return zh ? "已取消导出" : "Export cancelled";
    case "failed": return zh ? "导出失败" : "Export failed";
    case "running": return zh ? "处理中…" : "Working…";
    case "unverified": return zh ? "保存结果待核实，请先检查目标文件" : "Check the destination before retrying";
    case "demo": return zh ? "演示预览，桌面应用可保存 ZIP" : "Demo preview. Save the ZIP in the desktop app.";
  }
}

export function SkillProjects({ service, skills, language, onRefresh }: ProjectProps) {
  const zh = language === "zh";
  const [folders, setFolders] = useState<SkillFolder[]>([]);
  const [activeId, setActiveId] = useState("");
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const [issue, setIssue] = useState("");
  const [editor, setEditor] = useState<Editor | null>(null);
  const [name, setName] = useState("");
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState(new Set<string>());
  const [pending, setPending] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [jobs, setJobs] = useState<Record<string, Job>>({});
  const activeJobs = useRef(new Map<string, string>());
  const mounted = useRef(false);
  const activeButton = useRef<HTMLButtonElement>(null);
  const activeIndex = Math.max(0, folders.findIndex(item => item.id === activeId));
  const folder = folders[activeIndex];
  const page = Math.floor(activeIndex / foldersPerPage) + 1;
  const pages = Math.ceil(folders.length / foldersPerPage);
  const start = (page - 1) * foldersPerPage;
  const visibleFolders = folders.slice(start, start + foldersPerPage);
  const job = folder && jobs[folder.id];
  const running = job && !job.result;
  const describeError = (error: unknown) => localizedApiErrorMessage(error, language, zh ? "操作失败" : "Operation failed");
  const catalog = useMemo(() => new Map(skills.filter(item => item.status !== "deleted"
      && (item.installed || item.status !== "source-unavailable"))
    .map(item => [item.id, item])), [skills]);
  const members = useMemo(() => folder?.members.map(item => ({
    ...item, skill: item.missing ? undefined : catalog.get(item.skillId),
  })) || [], [catalog, folder]);
  const unavailable = members.some(item => !item.skill);
  const candidates = useMemo((): ProjectMember[] => {
    if (editor?.action !== "replaceMembers") return [];
    const rows: ProjectMember[] = Array.from(catalog.values(), skill => ({
      skillId: skill.id, name: skill.name, repoName: skill.repo, skill, missing: false,
    }));
    for (const item of editor.folder.members) {
      if (!catalog.has(item.skillId)) rows.push({ ...item, missing: true });
    }
    const term = query.trim().toLocaleLowerCase();
    return rows.filter(row => [row.name, row.repoName, row.skill?.path, row.skill?.note]
      .some(field => field?.toLocaleLowerCase().includes(term)));
  }, [editor, catalog, query]);

  function changePage(next: number) {
    setActiveId(folders[(next - 1) * foldersPerPage].id);
    setSaveError("");
  }

  useEffect(() => {
    activeButton.current?.scrollIntoView?.({ block: "nearest" });
  }, [folder?.id, page]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setIssue("");
    void service.listSkillFolders().then(values => {
      if (current) setFolders(values);
    }).catch(error => {
      if (current) setIssue(describeError(error));
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [service, reload]);

  function openEditor(draft: Editor) {
    setEditor(draft);
    setSaveError("");
    setName(draft.action === "rename" ? draft.folder.name : "");
    setChosen(new Set(draft.action === "replaceMembers" ? draft.folder.members.map(item => item.skillId) : []));
    setQuery("");
  }

  function choose(skillId: string, checked: boolean) {
    setChosen(current => {
      const next = new Set(current);
      if (checked) next.add(skillId);
      else next.delete(skillId);
      return next;
    });
  }

  async function save(change: FolderChange) {
    if (pending) return;
    setPending(true);
    setSaveError("");
    try {
      const saved = await service.saveSkillFolder(change);
      if (!mounted.current) return;
      setFolders(saved);
      if (change.action === "create") {
        const created = saved.find(item => item.name.normalize() === change.name?.normalize() && !folders.some(old => old.id === item.id));
        if (created) setActiveId(created.id);
      } else if (change.action === "delete") {
        setActiveId(saved[Math.min(activeIndex, saved.length - 1)]?.id || "");
      }
      if (change.folderId) {
        const id = change.folderId;
        setJobs(values => Object.fromEntries(Object.entries(values).filter(([key]) => key !== id)));
      }
      setEditor(null);
    } catch (error) {
      setSaveError(describeError(error));
    } finally {
      setPending(false);
    }
  }

  function saveDraft() {
    if (!editor || pending) return;
    const { action } = editor;
    const target = editor.action !== "create" ? editor.folder : undefined;
    void save({
      action, opId: operationId(), folderId: target?.id, expectedRevision: target?.revision,
      catalogRevision: action === "replaceMembers" ? target?.catalogRevision : undefined,
      name: action === "create" || action === "rename" ? name.trim().normalize() : undefined,
      skillIds: action === "replaceMembers" ? [...chosen] : undefined,
    });
  }

  function report(id: string, value: Job) {
    if (activeJobs.current.get(id) !== value.id) return;
    if (value.result && value.result.status !== "running") activeJobs.current.delete(id);
    if (mounted.current) setJobs(items => ({ ...items, [id]: value }));
  }

  async function finish(id: string, op: string, result: ExportResult) {
    if (activeJobs.current.get(id) !== op || !mounted.current) return;
    if (result.status === "running") {
      report(id, { id: op, problem: statusLabel(result, zh) });
      return;
    }
    report(id, { id: op, result });
    if (result.status !== "demo" && (result.status !== "cancelled" || result.updated.length)) {
      try { await onRefresh(); }
      catch (error) {
        setJobs(items => items[id]?.id === op ? { ...items, [id]: { id: op, result, problem: describeError(error) } } : items);
      }
    }
  }

  async function check(id: string, op: string, cancel: boolean, original?: unknown) {
    report(id, { id: op, cancelling: cancel });
    try {
      const result = await service.skillOperationStatus(op, cancel);
      await finish(id, op, result);
    } catch (error) {
      if (original) {
        await finish(id, op, { status: "unverified", count: 0, path: null, message: describeError(original), updated: [] });
      } else report(id, { id: op, problem: describeError(error) });
    }
  }

  async function exportFolder(item: SkillFolder) {
    const { id, revision } = item;
    if (activeJobs.current.has(id)) return;
    const op = operationId();
    activeJobs.current.set(id, op);
    report(id, { id: op });
    try {
      const result = await service.exportSkillFolder({ folderId: id, opId: op, expectedRevision: revision, language });
      await finish(id, op, result);
    } catch (error) {
      await check(id, op, false, error);
    }
  }

  const close = () => { if (!pending) setEditor(null); };
  const creating = editor?.action === "create";
  const choosing = editor?.action === "replaceMembers";
  const deleting = editor?.action === "delete";
  const createText = zh ? "新建文件夹" : "New folder";
  const selectText = zh ? "选择技能" : "Select skills";
  const deleteText = zh ? "删除文件夹" : "Delete folder";
  const renameText = zh ? "重命名" : "Rename";
  const title = creating ? createText : choosing ? selectText : deleting ? deleteText : renameText;
  const duplicateName = !deleting && !choosing && editor && folders.some(entry =>
    (editor.action === "create" || entry.id !== editor.folder.id)
      && entry.name.trim().toLowerCase() === name.trim().normalize().toLowerCase());
  const retry = <Button onClick={() => { close(); setSaveError(""); setReload(value => value + 1); }}>
    {editor ? zh ? "放弃修改并重新读取" : "Discard edits and reload" : zh ? "重新读取" : "Reload"}
  </Button>;

  return <section className="main-pane single skill-projects" data-skill-busy={pending || activeJobs.current.size > 0}>
    <div className="pane-header">
      <div><h1>{zh ? "项目文件夹" : "Project folders"}</h1>
        <p>{zh ? "按项目保存技能清单。导出时检查版本，只打包选中的技能。" : "Save a selection per project. Export checks versions and packages selected skills only."}</p>
      </div>
      <Button variant="primary" disabled={pending || loading || !!issue} onClick={() => openEditor({ action: "create" })}>
        <Plus size={15} aria-hidden="true" />{createText}
      </Button>
    </div>
    {loading ? <p className="project-message">{zh ? "正在读取…" : "Loading…"}</p>
      : issue ? <div className="project-message" role="alert">{issue} {retry}</div>
      : !folder ? <EmptyState title={zh ? "还没有项目文件夹" : "No project folders yet"}
          body={zh ? "先新建一个文件夹，再从已追踪或已入库的技能中挑选。" : "Create a folder to choose tracked or installed skills."} />
        : <div className="skill-project-grid">
          <div className="skill-folder-panel">
            <div className="skill-folders" role="group" aria-label={zh ? "文件夹" : "Folders"}>
              {visibleFolders.map(item => (
                <button key={item.id} ref={folder.id === item.id ? activeButton : null}
                  type="button" disabled={pending} aria-pressed={folder.id === item.id}
                  onClick={() => { setActiveId(item.id); setSaveError(""); }}>
                  <span className="skill-folder-icon" aria-hidden="true" /><span>{item.name}</span>
                  <span>{jobs[item.id] && !jobs[item.id].result ? "…" : item.members.length}</span>
                </button>
              ))}
            </div>
            {pages > 1 && <nav className="folder-pages page-size-control" aria-label={zh ? "文件夹分页" : "Folder pagination"}>
              <span>{zh ? "共 " + folders.length + " 个" : folders.length + " total"}</span>
              <Button aria-label={getCopy(language, "previousPage")} disabled={pending || page === 1}
                onClick={() => changePage(page - 1)}><ChevronLeft size={15} aria-hidden="true" /></Button>
              <select aria-label={zh ? "文件夹页码" : "Folder page"} value={page} disabled={pending}
                onChange={event => changePage(Number(event.target.value))}>
                {Array.from({ length: pages }, (_, index) =>
                  <option key={index} value={index + 1}>{index + 1} / {pages}</option>)}
              </select>
              <Button aria-label={getCopy(language, "nextPage")} disabled={pending || page === pages}
                onClick={() => changePage(page + 1)}><ChevronRight size={15} aria-hidden="true" /></Button>
            </nav>}
          </div>
          <div className="skill-project-body" key={folder.id}>
            <div className="project-bar">
              <h2 title={folder.name}>{folder.name}</h2>
              <Button aria-label={renameText} disabled={pending || running} onClick={() => openEditor({ action: "rename", folder })}>
                <Pencil size={14} aria-hidden="true" />
              </Button>
              <Button aria-label={deleteText} disabled={pending || running} onClick={() => openEditor({ action: "delete", folder })}>
                {zh ? "删除" : "Delete"}
              </Button>
              <Button disabled={pending || running} onClick={() => openEditor({ action: "replaceMembers", folder })}>{selectText}</Button>
              {running
                ? <Button pending={job.cancelling} onClick={() => void check(folder.id, job.id, true)}>
                    {zh ? "取消导出" : "Cancel export"}
                  </Button>
                : <Button variant="primary" disabled={pending || unavailable || !members.length}
                    onClick={() => void exportFolder(folder)}>{zh ? "导出 ZIP" : "Export ZIP"}</Button>}
            </div>
            {unavailable && <p className="skill-alert" role="alert">
              {zh ? "部分技能已失联，请移除或重新选择后再导出。" : "Remove or replace unavailable skills before exporting."}
            </p>}
            {saveError && !editor && <div role="alert" className="skill-alert">{saveError} {retry}</div>}
            {job && <div className="project-report" aria-live="polite">
              {job.result ? <>
                <strong>{statusLabel(job.result, zh)}</strong>
                {job.result.path && <div>{job.result.path}</div>}
                {!!job.result.updated.length && <div>{zh ? "主库已更新" : "Library updated"} · {job.result.updated.join(", ")}</div>}
                {job.result.message && <div>{job.result.message}</div>}
                {job.problem && <p role="alert" className="skill-alert">{job.problem}</p>}
              </> : <>
                {job.problem || (zh ? "正在准备导出…" : "Preparing export…")}
                {job.problem && <Button onClick={() => void check(folder.id, job.id, false)}>
                  {zh ? "查看进度" : "Check status"}
                </Button>}
              </>}
            </div>}
            {members.length ? <>
              <p className="skill-origin">
                {zh ? "已选 " + members.length + " 个技能" : members.length + " skills"}
                {" · skills/ · "}{zh ? "只追踪的技能不会被安装" : "Tracked-only skills stay uninstalled"}
              </p>
              <div className="skill-members">
                {members.map(row => <div className="skill-member" key={row.skillId}>
                  {memberFields(row, zh)}
                  <Button aria-label={(zh ? "移除 " : "Remove ") + row.name} disabled={pending || running}
                    onClick={() => void save({
                      action: "replaceMembers", folderId: folder.id, expectedRevision: folder.revision,
                      catalogRevision: folder.catalogRevision,
                      skillIds: members.filter(item => item !== row).map(item => item.skillId), opId: operationId(),
                    })}><X size={15} aria-hidden="true" /></Button>
                </div>)}
              </div>
            </> : <EmptyState title={zh ? "选择项目需要的技能" : "Choose skills for this project"}
              body={zh ? "可直接选择尚未安装的技能。同一技能可以加入多个文件夹。" : "Include uninstalled skills or reuse a skill across folders."} />}
          </div>
        </div>}
    {editor && <Modal title={title} closeLabel={zh ? "关闭" : "Close"} onClose={close}
      footer={<>
        {choosing && <span className="selection-total">{zh ? "已选 " + chosen.size + " 项" : chosen.size + " selected"}</span>}
        <Button disabled={pending} onClick={close}>{zh ? "取消" : "Cancel"}</Button>
        <Button pending={pending} disabled={!choosing && !deleting && (!name.trim() || !!duplicateName)}
          variant={deleting ? "danger" : "primary"} onClick={saveDraft}>
          {deleting ? zh ? "确认删除" : "Delete" : creating ? zh ? "创建" : "Create" : zh ? "保存" : "Save"}
        </Button>
      </>}>
      {editor.action === "delete" ? <p className="modal-copy">
        {zh ? "删除「" + editor.folder.name + "」和其中 " + editor.folder.members.length + " 条选择记录？已安装技能、链接和已导出的 ZIP 都会保留。"
          : "Delete “" + editor.folder.name + "” and its " + editor.folder.members.length + " selections? Installed skills, links and exported files stay intact."}
      </p> : editor.action === "replaceMembers" ? <div className="skill-picker">
        <label className="mini-search-field">
          {editor.folder.name}
          <input type="search" data-autofocus="true" value={query}
            placeholder={zh ? "搜索技能名、备注、来源仓库…" : "Search skill names, notes or repositories…"}
            onChange={event => setQuery(event.target.value)} />
        </label>
        <div className="skill-options">
          {!candidates.length && <p>{zh ? "没有匹配的技能" : "No matching skills"}</p>}
          {candidates.map(row => <label key={row.skillId} className="skill-option">
            <input type="checkbox" disabled={pending || (row.missing && !chosen.has(row.skillId))}
              checked={chosen.has(row.skillId)} onChange={event => choose(row.skillId, event.target.checked)} />
            {memberFields(row, zh)}
          </label>)}
        </div>
      </div> : <>
        <label className="mini-search-field">{zh ? "文件夹名称" : "Folder name"}
          <input data-autofocus="true" value={name} disabled={pending} onChange={event => setName(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing && name.trim() && !duplicateName) saveDraft();
            }} />
        </label>
        {duplicateName && <p className="skill-alert">{zh ? "已有同名文件夹" : "This folder name is already in use"}</p>}
      </>}
      {saveError && <p role="alert" className="skill-alert">{saveError} {retry}</p>}
    </Modal>}
  </section>;
}
