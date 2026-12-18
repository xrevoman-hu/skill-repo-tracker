import type { ReactNode } from "react";
import { Button } from "./UiPrimitives";
import "./preferences.css";

type Translate = (key: string) => string;
type Strategy = "keep-local" | "overwrite" | "duplicate";

type SettingsSectionProps = {
  title: ReactNode;
  note?: ReactNode;
  wide?: boolean;
  children: ReactNode;
};

export function SettingsSection({ title, note, wide = false, children }: SettingsSectionProps) {
  return (
    <section className={`settings-section ${wide ? "wide" : ""}`}>
      <div className="settings-section-header">
        <h2>{title}</h2>
      </div>
      {note && <p className="settings-note section-note">{note}</p>}
      <div className="settings-section-body">{children}</div>
    </section>
  );
}

type SettingRowProps = {
  label: ReactNode;
  description?: ReactNode;
  controlId?: string;
  stacked?: boolean;
  children: ReactNode;
};

export function SettingRow({ label, description, controlId, stacked = false, children }: SettingRowProps) {
  return (
    <div className={`setting-row ${stacked ? "stacked" : ""}`}>
      <div className="setting-label">
        {controlId ? <label htmlFor={controlId}>{label}</label> : <span>{label}</span>}
        {description && <p className="setting-description">{description}</p>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

export function AppearanceSettings({
  theme, setTheme, density, setDensity, language, setLanguage, t,
}: {
  theme: "light" | "dark";
  setTheme: (value: "light" | "dark") => void;
  density: "comfortable" | "compact";
  setDensity: (value: "comfortable" | "compact") => void;
  language: "zh" | "en";
  setLanguage: (value: "zh" | "en") => void;
  t: Translate;
}) {
  return (
    <SettingsSection title={t("appearanceLanguage")}>
      <SettingRow label={t("theme")}>
        <div className="choice-row">
          <button
            aria-pressed={theme === "light"}
            className={theme === "light" ? "selected" : ""}
            onClick={() => setTheme("light")}
            type="button"
          >
            {t("lightTheme")}
          </button>
          <button
            aria-pressed={theme === "dark"}
            className={theme === "dark" ? "selected" : ""}
            onClick={() => setTheme("dark")}
            type="button"
          >
            {t("darkTheme")}
          </button>
        </div>
      </SettingRow>
      <SettingRow label={t("language")}>
        <div className="choice-row">
          <button
            aria-pressed={language === "zh"}
            className={language === "zh" ? "selected" : ""}
            onClick={() => setLanguage("zh")}
            type="button"
          >
            {t("chinese")}
          </button>
          <button
            aria-pressed={language === "en"}
            className={language === "en" ? "selected" : ""}
            onClick={() => setLanguage("en")}
            type="button"
          >
            {t("english")}
          </button>
        </div>
      </SettingRow>
      <SettingRow label={t("density")}>
        <div className="choice-row">
          <button
            aria-pressed={density === "comfortable"}
            className={density === "comfortable" ? "selected" : ""}
            onClick={() => setDensity("comfortable")}
            type="button"
          >
            {t("comfortable")}
          </button>
          <button
            aria-pressed={density === "compact"}
            className={density === "compact" ? "selected" : ""}
            onClick={() => setDensity("compact")}
            type="button"
          >
            {t("compact")}
          </button>
        </div>
      </SettingRow>
    </SettingsSection>
  );
}

export function ScheduleSettings({
  autoCheckInterval, setAutoCheckInterval, autoCheckEnabled, setAutoCheckEnabled,
  autoBackupEnabled, setAutoBackupEnabled, nextCheck, nextBackup, language, t,
}: {
  autoCheckInterval: number;
  setAutoCheckInterval: (value: number) => void;
  autoCheckEnabled: boolean;
  setAutoCheckEnabled: (value: boolean) => void;
  autoBackupEnabled: boolean;
  setAutoBackupEnabled: (value: boolean) => void;
  nextCheck: string;
  nextBackup: string;
  language: string;
  t: Translate;
}) {
  return (
    <SettingsSection title={t("schedule")} note={t("scheduleSavedOnly")}>
      <SettingRow controlId="auto-check-interval-input" label={t("autoCheckInterval")}>
        <div className="range-row">
          <input
            id="auto-check-interval-input"
            max="180"
            min="15"
            onChange={(event) => setAutoCheckInterval(Number(event.target.value))}
            step="15"
            type="range"
            value={autoCheckInterval}
          />
          <strong>{language === "zh" ? `${autoCheckInterval} 分钟` : `${autoCheckInterval} min`}</strong>
        </div>
      </SettingRow>
      <SettingRow label={t("autoCheckEnabled")}>
        <label className="switch-row compact-switch">
          <input
            checked={autoCheckEnabled}
            onChange={(event) => setAutoCheckEnabled(event.target.checked)}
            type="checkbox"
          />
          <span>{language === "zh" ? `每 ${autoCheckInterval} 分钟检测一次` : `Every ${autoCheckInterval} minutes`}</span>
        </label>
      </SettingRow>
      <SettingRow label={t("autoBackupEnabled")}>
        <label className="switch-row compact-switch">
          <input
            checked={autoBackupEnabled}
            onChange={(event) => setAutoBackupEnabled(event.target.checked)}
            type="checkbox"
          />
          <span>{language === "zh" ? "仅备份有更新仓库" : "Updated repositories only"}</span>
        </label>
      </SettingRow>
      <div className="status-card compact-status">
        <span>{t("nextRun")}</span>
        <strong>
          {[
            nextCheck && (language === "zh" ? `检测 ${nextCheck}` : `Check ${nextCheck}`),
            nextBackup && (language === "zh" ? `备份 ${nextBackup}` : `Backup ${nextBackup}`),
          ].filter(Boolean).join(" / ") || t("autoCheckDisabled")}
        </strong>
      </div>
    </SettingsSection>
  );
}

export function MigrationSettings({
  migrationIncludePrompts, setMigrationIncludePrompts,
  migrationConflictStrategy, setMigrationConflictStrategy, migrationStatus,
  exportMigrationPackage, importMigrationPackage, isPending, t,
}: {
  migrationIncludePrompts: boolean;
  setMigrationIncludePrompts: (value: boolean) => void;
  migrationConflictStrategy: Strategy;
  setMigrationConflictStrategy: (value: Strategy) => void;
  migrationStatus: string;
  exportMigrationPackage: () => void | Promise<void>;
  importMigrationPackage: () => void | Promise<void>;
  isPending: (key: string) => boolean;
  t: Translate;
}) {
  return (
    <details className="settings-section settings-disclosure">
      <summary>{t("dataMigration")}</summary>
      <p className="settings-note">{t("dataMigrationHelp")}</p>
      <div className="settings-section-body">
        <label className="switch-row compact-switch migration-prompt-toggle">
          <input
            checked={migrationIncludePrompts}
            onChange={(event) => setMigrationIncludePrompts(event.target.checked)}
            type="checkbox"
          />
          <span>{t("migrationIncludePrompts")}</span>
        </label>
        <p className="settings-note">{t("migrationV1Hint")}</p>
        {migrationIncludePrompts && (
          <p className="settings-note warning migration-secret-warning" role="alert">
            {t("migrationPromptSecretWarning")}
          </p>
        )}
        <label className="migration-strategy-field">
          <span>{t("migrationConflictStrategy")}</span>
          <select
            aria-label={t("migrationConflictStrategy")}
            onChange={(event) => setMigrationConflictStrategy(event.target.value as Strategy)}
            value={migrationConflictStrategy}
          >
            <option value="keep-local">{t("migrationKeepLocal")}</option>
            <option value="overwrite">{t("migrationOverwrite")}</option>
            <option value="duplicate">{t("migrationDuplicate")}</option>
          </select>
        </label>
        <div className="action-grid">
          <Button
            onClick={exportMigrationPackage}
            pending={isPending("exportMigrationPackage")}
            pendingLabel={t("exporting")}
          >
            {t("exportData")}
          </Button>
          <Button
            onClick={importMigrationPackage}
            pending={isPending("importMigrationPackage")}
            pendingLabel={t("importing")}
          >
            {t("importData")}
          </Button>
        </div>
        <p className="settings-note">{t("migrationTokenNote")}</p>
        {migrationStatus && <p className="settings-note migration-status">{migrationStatus}</p>}
      </div>
    </details>
  );
}
