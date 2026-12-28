import { copyTarget } from "./skillDistribution";
import { useEffect, useRef, useState } from "react";
import { fallbackSyncTargets } from "./appService";
import type { AppService } from "./appService";
import type { AppSettings, SavedSettings } from "./api";

function snapshot(settings: AppSettings): SavedSettings {
  const { backupRoot, skillLibraryRoot, defaultSyncTargets, syncBackupKeep,
    autoCheckInterval, autoCheckEnabled, autoBackupEnabled } = settings;
  return { backupRoot, skillLibraryRoot, defaultSyncTargets, syncBackupKeep,
    autoCheckInterval, autoCheckEnabled, autoBackupEnabled };
}

export function useSavedSettings(service: AppService) {
  // Only bootstrap, confirmed reload and successful saves replace the draft baseline.
  // An Agent edit updates the actual schedule without implicitly accepting new sync targets.
  const [baseline, setBaseline] = useState<AppSettings | null>(null);
  const [running, setRunning] = useState<SavedSettings | null>(null);
  const [backupRoot, setBackupRoot] = useState("~/SkillRepoBackups");
  const [skillsRoot, setSkillsRoot] = useState("~/SkillRepoTracker/skills");
  const [defaultSyncTargets, setDefaultSyncTargets] = useState<string[]>([]);
  const [syncBackupKeep, setSyncBackupKeep] = useState(5);
  const [autoCheckInterval, setAutoCheckInterval] = useState(60);
  const [autoCheckEnabled, setAutoCheckEnabled] = useState(false);
  const [autoBackupEnabled, setAutoBackupEnabled] = useState(false);
  const revision = useRef(0);
  const current = useRef<SavedSettings | null>(null);
  const expected = baseline && snapshot(baseline);

  function applySettings(settings: AppSettings | null) {
    revision.current += 1;
    setBaseline(settings);
    current.current = settings && snapshot(settings);
    setRunning(current.current);
    if (!settings) return;
    setBackupRoot(settings.backupRoot || "~/SkillRepoBackups");
    setSkillsRoot(settings.skillLibraryRoot || settings.skillsRoot || "~/SkillRepoTracker/skills");
    setDefaultSyncTargets((settings.defaultSyncTargets || []).filter(copyTarget));
    setSyncBackupKeep(settings.syncBackupKeep || 5);
    setAutoCheckInterval(settings.autoCheckInterval || 60);
    setAutoCheckEnabled(Boolean(settings.autoCheckEnabled));
    setAutoBackupEnabled(Boolean(settings.autoBackupEnabled));
  }

  async function readCommitted() {
    if (service.runtime === "demo") return current.current;
    const token = ++revision.current;
    try {
      const settings = await service.readSettings?.();
      if (!settings || token !== revision.current) return null;
      current.current = snapshot(settings);
      setRunning(current.current);
      return current.current;
    } catch {
      // Skip this run if we cannot establish that it is still enabled.
      return null;
    }
  }

  useEffect(() => {
    function onFocus() { void readCommitted(); }
    if (service.runtime === "tauri") window.addEventListener("focus", onFocus);
    return () => {
      revision.current += 1;
      current.current = null;
      window.removeEventListener("focus", onFocus);
    };
  }, [service]);

  async function canRun(key: "autoCheckEnabled" | "autoBackupEnabled") {
    const latest = await readCommitted();
    return latest !== null && latest === current.current && latest[key]
      && latest.autoCheckInterval === running?.autoCheckInterval;
  }

  const editor = {
    backupRoot, setBackupRoot, skillsRoot, setSkillsRoot, defaultSyncTargets, setDefaultSyncTargets,
    syncBackupKeep, setSyncBackupKeep, autoCheckInterval, setAutoCheckInterval,
    autoCheckEnabled, setAutoCheckEnabled, autoBackupEnabled, setAutoBackupEnabled,
    availableSyncTargets: (baseline?.availableSyncTargets?.length ? baseline.availableSyncTargets : fallbackSyncTargets)
      .filter((target) => copyTarget(target.id)),
    githubTokenConfigured: Boolean(baseline?.githubTokenConfigured),
    githubTokenStatus: baseline?.githubTokenStatus || (baseline?.githubTokenConfigured ? "saved_unverified" : "not_configured"),
    githubTokenLastVerified: baseline?.githubTokenLastVerified || null,
  };
  const draft = {
    backupRoot, skillsRoot, skillLibraryRoot: skillsRoot, defaultSyncTargets,
    syncBackupKeep, autoCheckInterval, autoCheckEnabled, autoBackupEnabled,
  };
  const syncDirty = expected && (expected.skillLibraryRoot !== skillsRoot || expected.syncBackupKeep !== syncBackupKeep
    || expected.defaultSyncTargets.length !== defaultSyncTargets.length
    || expected.defaultSyncTargets.some(id => !defaultSyncTargets.includes(id)));
  const changed = JSON.stringify(expected) !== JSON.stringify(running);
  return { editor, draft, expected, syncDirty, changed, running, applySettings, canRun };
}
