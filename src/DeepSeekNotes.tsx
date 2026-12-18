import { useEffect, useRef, useState } from "react";
import { Button, Modal } from "./UiPrimitives";
import { deepSeekError } from "./deepseek";
import type { DeepSeekPreferences, DeepSeekService, NoteIdentity } from "./deepseek";
import "./deepseek.css";

export type NoteCandidate = {
  key: string;
  identity: NoteIdentity;
  title: string;
  source?: string;
  private?: boolean;
  expectedNote: string;
};

export function DeepSeekTrigger({ language = "zh", blocked, empty, single, onClick }: {
  language?: string; blocked?: boolean; empty?: boolean; single?: boolean; onClick: () => void;
}) {
  const zh = language === "zh";
  return <>
    <Button disabled={blocked || empty} onClick={onClick}>
      {single ? (zh ? "AI 备注" : "AI note") : (zh ? "AI 批量补空" : "Fill blank notes with AI")}
    </Button>
    {blocked && single && <span className="ds-hint" role="status">
      {zh ? "请先保存备注，再使用 AI。" : "Save the current note before using AI."}
    </span>}
  </>;
}

type Props = {
  service: DeepSeekService;
  language: string;
  mode: "single" | "batch";
  candidates: NoteCandidate[];
  onClose: () => void;
  onApplied: (skillsOnly: boolean, notes: Map<string, string>) => void;
};

function prepare(items: NoteCandidate[], mode: Props["mode"]) {
  if (mode === "single") return { mode, rows: items.length === 1 ? items : [], skipped: 0 };
  const unique = new Map<string, NoteCandidate>();
  for (const item of items) {
    const previous = unique.get(item.key);
    // Shared identities inherit the strictest known privacy and overwrite restrictions.
    unique.set(item.key, previous ? { ...previous,
      private: previous.private || item.private, expectedNote: previous.expectedNote || item.expectedNote,
    } : item);
  }
  const rows = Array.from(unique.values()).filter((row) => !row.expectedNote);
  return { mode, rows, skipped: unique.size - rows.length };
}

const perPage = 8;
const batchSize = 20;

export function DeepSeekNotes({ service, language, mode: initialMode, candidates, onClose, onApplied }: Props) {
  const zh = language === "zh";
  // Keep the exact reviewed note baseline across foreground catalog refreshes.
  const [{ rows, mode, skipped }] = useState(() => prepare(candidates, initialMode));
  const single = mode === "single";
  const [chosen, setChosen] = useState(() => new Set(rows.filter((row) => !row.private).map((row) => row.key)));
  const [drafts, setDrafts] = useState(new Map<string, string>());
  const [saved, setSaved] = useState(new Set<string>());
  const [settings, setSettings] = useState<DeepSeekPreferences>();
  const [page, setPage] = useState(0);
  const [pending, setPending] = useState<"generate" | "save">();
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState<string>();
  const [discard, setDiscard] = useState(false);
  const [review, setReview] = useState(false);
  const stop = useRef(false);
  const generation = useRef(0);
  const list = useRef<HTMLDivElement>(null);
  const locked = !!pending || discard;
  const available = rows.filter((item) => !saved.has(item.key));
  const selected = available.filter((item) => chosen.has(item.key));
  const missing = selected.filter((item) => !drafts.has(item.key));
  const ready = selected.filter((item) => drafts.has(item.key));
  const reviewable = available.filter((item) => drafts.has(item.key));
  const displayed = review ? reviewable : available;
  const pages = Math.max(1, Math.ceil(displayed.length / perPage));
  const index = Math.min(page, pages - 1);
  const visible = displayed.slice(index * perPage, (index + 1) * perPage);
  const done = !available.length;
  const hasEmptyDraft = ready.some((item) => !drafts.get(item.key)?.trim());

  useEffect(() => {
    if (!rows.length) return;
    const token = ++generation.current;
    setSettings(undefined);
    void service.deepSeekSettings({ action: "get" }).then((value) => {
      if (token === generation.current) setSettings(value);
    }, (failure: unknown) => {
      if (token === generation.current) setError(deepSeekError(failure, zh));
    });
    return () => { generation.current += 1; };
  }, [rows, service]);

  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
    const changed = list.current?.querySelector<HTMLTextAreaElement>(".ds-conflict textarea");
    if (review && changed) changed.focus();
    else if (review && document.activeElement === document.body) list.current?.querySelector("textarea")?.focus();
  }, [index, review, conflict]);

  function requestClose() {
    if (pending) return;
    if (reviewable.length) setDiscard(!discard);
    else onClose();
  }

  function choose(items: NoteCandidate[]) {
    setChosen(new Set(items.map((item) => item.key)));
    setPage(0);
  }

  function toggle(key: string) {
    const next = new Set(chosen);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setChosen(next);
  }

  function switchMode(toReview: boolean) {
    setPage(0);
    setReview(toReview);
    setError("");
    setProgress("");
  }

  async function generate() {
    if (locked || !missing.length || !settings?.keyConfigured) return;
    const token = ++generation.current;
    const next = new Map(drafts);
    stop.current = false;
    setPending("generate");
    setError("");
    try {
      for (let start = 0; start < missing.length && !stop.current; start += batchSize) {
        const chunk = missing.slice(start, start + batchSize);
        setProgress(zh ? `已生成 ${start} / ${missing.length}` : `Drafted ${start} / ${missing.length}`);
        const { notes } = await service.deepSeekNotes(chunk.map((row) => row.identity), mode);
        if (token !== generation.current) return;
        if (notes.length !== chunk.length || !notes.every((value) => typeof value === "string" && value.trim())) {
          throw { code: "deepseek_invalid_response" };
        }
        chunk.forEach((row, i) => next.set(row.key, notes[i]));
        setDrafts(new Map(next));
      }
    } catch (failure) {
      if (token === generation.current) setError(deepSeekError(failure, zh));
    } finally {
      if (token === generation.current) {
        const count = next.size - drafts.size;
        setProgress(zh ? `本轮生成 ${count} / ${missing.length} 条` : `Drafted ${count} / ${missing.length}`);
        if (count > 0) { setReview(true); setPage(0); }
        setPending(undefined);
      }
    }
  }

  async function save() {
    if (locked || !ready.length || hasEmptyDraft) return;
    const token = ++generation.current;
    const committed = new Set(saved);
    setPending("save");
    setError("");
    setConflict(undefined);
    let chunk: NoteCandidate[] = [];
    try {
      for (let start = 0; start < ready.length; start += batchSize) {
        setProgress(zh ? `正在写入 ${start} / ${ready.length}` : `Saving ${start} / ${ready.length}`);
        chunk = ready.slice(start, start + batchSize);
        const changes = chunk.map((row) => ({
          ...row.identity, expectedNote: row.expectedNote, note: drafts.get(row.key)!.trim(),
        }));
        const result = await service.applyNoteChanges(changes, mode);
        if (token !== generation.current) return;
        if (result.updated + result.unchanged !== changes.length) throw new Error();
        onApplied(changes[0].target === "skill", new Map(chunk.map((row, i) => [row.key, changes[i].note])));
        chunk.forEach((row) => committed.add(row.key));
        setSaved(new Set(committed));
      }
      if (ready.length === reviewable.length) setReview(false);
      setPage(0);
    } catch (failure) {
      if (token !== generation.current) return;
      setError(deepSeekError(failure, zh));
      if (failure && typeof failure === "object" && "code" in failure && failure.code === "note_conflict"
        && "details" in failure && typeof failure.details === "string" && /^(?:0|[1-9]\d?)$/.test(failure.details)) {
        const changed = chunk[Number(failure.details)];
        if (changed) {
          setConflict(changed.key);
          const remaining = reviewable.filter((row) => !committed.has(row.key));
          setPage(Math.floor(remaining.indexOf(changed) / perPage));
        }
      }
    } finally {
      if (token === generation.current) {
        setProgress(zh ? `本轮已保存 ${committed.size - saved.size} / ${ready.length} 条` :
          `Saved ${committed.size - saved.size} / ${ready.length}`);
        setPending(undefined);
      }
    }
  }

  const count = review ? ready.length : selected.length;
  const title = single ? (zh ? "AI 备注" : "AI note") : (zh ? "AI 批量补空" : "Fill blank notes with AI");
  const requests = Math.ceil(missing.length / batchSize);
  const reviewTip = single
    ? rows[0]?.expectedNote
      ? (zh ? "确认后将替换当前备注。请先核对原文与草稿。" : "Check the draft. Saving will replace the current note.")
      : (zh ? "请核对草稿，确认后仅保存当前备注。" : "Review the draft before saving this note.")
    : (zh ? "仅填写空白备注。每 20 条独立保存，冲突时停止，保留已保存的批次。"
      : "Only blank notes will be filled. Each batch of 20 saves independently. A conflict stops later batches.");
  return <div className="ds-dialog ds-notes" data-guard-close={!!pending || reviewable.length > 0}>
    <Modal title={review ? (zh ? "预览并编辑中文备注" : "Review Chinese notes") : title}
      closeLabel={zh ? "关闭" : "Close"} onClose={requestClose}
      footer={discard ? <>
        <span role="alert" className="ds-confirm">{zh ? `放弃 ${reviewable.length} 条未保存草稿？` :
          `Discard ${reviewable.length} unsaved drafts?`}</span>
        <Button onClick={() => setDiscard(false)}>{zh ? "继续编辑" : "Keep editing"}</Button>
        <Button variant="danger" onClick={onClose}>{zh ? "放弃草稿" : "Discard drafts"}</Button>
      </> : <>
        <div className="ds-count" role="status">{progress || (!single && !done && (zh ? `已勾选 ${count} 条` : `${count} selected`))}</div>
        {pending === "generate" && missing.length > batchSize ? <Button onClick={() => {
          stop.current = true;
          setProgress(zh ? "本批完成后停止…" : "Stopping after this batch…");
        }}>{zh ? "本批后停止" : "Stop after batch"}</Button> :
          <Button disabled={locked} onClick={requestClose}>{zh ? "关闭窗口" : "Close dialog"}</Button>}
        {!done && (review ? <>
          {!single && <Button disabled={locked} onClick={() => switchMode(false)}>{zh ? "返回选择" : "Back to selection"}</Button>}
          <Button variant="primary" disabled={locked || !count || hasEmptyDraft} onClick={() => void save()}>
            {zh ? `确认写入 ${count} 条` : `Save ${count} ${count === 1 ? "note" : "notes"}`}
          </Button>
        </> : <>
          {!!reviewable.length && <Button disabled={locked} onClick={() => switchMode(true)}>
            {zh ? `查看草稿 (${reviewable.length})` : `Review drafts (${reviewable.length})`}
          </Button>}
          <Button variant="primary" disabled={locked || !settings?.keyConfigured || !missing.length} onClick={() => void generate()}>
            {zh ? `发送并生成 ${missing.length} 条` : `Send and draft ${missing.length}`}
          </Button>
        </>)}
      </>}>
      <div className="ds-workflow">
        {!single && <p>{zh ? `已跳过 ${skipped} 条已有备注。如需改写，请在详情中使用「AI 备注」。`
          : `Skipped ${skipped} existing ${skipped === 1 ? "note" : "notes"}. To rewrite one, open its details and choose AI note.`}</p>}
        {done ? <p>{saved.size ? (zh ? "本次选择的备注均已保存。" : "All selected notes saved.")
          : (zh ? "没有可补写的空白备注。" : "No blank notes to fill.")}</p> : <>
        {review ? <p>{reviewTip}</p>
          : <div className="ds-policy">
            <strong>{settings?.config.model || "DeepSeek"} · {zh
              ? `预计 ${requests} 次请求，按实际用量计费`
              : `${requests} planned ${requests === 1 ? "request" : "requests"}, usage charges apply`}</strong>
            <p>{zh ? "将向 DeepSeek 发送写作提示词，以及名称、描述、README 或技能索引摘录（最多 160、512、1600 字符）。同源仓库优先使用 GitHub 材料。不发送旧备注。请勿发送敏感信息。" :
              "DeepSeek receives the writing prompt, names, descriptions and README or Skill excerpts (up to 160, 512 and 1,600 characters). Linked repositories use GitHub material first. Existing notes are excluded. Avoid sending sensitive data."}</p>
            {settings && !settings.keyConfigured && <p className="ds-error" role="alert">
              {zh ? "请先在设置的「AI 备注」中配置 DeepSeek 密钥。" : "Configure your DeepSeek key in Settings → AI notes first."}
            </p>}
          </div>}
        {!single && <div className="ds-selection">
          <strong>{zh ? (review ? "草稿" : "当前筛选 · 跨页") : (review ? "Drafts" : "All filtered pages")} {count} / {displayed.length}</strong>
          {!review && <Button disabled={locked} onClick={() => choose(available.filter((row) => !row.private))}>
            {zh ? "排除已知私有" : "Exclude known private"}
          </Button>}
          <Button disabled={locked} onClick={() => choose(displayed)}>{zh ? "全选" : "Select all"}</Button>
          <Button disabled={locked} onClick={() => choose([])}>{zh ? "清空选择" : "Deselect all"}</Button>
        </div>}
        <div className="ds-list" ref={list}>
          {visible.map((row) => <div key={row.key} className={row.key === conflict ? "ds-item ds-conflict" : "ds-item"}>
            <label className="ds-check">
              {(!single || row.private && !review) && <input type="checkbox" disabled={locked}
                checked={chosen.has(row.key)} onChange={() => toggle(row.key)} />}
              <strong>{row.title}</strong>
              {row.source && <span>{row.source}</span>}
              {row.private && <span className="ds-error">{zh ? "私有" : "Private"}</span>}
              {single && row.private && !review && <span>{zh ? "勾选以允许发送此项" : "Check to allow sending this item"}</span>}
              {row.key === conflict && <span className="ds-error">{single
                ? (zh ? "原备注已变化" : "Original note changed")
                : (zh ? "原备注已变化，取消勾选可跳过" : "Original note changed. Deselect to skip.")}</span>}
              {!review && drafts.has(row.key) && <span>{zh ? "已有草稿" : "Drafted"}</span>}
            </label>
            {row.expectedNote && <p>{zh ? "原备注" : "Current"} · {row.expectedNote}</p>}
            {review && <textarea rows={2} aria-label={(zh ? "新备注 " : "New note ") + row.title}
              value={drafts.get(row.key)} disabled={locked} onChange={(event) => {
                setDrafts(new Map(drafts).set(row.key, event.target.value));
                setProgress("");
              }} />}
          </div>)}
        </div>
        {pages > 1 && <div className="ds-pages">
          <Button disabled={locked || index === 0} onClick={() => setPage(index - 1)}>{zh ? "上一页" : "Previous"}</Button>
          <span>{index + 1} / {pages}</span>
          <Button disabled={locked || index >= pages - 1} onClick={() => setPage(index + 1)}>{zh ? "下一页" : "Next"}</Button>
        </div>}
        {review && hasEmptyDraft && <p role="alert" className="ds-error">{zh ? "请补全空草稿。" : "Complete empty drafts."}</p>}
        {error && <p role="alert" className="ds-error">{error}</p>}
        </>}
      </div>
    </Modal>
  </div>;
}
