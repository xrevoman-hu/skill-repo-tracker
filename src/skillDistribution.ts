export const linkTargets = ["codex", "claude"] as const;
export type LinkTarget = (typeof linkTargets)[number];
export const targetName = { codex: "Codex", claude: "Claude Code" };

export function copyTarget(id: string) {
  return id !== "codex" && id !== "claude";
}

export function operationId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type SkillFolderMember = { skillId: string; name: string; repoName: string; missing: boolean };
export type SkillFolder = {
  id: string; name: string; revision: number; catalogRevision?: string; members: SkillFolderMember[];
};
export type FolderChange = {
  action: "create" | "rename" | "replaceMembers" | "delete";
  opId: string;
  folderId?: string;
  expectedRevision?: number;
  catalogRevision?: string;
  name?: string;
  skillIds?: string[];
};
export type FolderExport = { folderId: string; expectedRevision: number; opId: string; language?: "zh" | "en" };
export type ExportResult = {
  status: "completed" | "cancelled" | "failed" | "unverified" | "running" | "demo";
  count: number;
  path: string | null;
  updated: string[];
  message: string;
};
export type SkillLink = {
  skillId: string;
  target: LinkTarget;
  state: "linked" | "off" | "missing" | "broken" | "external" | "legacy" | "conflict" | "recovery";
  observed: string;
  reason: string;
};
export type SetSkillLink = Pick<SkillLink, "skillId" | "target" | "observed"> & {
  linked: boolean;
  opId: string;
};
export type ConversionItem = Pick<SkillLink, "skillId" | "target" | "reason"> & {
  name: string;
  eligible: boolean;
  action?: "convert" | "recover" | "restore";
};
export type ConversionPreview = { previewId: string; items: ConversionItem[]; backupRoot: string };
export type ConversionChoice = Pick<SkillLink, "skillId" | "target"> & { linked: boolean; confirmed: boolean };
export type ConversionRequest = { previewId: string; choices: ConversionChoice[]; opId: string };
export type ConversionResult = {
  completed: number;
  failed: number;
  remaining: number;
  backupPath: string;
  message: string;
};

export interface SkillDistribution {
  listSkillFolders(): Promise<SkillFolder[]>;
  saveSkillFolder(request: FolderChange): Promise<SkillFolder[]>;
  exportSkillFolder(request: FolderExport): Promise<ExportResult>;
  skillOperationStatus(opId: string, cancel: boolean): Promise<ExportResult>;
  listSkillLinks(skillIds: string[]): Promise<SkillLink[]>;
  setSkillLink(request: SetSkillLink): Promise<SkillLink>;
  previewSkillConversion(): Promise<ConversionPreview>;
  applySkillConversion(request: ConversionRequest): Promise<ConversionResult>;
}
