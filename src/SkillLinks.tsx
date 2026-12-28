import { useEffect, useRef, useState } from "react";
import type { UiSkill } from "./api";
import { localizedApiErrorMessage } from "./apiErrors";
import { Button, Modal } from "./UiPrimitives";
import { linkTargets, operationId, targetName } from "./skillDistribution";
import type {
  ConversionChoice, ConversionItem, ConversionPreview, ConversionResult,
  LinkTarget, SkillDistribution, SkillLink,
} from "./skillDistribution";

function linkKey(item: { skillId: string; target: LinkTarget }) {
  return item.target + ":" + item.skillId;
}

type LinkProps = {
  service?: SkillDistribution;
  skills: UiSkill[];
  active: boolean;
  language: "zh" | "en";
  notify: (message: string) => void;
  store: (skill: UiSkill) => Promise<boolean>;
};

export function useSkillLinks({ service, skills, active, language, notify, store }: LinkProps) {
  const zh = language === "zh";
  const [links, setLinks] = useState(new Map<string, SkillLink>());
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(new Set<string>());
  const [confirm, setConfirm] = useState<{ skill: UiSkill; link: SkillLink } | null>(null);
  const running = useRef(new Set<string>());
  const refresh = () => setRevision(value => value + 1);

  useEffect(() => {
    if (!active || !service) {
      setLinks(new Map());
      return;
    }
    let current = true;
    const ids = skills.filter(item => item.status !== "deleted").map(item => item.id);
    setFailed(false);
    if (ids.length) {
      void service.listSkillLinks(ids).then(entries => {
        if (!current) return;
        const next = new Map(entries.map(link => [linkKey(link), link]));
        setLinks(next);
        setFailed(ids.some(skillId => linkTargets.some(target => !next.has(linkKey({ skillId, target })))));
      }).catch(() => {
        if (current) {
          setLinks(new Map());
          setFailed(true);
        }
      });
    }
    return () => { current = false; };
  }, [active, skills, revision, service]);

  async function change(skill: UiSkill, previous: SkillLink) {
    const { skillId, target } = previous;
    const linked = previous.state === "off";
    const tool = targetName[target];
    if (!service || running.current.has(skillId)) return;
    setConfirm(null);
    running.current.add(skillId);
    setPending(new Set(running.current));
    let stored = false;
    try {
      let observed = previous.observed;
      if (linked && !skill.installed) {
        if (!await store(skill)) return;
        stored = true;
        const current = (await service.listSkillLinks([skillId]))
          .find(item => item.skillId === skillId && item.target === target);
        if (current?.state !== "off") throw new Error(zh ? "目标状态已变化，请重新检查。" : "The target changed. Review it again.");
        observed = current.observed;
      }
      const result = await service.setSkillLink({ skillId, target, observed, linked, opId: operationId() });
      const actual = (await service.listSkillLinks([skillId]))
        .find(item => item.skillId === skillId && item.target === target);
      const cleared = !linked && (previous.state === "broken" || previous.state === "missing") && result.state === "conflict";
      if (linkKey(result) !== linkKey(previous) || (!cleared && result.state !== (linked ? "linked" : "off"))
        || !actual || actual.state !== result.state) {
        throw new Error(actual?.reason || result.reason || (zh ? "目标状态未通过复核。" : "The target could not be verified."));
      }
      setLinks(items => new Map(items).set(linkKey(actual), actual));
      // Creating a tool directory also changes the parent identity observed by other rows.
      refresh();
      const verb = linked ? zh ? "已链接到" : "linked to" : zh ? "已取消链接" : "unlinked from";
      notify([skill.name, verb, tool].join(" "));
    } catch (error) {
      const detail = localizedApiErrorMessage(error, language, zh ? "操作失败" : "Action failed");
      const prefix = stored ? zh ? "已存入主库，链接失败。" : "Stored in library. Link failed. " : "";
      notify(skill.name + " · " + tool + " — " + prefix + detail);
      refresh();
    } finally {
      running.current.delete(skillId);
      setPending(new Set(running.current));
    }
  }

  function toggle(skill: UiSkill, link: SkillLink) {
    if (!skill.installed && link.state === "off") setConfirm({ skill, link });
    else void change(skill, link);
  }

  const dialog = confirm && (
    <Modal title={zh ? "存入主库并链接" : "Store and link"}
      onClose={() => setConfirm(null)} closeLabel={zh ? "关闭" : "Close"}
      footer={<>
        <Button onClick={() => setConfirm(null)}>{zh ? "取消" : "Cancel"}</Button>
        <Button variant="primary" onClick={() => void change(confirm.skill, confirm.link)}>
          {zh ? "存入主库并链接到 " : "Store and link to "}{targetName[confirm.link.target]}
        </Button>
      </>}>
      <p className="modal-copy">
        {zh
          ? "将 " + confirm.skill.name + " 存入 Tracker 主库，并为 " + targetName[confirm.link.target] + " 创建用户级软链接。以后取消链接仍会保留主库文件。"
          : "Store " + confirm.skill.name + " in the Tracker library and create a user-level link for " + targetName[confirm.link.target] + ". Unlinking later keeps the library files."}
      </p>
      <p className="skill-origin">{confirm.skill.repo} · {confirm.skill.path}</p>
    </Modal>
  );
  return { links, pending, failed, toggle, refresh, dialog, zh };
}

export type LinkController = ReturnType<typeof useSkillLinks>;

export function SkillLinkControls({ skill, control, disabled }: {
  skill: UiSkill;
  control: LinkController;
  disabled: boolean;
}) {
  if (skill.status === "deleted") return null;
  const { zh } = control;
  const labels = zh
    ? { linked: "已链接", off: "未链接", legacy: "待整理", external: "外部链接", conflict: "已占用", recovery: "待恢复", missing: "已移除", broken: "已断开" }
    : { linked: "Linked", off: "Not linked", legacy: "Review", external: "External", conflict: "Occupied", recovery: "Recover", missing: "Missing", broken: "Broken" };
  return <div className="skill-link-controls" onClick={event => event.stopPropagation()}>
    {linkTargets.map(target => {
      const link = control.links.get(linkKey({ skillId: skill.id, target }));
      const state = link?.state;
      const label = targetName[target];
      const clear = state === "broken" || state === "missing";
      const title = link?.reason || (state ? labels[state] : zh ? "正在核对链接" : "Checking links");
      if (link && state !== "off" && state !== "linked") {
        return clear ? (
          <button key={target} title={title} type="button"
            disabled={disabled || control.pending.has(skill.id)} onClick={() => control.toggle(skill, link)}>
            {label} · {labels[state!]} · {zh ? "清理" : "Clear"}
          </button>
        ) : <span key={target} title={title}>{label} · {labels[state!]}</span>;
      }
      return (
        <label key={target} title={title}>
          <input aria-label={label + " · " + skill.name} type="checkbox" checked={state === "linked"}
            disabled={!link || disabled || control.pending.has(skill.id)
              || (!skill.installed && skill.status === "source-unavailable" && state === "off")}
            onChange={() => link && control.toggle(skill, link)} />
          {label}
        </label>
      );
    })}
  </div>;
}

type ConversionProps = {
  service: SkillDistribution;
  zh: boolean;
  refresh: () => void;
  onClose: () => void;
};

export function SkillConversion({ service, zh, refresh, onClose }: ConversionProps) {
  const [preview, setPreview] = useState<ConversionPreview | null>(null);
  const [choices, setChoices] = useState<Record<string, ConversionChoice>>({});
  const [result, setResult] = useState<ConversionResult | null>(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const describeError = (issue: unknown) => localizedApiErrorMessage(issue, zh ? "zh" : "en", zh ? "操作失败" : "Operation failed");

  useEffect(() => {
    let active = true;
    setPreview(null);
    setChoices({});
    setError("");
    setResult(null);
    void service.previewSkillConversion().then(value => {
      if (active) setPreview(value);
    }).catch(issue => { if (active) setError(describeError(issue)); });
    return () => { active = false; };
  }, [service, revision]);

  function update(item: ConversionItem, change: { confirmed?: boolean; linked?: boolean }) {
    const { skillId, target } = item;
    const key = linkKey(item);
    setChoices(old => ({ ...old, [key]: {
      skillId, target, confirmed: old[key]?.confirmed ?? false, linked: old[key]?.linked ?? true, ...change,
    } }));
  }

  const selected = (preview?.items ?? []).filter(item => item.eligible && choices[linkKey(item)]?.confirmed);
  const converting = selected.filter(item => !item.action || item.action === "convert");
  const toLink = converting.filter(item => choices[linkKey(item)].linked).length;

  async function apply() {
    if (!preview || !selected.length || busy) return;
    setBusy(true);
    try {
      setResult(await service.applySkillConversion({
        opId: operationId(), previewId: preview.previewId,
        choices: selected.map(item => choices[linkKey(item)]),
      }));
    } catch (issue) {
      setError(describeError(issue));
    } finally {
      refresh();
      setBusy(false);
    }
  }
  const close = () => { if (!busy) onClose(); };
  return <Modal title={zh ? "整理旧版副本" : "Review legacy copies"} closeLabel={zh ? "关闭" : "Close"} onClose={close}
    footer={<>
      <Button onClick={close} disabled={busy}>{result ? zh ? "完成" : "Done" : zh ? "稍后处理" : "Later"}</Button>
      {error || result
        ? <Button onClick={() => setRevision(value => value + 1)}>{zh ? "重新预览" : "Preview again"}</Button>
        : <Button onClick={apply} disabled={!selected.length} variant="primary"
            pending={busy} pendingLabel={zh ? "正在处理…" : "Working…"}>
            {zh ? "确认处理" : "Apply choices"} ({selected.length})
          </Button>}
    </>}>
    <div className="skill-conversion" data-skill-busy={busy}>
      {error && <p className="skill-alert" role="alert">{error}</p>}
      {result && <>
        <p>{zh ? "已完成" : "Completed"} {result.completed} · {zh ? "失败" : "Failed"} {result.failed} · {zh ? "未处理" : "Remaining"} {result.remaining}</p>
        {result.message && <p>{result.message}</p>}
        {result.backupPath && <p className="skill-origin">{result.backupPath}</p>}
      </>}
      {!error && !result && (!preview ? <p>{zh ? "正在核对旧版目录…" : "Checking legacy directories…"}</p>
        : !preview.items.length ? <p>{zh ? "没有需要整理的旧版副本。" : "No legacy copies to review."}</p>
        : <>
          <p>{zh ? "请逐项核实归属。只处理已确认的副本。备份后，勾选的工具会改用主库链接，取消勾选会收回该工具的旧副本。"
            : "Review each copy. Only confirmed items change. After backup, checked tools link to the library and unchecked tools lose the old copy."}</p>
          {preview.backupRoot && <p className="skill-origin">{zh ? "备份目录" : "Backup folder"} · {preview.backupRoot}</p>}
          {preview.items.map(item => {
            const key = linkKey(item);
            const selectedItem = choices[key];
            const action = item.action || "convert";
            const label = action === "recover" ? zh ? "恢复未完成的操作" : "Resume interrupted operation"
              : action === "restore" ? zh ? "从备份还原" : "Restore from backup"
                : zh ? "确认归属" : "Confirm ownership";
            return <div key={key} className="conversion-row">
              <div><strong>{item.name}</strong> · {targetName[item.target]}
                {item.reason && <div className="skill-origin">{item.reason}</div>}
              </div>
              {item.eligible ? <>
                <label><input type="checkbox" checked={Boolean(selectedItem?.confirmed)} disabled={busy}
                  onChange={event => update(item, { confirmed: event.target.checked })} />{label}</label>
                {action === "convert" && <label><input type="checkbox" disabled={busy || !selectedItem?.confirmed}
                  checked={selectedItem?.linked ?? true} onChange={event => update(item, { linked: event.target.checked })} />
                  {zh ? "转为链接" : "Use link"}</label>}
              </> : <span>{zh ? "保留原样" : "Protected"}</span>}
            </div>;
          })}
          <p>{zh ? "转为链接" : "Link"} {toLink} · {zh ? "收回" : "Withdraw"} {converting.length - toLink} · {zh ? "恢复或还原" : "Recover or restore"} {selected.length - converting.length}</p>
        </>)}
    </div>
  </Modal>;
}
