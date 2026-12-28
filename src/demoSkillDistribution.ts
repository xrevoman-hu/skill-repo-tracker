import type { UiSkill } from "./api";
import { linkTargets } from "./skillDistribution";
import type {
  ConversionPreview, ConversionRequest, ExportResult, FolderChange, FolderExport,
  LinkTarget, SetSkillLink, SkillDistribution, SkillFolder, SkillLink,
} from "./skillDistribution";

export class DemoSkillDistribution implements SkillDistribution {
  private folders: SkillFolder[] = [];
  private nextFolder = 1;
  private states = new Map<string, SkillLink>();
  private results = new Map<string, ExportResult>();
  private legacy = true;

  constructor(private readonly catalog: UiSkill[]) {}

  async listSkillFolders() { return this.folders; }

  async saveSkillFolder(request: FolderChange) {
    const { action, folderId, expectedRevision, skillIds = [] } = request;
    const name = request.name?.trim();
    if (action === "create" || action === "rename") {
      if (!name || this.folders.some(folder => folder.name === name && folder.id !== folderId)) {
        throw new Error("文件夹名称为空或已存在 / Choose a unique folder name");
      }
    }
    if (action === "create") {
      this.folders = [...this.folders, { id: String(this.nextFolder++), name: name!, revision: 1, members: [] }];
    } else {
      const item = this.folder(folderId, expectedRevision);
      if (action === "delete") {
        this.folders = this.folders.filter(folder => folder !== item);
      } else {
        const members = action === "rename" ? item.members : skillIds.map(skillId => {
          const skill = this.catalog.find(entry => entry.id === skillId);
          return { skillId, name: skill?.name || skillId, repoName: skill?.repo || "", missing: !skill };
        });
        this.folders = this.folders.map(folder => folder === item
          ? { ...folder, name: name || folder.name, members, revision: folder.revision + 1 } : folder);
      }
    }
    return this.folders;
  }

  private folder(id: string | undefined, revision: number | undefined) {
    const folder = this.folders.find(entry => entry.id === id);
    if (!folder || revision !== folder.revision) throw new Error("文件夹已变更 / Folder changed");
    return folder;
  }

  async exportSkillFolder({ folderId, expectedRevision, opId }: FolderExport) {
    const { members } = this.folder(folderId, expectedRevision);
    const result: ExportResult = {
      status: "demo", count: members.length, path: null, updated: [],
      message: members.map(member => "skills/" + member.name + "/").join("  "),
    };
    this.results.set(opId, result);
    return result;
  }

  async skillOperationStatus(opId: string, _cancel: boolean) {
    const result = this.results.get(opId);
    if (!result) throw new Error("未找到操作 / Operation not found");
    return result;
  }

  private link(skillId: string, target: LinkTarget): SkillLink {
    return this.states.get(skillId + target) || {
      skillId, target, state: this.legacy && skillId === "prd" && target === "claude" ? "legacy" : "off",
      reason: "", observed: "initial",
    };
  }

  async listSkillLinks(skillIds: string[]) {
    return skillIds.flatMap(skillId => linkTargets.map(target => this.link(skillId, target)));
  }

  async setSkillLink({ skillId, linked, target, observed, opId }: SetSkillLink) {
    const current = this.link(skillId, target);
    if (current.observed !== observed || current.state !== (linked ? "off" : "linked")) {
      throw new Error("链接已变更 / Link changed");
    }
    const next: SkillLink = { ...current, state: linked ? "linked" : "off", observed: opId };
    this.states.set(skillId + target, next);
    return next;
  }

  async previewSkillConversion(): Promise<ConversionPreview> {
    return {
      previewId: "demo", backupRoot: "Demo",
      items: this.legacy ? [{
        skillId: "prd", name: "spec-writer-skill", target: "claude", eligible: true, reason: "",
      }] : [],
    };
  }

  async applySkillConversion({ choices, opId }: ConversionRequest) {
    const choice = choices.find(item => item.skillId === "prd" && item.target === "claude" && item.confirmed);
    if (!this.legacy || !choice) throw new Error("请重新预览 / Preview again");
    this.legacy = false;
    this.states.set("prdclaude", {
      ...this.link("prd", "claude"), state: choice.linked ? "linked" : "off", observed: opId,
    });
    return { completed: 1, failed: 0, remaining: 0, backupPath: "", message: "Demo" };
  }
}
