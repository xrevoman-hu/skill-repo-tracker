export type WorkspaceAgentRequest = { action: "status" | "enable" | "disable" };
export type WorkspaceAgentResult = { enabled: boolean };

export type WorkspaceSession = (request: WorkspaceAgentRequest) => Promise<WorkspaceAgentResult>;
