import type { CredentialAgentClient } from "./credentialTypes";

export type WorkspaceAgentRequest =
  | { action: "status" | "enable" | "disable" }
  | { action: "guide"; client: CredentialAgentClient };

export type WorkspaceAgentResult = {
  enabled: boolean;
  guide?: string;
};

export type WorkspaceSession = (request: WorkspaceAgentRequest) => Promise<WorkspaceAgentResult>;
