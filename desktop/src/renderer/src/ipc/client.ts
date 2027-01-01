import { ROUTES } from '../../../shared/routes';
import type {
  AppPrefs,
  AttachmentGetResult,
  AttachmentUploadResult,
  ConnectInput,
  DaemonRequest,
  DaemonResponse,
  KnowledgeExportResult,
  ManagedDaemonStartInput,
  ManagedDaemonStartResult,
  RevealResult,
  StreamCancelInput,
  StreamSpec,
} from '../../../shared/ipc';
import type {
  AgentDefinitionDraftRequest,
  AgentDefinitionDraftResponse,
  AgentDraftRequest,
  AgentDraftResponse,
  AgentModelsResponse,
  AgentProfileDetailResponse,
  RuntimeQuotaResponse,
  AgentProfileRequest,
  AgentProfilesResponse,
  AgentsResponse,
  ChangesResponse,
  ConfigResponse,
  CreateTurnResponse,
  QuickPromptResponse,
  QuickPromptScopeType,
  QuickPromptsResponse,
  DeleteWorkspaceResponse,
  DiffResponse,
  DirectoriesResponse,
  FileContentDto,
  FilesResponse,
  HealthDto,
  CreateKnowledgeDocRequest,
  DeleteKnowledgeDocResponse,
  McpServerRequest,
  McpServerResponse,
  McpServersResponse,
  McpServerTestResponse,
  RuntimeSkillsResponse,
  SkillResponse,
  SkillsResponse,
  SkillRuntime,
  UpsertSkillRequest,
  KnowledgeDocDto,
  KnowledgeDocResponse,
  KnowledgeDocsResponse,
  KnowledgePlanStatus,
  KnowledgeVerifyResponse,
  UpdateKnowledgeDocRequest,
  AdvisorTemplateResponse,
  AdvisorTemplatesResponse,
  ContinuePanelRequest,
  ContinuePanelResponse,
  SaveAdvisorTemplateRequest,
  UpdateAdvisorTemplateRequest,
  CreatePanelRequest,
  CreatePanelResponse,
  DraftPanelRequest,
  DraftPanelResponse,
  ImplementPlanResponse,
  OrganizeSessionOverviewResponse,
  PanelDetailResponse,
  PanelOpResponse,
  PanelOpsResponse,
  PanelsResponse,
  PlanDiffDto,
  PlanResponse,
  PlanVersionDetailResponse,
  PlanVersionsResponse,
  PlansResponse,
  SessionOverviewItemDto,
  SessionOverviewResponse,
  SessionPanelResponse,
  CreateMemoryItemRequest,
  MemoryBriefDto,
  MemoryEpisodesResponse,
  MemoryItemResponse,
  MemoryItemsResponse,
  MemoryRememberRequest,
  MemorySearchResponse,
  MemorySessionModeRequest,
  MemoryShareClassDto,
  MemoryStatusDto,
  UpdateMemoryItemRequest,
  WorkspaceMemoryDto,
  PermissionDecision,
  PermissionDto,
  PermissionGrantDto,
  ProductPermissionMode,
  ReplyStyleMode,
  ProviderDto,
  ProvidersResponse,
  ProviderResponse,
  ProviderTestResponse,
  RunNowResponse,
  ScheduledTaskDetailResponse,
  ScheduledTaskDto,
  ScheduledTasksResponse,
  CreateScheduledTaskRequest,
  UpdateScheduledTaskRequest,
  TaskConfigSessionResponse,
  TodoDto,
  TodosResponse,
  TodoTagsResponse,
  CreateTodoRequest,
  UpdateTodoRequest,
  CreateTodoSubtaskRequest,
  UpdateTodoSubtaskRequest,
  PeerConnectionDto,
  PeerExposedAgentDto,
  PeerInviteDto,
  PeerSessionsResponse,
  SessionAgentDetailResponse,
  SessionAgentsResponse,
  CreateSessionRequest,
  CreateSessionResponse,
  SessionDetailResponse,
  SessionsResponse,
  SetSessionLeaderResponse,
  UpdateSessionModelResponse,
  SseFrame,
  ApplyWorkspaceTemplateResponse,
  ResetWorkspaceTemplateRequest,
  ResetWorkspaceTemplateResponse,
  SpaceTemplatesResponse,
  WorkspaceDirsResponse,
  WorkspaceInstructionsDto,
  WorkspaceResponse,
  WorkspaceShortcutsResponse,
  WorkspacesResponse,
} from '../../../shared/contract';

/**
 * The typed face of the daemon, over the single generic IPC proxy. Paths come
 * from shared/routes.ts so a typo fails the build here rather than 404ing at
 * runtime.
 */
/**
 * Which daemon API calls go to. Main holds several connections at once (§4), so
 * every request must name one; the connection store keeps this in step with the
 * host the rail and main area are scoped to. Kept here rather than threaded
 * through ~25 call sites that all target "whatever is on screen".
 */
let activeConnectionId: string | null = null;

export function setActiveConnectionId(id: string | null): void {
  activeConnectionId = id;
}

/**
 * Reveal a file / open a directory on the daemon's machine. Main re-checks both
 * "local daemon" and "path exists", so a stale menu cannot bypass either.
 */
export function revealPath(path: string, kind: 'file' | 'directory'): Promise<RevealResult> {
  if (!activeConnectionId) {
    return Promise.resolve({ ok: false, code: 'not_connected', message: '尚未连接 daemon' });
  }
  return window.paboot.revealPath({ connectionId: activeConnectionId, path, kind });
}

export function exportKnowledge(
  workspaceId: string,
  suggestedName?: string,
): Promise<KnowledgeExportResult> {
  if (!activeConnectionId) {
    return Promise.resolve({ ok: false, code: 'not_connected', message: '尚未连接 daemon' });
  }
  return window.paboot.knowledgeExport({ connectionId: activeConnectionId, workspaceId, suggestedName });
}

export function uploadAttachment(
  bytes: Uint8Array,
  contentType: string,
): Promise<AttachmentUploadResult> {
  if (!activeConnectionId) {
    return Promise.resolve({
      status: 0,
      ok: false,
      data: { error: 'not_connected', message: '尚未连接 daemon' },
    });
  }
  return window.paboot.uploadAttachment({ connectionId: activeConnectionId, bytes, contentType });
}

export function attachmentBytes(id: string): Promise<AttachmentGetResult> {
  if (!activeConnectionId) {
    return Promise.resolve({
      status: 0,
      ok: false,
      contentType: null,
      data: null,
      error: { error: 'not_connected', message: '尚未连接 daemon' },
    });
  }
  return window.paboot.attachmentBytes({ connectionId: activeConnectionId, id });
}

export async function daemonRequest<T>(
  req: Omit<DaemonRequest, 'connectionId'>,
  connectionId: string | undefined = activeConnectionId ?? undefined,
): Promise<DaemonResponse<T>> {
  if (!connectionId) {
    return { status: 0, ok: false, data: { error: 'not_connected', message: '尚未连接 daemon' } } as DaemonResponse<T>;
  }
  return (await window.paboot.request({ ...req, connectionId })) as DaemonResponse<T>;
}

const request = daemonRequest;

export const connectionApi = {
  boot: () => window.paboot.boot(),
  get: () => window.paboot.connGet(),
  list: () => window.paboot.connList(),
  remove: (id: string) => window.paboot.connRemove(id),
  set: (input: ConnectInput) => window.paboot.connSet(input),
  clear: (id?: string) => window.paboot.connClear(id),
  probe: () => window.paboot.connProbe(),
  recent: () => window.paboot.recentList(),
  streamStart: (spec: StreamSpec) => window.paboot.streamStart(spec),
  streamCancel: (input: StreamCancelInput) => window.paboot.streamCancel(input),
  prefsGet: (): Promise<AppPrefs> => window.paboot.prefsGet(),
  daemonStart: (input: ManagedDaemonStartInput): Promise<ManagedDaemonStartResult> =>
    window.paboot.daemonStart(input),
};

export const api = {
  health: () => request<HealthDto>({ method: 'GET', path: ROUTES.health }),
  agents: () => request<AgentsResponse>({ method: 'GET', path: ROUTES.agents }),
  agentModels: (id: string, opts?: { refresh?: boolean }) =>
    request<AgentModelsResponse>({ method: 'GET', path: ROUTES.agentModels(id, opts?.refresh) }),
  /** Subscription quota for a runtime; `supported: false` is the normal answer. */
  agentQuota: (id: string, opts?: { refresh?: boolean }) =>
    request<RuntimeQuotaResponse>({
      method: 'GET',
      path: ROUTES.agentQuota(id, opts?.refresh),
      // Antigravity (`agy usage --json`) allows up to 25s on daemon; exceed that
      // so the client does not abort a probe that is still running normally.
      timeoutMs: 30_000,
    }),
  providers: () => request<ProvidersResponse>({ method: 'GET', path: ROUTES.providers }),
  createProvider: (body: {
    id: string;
    kind: 'anthropic' | 'openai';
    label?: string;
    baseUrl: string;
    apiKey?: string | null;
    models?: ProviderDto['models'];
  }) => request<ProviderResponse>({ method: 'POST', path: ROUTES.providers, body }),
  updateProvider: (id: string, body: {
    kind?: 'anthropic' | 'openai';
    label?: string;
    baseUrl?: string;
    apiKey?: string | null;
    models?: ProviderDto['models'];
  }) => request<ProviderResponse>({ method: 'PATCH', path: ROUTES.provider(id), body }),
  deleteProvider: (id: string) =>
    request<{ ok: boolean; id: string }>({ method: 'DELETE', path: ROUTES.provider(id) }),
  testProvider: (id: string) =>
    request<ProviderTestResponse>({ method: 'POST', path: ROUTES.providerTest(id) }),
  refreshProviderModels: (id: string) =>
    request<ProviderResponse>({ method: 'POST', path: ROUTES.providerModelsRefresh(id) }),
  updateSessionModel: (id: string, model: string | null, modelParameters: Record<string, string> | null) =>
    request<UpdateSessionModelResponse>({
      method: 'PATCH',
      path: ROUTES.sessionModel(id),
      body: { model, modelParameters },
    }),
  spaceTemplates: () =>
    request<SpaceTemplatesResponse>({ method: 'GET', path: ROUTES.spaceTemplates }),
  workspaces: () => request<WorkspacesResponse>({ method: 'GET', path: ROUTES.workspaces }),
  /** All currently running runs across workspaces (used for topbar workspace badges). */
  activeRuns: () =>
    request<{ runs: Array<{ id: string; sessionId: string | null; workspaceId: string | null }> }>({
      method: 'GET',
      path: ROUTES.runs,
    }),
  config: () => request<ConfigResponse>({ method: 'GET', path: ROUTES.config }),
  updateConfig: (patch: {
    defaultPermissionMode?: ProductPermissionMode;
    defaultWorkspaceId?: string;
    defaultModel?: string | null;
    memoryModel?: string | null;
    replyStyle?: { mode?: ReplyStyleMode; custom?: string | null };
  }) =>
    request<{ ok: boolean; config: ConfigResponse }>({ method: 'PATCH', path: ROUTES.config, body: patch }),
  createWorkspace: (
    pathOrInput:
      | string
      | {
          path?: string;
          name?: string;
          managedCwd?: boolean;
          templateKey?: string | null;
          dirs?: string[];
        },
    name?: string,
  ) => {
    const body =
      typeof pathOrInput === 'string'
        ? name?.trim()
          ? { path: pathOrInput, name }
          : { path: pathOrInput }
        : {
            ...(pathOrInput.path?.trim() ? { path: pathOrInput.path.trim() } : {}),
            ...(pathOrInput.name?.trim() ? { name: pathOrInput.name.trim() } : {}),
            ...(pathOrInput.managedCwd ? { managedCwd: true } : {}),
            ...(pathOrInput.templateKey ? { templateKey: pathOrInput.templateKey } : {}),
            ...(pathOrInput.dirs && pathOrInput.dirs.length > 0 ? { dirs: pathOrInput.dirs } : {}),
          };
    return request<WorkspaceResponse>({
      method: 'POST',
      path: ROUTES.workspaces,
      body,
    });
  },
  applyWorkspaceTemplate: (id: string, templateKey: string | null) =>
    request<ApplyWorkspaceTemplateResponse>({
      method: 'PUT',
      path: ROUTES.workspaceTemplate(id),
      body: { templateKey },
    }),
  resetWorkspaceTemplate: (id: string, body: ResetWorkspaceTemplateRequest = {}) =>
    request<ResetWorkspaceTemplateResponse>({
      method: 'POST',
      path: ROUTES.workspaceTemplateReset(id),
      body,
    }),
  updateWorkspace: (
    id: string,
    patch: {
      name?: string;
      enabled?: boolean;
      defaultRuntime?: string | null;
      defaultPermissionMode?: ProductPermissionMode | null;
    },
  ) =>
    request<WorkspaceResponse>({ method: 'PATCH', path: ROUTES.workspace(id), body: patch }),
  deleteWorkspace: (id: string, cascade: boolean) =>
    request<DeleteWorkspaceResponse>({
      method: 'DELETE',
      path: ROUTES.workspace(id),
      query: cascade ? { cascade: 1 } : undefined,
    }),
  addWorkspaceDir: (id: string, path: string) =>
    request<WorkspaceDirsResponse>({ method: 'POST', path: ROUTES.workspaceDirs(id), body: { path } }),
  removeWorkspaceDir: (id: string, path: string) =>
    request<WorkspaceDirsResponse>({ method: 'DELETE', path: ROUTES.workspaceDirs(id), body: { path } }),
  addWorkspaceShortcut: (id: string, path: string) =>
    request<WorkspaceShortcutsResponse>({ method: 'POST', path: ROUTES.workspaceShortcuts(id), body: { path } }),
  removeWorkspaceShortcut: (id: string, path: string) =>
    request<WorkspaceShortcutsResponse>({ method: 'DELETE', path: ROUTES.workspaceShortcuts(id), body: { path } }),
  workspaceInstructions: (id: string) =>
    request<WorkspaceInstructionsDto>({ method: 'GET', path: ROUTES.workspaceInstructions(id) }),
  saveWorkspaceInstructions: (id: string, content: string) =>
    request<WorkspaceInstructionsDto>({
      method: 'PUT',
      path: ROUTES.workspaceInstructions(id),
      body: { content },
    }),
  directories: (path?: string, showHidden?: boolean) =>
    request<DirectoriesResponse>({
      method: 'GET',
      path: ROUTES.directories,
      query: { path, showHidden },
    }),
  files: (params: {
    workspaceId?: string;
    root?: string;
    path?: string;
    cursor?: string;
    limit?: number;
    showHidden?: boolean;
    showIgnored?: boolean;
  }) => request<FilesResponse>({ method: 'GET', path: ROUTES.files, query: { ...params } }),
  fileContent: (params: { workspaceId?: string; root?: string; path: string }) =>
    request<FileContentDto>({ method: 'GET', path: ROUTES.fileContent, query: { ...params } }),
  changes: (params: { workspaceId?: string; root?: string }) =>
    request<ChangesResponse>({ method: 'GET', path: ROUTES.changes, query: { ...params } }),
  changesDiff: (params: { workspaceId?: string; root?: string; path: string }) =>
    request<DiffResponse>({ method: 'GET', path: ROUTES.changesDiff, query: { ...params } }),
  sessions: (workspaceId?: string) =>
    request<SessionsResponse>({
      method: 'GET',
      path: ROUTES.sessions,
      query: { workspaceId },
    }),
  // The optional connection pins a request to the host that owns it. Sending
  // from a chat must not be rerouted to whichever host is active by the time
  // the request leaves (e.g. the user switched hosts mid-send).
  createSession: (body: CreateSessionRequest, connectionId?: string) =>
    request<CreateSessionResponse>({ method: 'POST', path: ROUTES.sessions, body }, connectionId),
  session: (id: string, options?: { limit?: number }) =>
    request<SessionDetailResponse>({
      method: 'GET',
      path: ROUTES.session(id),
      query: options?.limit !== undefined ? { limit: options.limit } : undefined,
    }),
  sessionMessages: (id: string, options: { beforeSeq?: number; limit?: number } = {}) =>
    request<import('../../../shared/contract').SessionMessagesPageResponse>({
      method: 'GET',
      path: ROUTES.sessionMessages(id),
      query: { beforeSeq: options.beforeSeq, limit: options.limit },
    }),

  // Agent profiles（会话里的「助手」）。老 daemon 上这些端点 404 —— 调用方据此把
  // 入口藏起来，而不是当成错误弹给用户。
  workspaceAgents: (workspaceId: string, includeDisabled = false) =>
    request<AgentProfilesResponse>({
      method: 'GET',
      path: ROUTES.workspaceAgents(workspaceId),
      query: includeDisabled ? { includeDisabled: '1' } : undefined,
    }),
  createAgentProfile: (workspaceId: string, body: AgentProfileRequest) =>
    request<AgentProfileDetailResponse>({
      method: 'POST',
      path: ROUTES.workspaceAgents(workspaceId),
      body,
    }),
  agentProfile: (id: string) =>
    request<AgentProfileDetailResponse>({ method: 'GET', path: ROUTES.agentProfiles(id) }),
  // These call a model: they need more than the 15s default, and less than the
  // daemon's own abort so its readable error wins.
  draftAgentDefinition: (workspaceId: string, body: AgentDefinitionDraftRequest) =>
    request<AgentDefinitionDraftResponse>({
      method: 'POST',
      path: ROUTES.workspaceAgentDefinitionDraft(workspaceId),
      body,
      timeoutMs: 45_000,
    }),
  draftAgentFromIdea: (workspaceId: string, body: AgentDraftRequest) =>
    request<AgentDraftResponse>({
      method: 'POST',
      path: ROUTES.workspaceAgentDraft(workspaceId),
      body,
      timeoutMs: 45_000,
    }),
  updateAgentProfile: (id: string, body: AgentProfileRequest) =>
    request<AgentProfileDetailResponse>({
      method: 'PATCH',
      path: ROUTES.agentProfiles(id),
      body,
    }),
  deleteAgentProfile: (id: string) =>
    request<{ ok: boolean }>({ method: 'DELETE', path: ROUTES.agentProfiles(id) }),

  // MCP servers & skills. Workspace-scoped skill calls pass the workspace id;
  // without it the daemon manages the global user scope.
  mcpServers: () => request<McpServersResponse>({ method: 'GET', path: ROUTES.mcpServers }),
  mcpServer: (id: string) =>
    request<McpServerResponse>({ method: 'GET', path: ROUTES.mcpServer(id) }),
  createMcpServer: (body: McpServerRequest) =>
    request<McpServerResponse>({ method: 'POST', path: ROUTES.mcpServers, body }),
  updateMcpServer: (id: string, body: Partial<McpServerRequest>) =>
    request<McpServerResponse>({ method: 'PATCH', path: ROUTES.mcpServer(id), body }),
  deleteMcpServer: (id: string) =>
    request<{ ok: boolean; id: string }>({ method: 'DELETE', path: ROUTES.mcpServer(id) }),
  testMcpServer: (id: string) =>
    request<McpServerTestResponse>({
      method: 'POST',
      path: ROUTES.mcpServerTest(id),
      timeoutMs: 20_000,
    }),
  skills: (workspaceId?: string | null) =>
    request<SkillsResponse>({
      method: 'GET',
      path: workspaceId ? ROUTES.workspaceSkills(workspaceId) : ROUTES.skills,
    }),
  skill: (id: string, workspaceId?: string | null) =>
    request<SkillResponse>({
      method: 'GET',
      path: workspaceId ? ROUTES.workspaceSkill(workspaceId, id) : ROUTES.skill(id),
    }),
  upsertSkill: (id: string, body: UpsertSkillRequest, workspaceId?: string | null) =>
    request<SkillResponse>({
      method: 'PUT',
      path: workspaceId ? ROUTES.workspaceSkill(workspaceId, id) : ROUTES.skill(id),
      body,
    }),
  deleteSkill: (id: string, workspaceId?: string | null) =>
    request<{ ok: boolean; id: string }>({
      method: 'DELETE',
      path: workspaceId ? ROUTES.workspaceSkill(workspaceId, id) : ROUTES.skill(id),
    }),
  setSkillRuntimes: (
    id: string,
    runtimes: SkillRuntime[],
    workspaceId?: string | null,
  ) =>
    request<{ ok: boolean; id: string; runtimes: SkillRuntime[] }>({
      method: 'PUT',
      path: workspaceId
        ? ROUTES.workspaceSkillRuntimes(workspaceId, id)
        : ROUTES.skillRuntimes(id),
      body: { runtimes },
    }),
  runtimeSkills: (workspaceId?: string | null) =>
    request<RuntimeSkillsResponse>({
      method: 'GET',
      path: workspaceId ? ROUTES.workspaceRuntimeSkills(workspaceId) : ROUTES.runtimeSkills,
    }),
  deleteRuntimeSkill: (runtime: SkillRuntime, id: string, workspaceId?: string | null) =>
    request<{ ok: boolean; runtime: string; id: string }>({
      method: 'DELETE',
      path: workspaceId
        ? ROUTES.workspaceRuntimeSkill(workspaceId, runtime, id)
        : ROUTES.runtimeSkill(runtime, id),
    }),
  importSkill: async (input: {
    scope: 'user' | 'workspace';
    workspaceId?: string | null;
    id?: string;
    overwrite?: boolean;
    bytes: Uint8Array;
  }): Promise<DaemonResponse<SkillResponse>> => {
    if (!activeConnectionId) {
      return {
        status: 0,
        ok: false,
        data: { error: 'not_connected', message: '尚未连接 daemon' },
      } as unknown as DaemonResponse<SkillResponse>;
    }
    return (await window.paboot.importSkill({
      connectionId: activeConnectionId,
      ...input,
    })) as DaemonResponse<SkillResponse>;
  },

  // Cross-machine sharing (P3).
  peerExposure: (agentId: string) =>
    request<PeerExposedAgentDto>({ method: 'GET', path: ROUTES.agentExposed(agentId) }),
  setPeerExposure: (agentId: string, body: Record<string, unknown>) =>
    request<PeerExposedAgentDto>({ method: 'POST', path: ROUTES.agentExposed(agentId), body }),
  createPeerInvite: (agentId: string, body: Record<string, unknown> = {}) =>
    request<PeerInviteDto>({ method: 'POST', path: ROUTES.agentExposedInvites(agentId), body }),
  revokePeerTokens: (agentId: string) =>
    request<{ revoked: number }>({ method: 'DELETE', path: ROUTES.agentExposedTokens(agentId) }),
  peers: () => request<{ peers: PeerConnectionDto[] }>({ method: 'GET', path: ROUTES.peers }),
  peerSessions: (workspaceId?: string) =>
    request<PeerSessionsResponse>({ method: 'GET', path: ROUTES.peerSessions(workspaceId) }),
  joinPeer: (body: { url: string; workspaceId?: string; label?: string }) =>
    request<PeerConnectionDto>({ method: 'POST', path: ROUTES.peers, body }),
  removePeer: (id: string) =>
    request<{ ok: boolean }>({ method: 'DELETE', path: ROUTES.peer(id) }),
  probePeer: (id: string) =>
    request<{ online: boolean }>({ method: 'POST', path: ROUTES.peerProbe(id) }),
  /** 发一次输入：202 + 任务列表，答案是走房间流的。 */
  sendTurn: (
    sessionId: string,
    prompt: string,
    mentions: string[],
    commandId: string,
    attachmentIds: string[] = [],
    planId: string | null = null,
    connectionId?: string,
    options?: { parseMentions?: boolean },
  ) =>
    request<CreateTurnResponse>(
      {
        method: 'POST',
        path: ROUTES.sessionTurns(sessionId),
        // A retry carrying the same commandId re-attaches to the same turn.
        body: {
          prompt,
          mentions,
          commandId,
          ...(attachmentIds.length > 0 ? { attachmentIds } : {}),
          ...(planId ? { planId } : {}),
          ...(options?.parseMentions === false ? { parseMentions: false } : {}),
        },
      },
      connectionId,
    ),
  sessionAgents: (sessionId: string, connectionId?: string) =>
    request<SessionAgentsResponse>(
      { method: 'GET', path: ROUTES.sessionAgents(sessionId) },
      connectionId,
    ),
  sessionAgentDetail: (sessionId: string, agentId: string) =>
    request<SessionAgentDetailResponse>({
      method: 'GET',
      path: ROUTES.sessionAgent(sessionId, agentId),
    }),
  cancelSessionRuns: (sessionId: string) =>
    request<{ ok: boolean; cancelled: number }>({
      method: 'POST',
      path: ROUTES.sessionCancel(sessionId),
    }),
  cancelTask: (taskId: string) =>
    request<{ ok: boolean; taskId: string; status: 'cancelled' | 'cancelling' }>({
      method: 'POST',
      path: ROUTES.taskCancel(taskId),
    }),
  setSessionLeader: (sessionId: string, agentId: string) =>
    request<SetSessionLeaderResponse>({
      method: 'POST',
      path: ROUTES.sessionLeader(sessionId),
      body: { agentId },
    }),
  addSessionAgent: (sessionId: string, agentId: string) =>
    request<{ ok: boolean }>({
      method: 'POST',
      path: ROUTES.sessionAgents(sessionId),
      body: { agentId },
    }),
  removeSessionAgent: (sessionId: string, agentId: string) =>
    request<{ ok: boolean }>({ method: 'DELETE', path: ROUTES.sessionAgent(sessionId, agentId) }),
  resetAgentContext: (sessionId: string, agentId: string) =>
    request<{ ok: boolean }>({
      method: 'POST',
      path: ROUTES.sessionAgentReset(sessionId, agentId),
    }),
  renameSession: (id: string, title: string) =>
    request<{ ok: boolean }>({ method: 'PATCH', path: ROUTES.session(id), body: { title } }),
  deleteSession: (id: string) =>
    request<{ ok: boolean }>({ method: 'DELETE', path: ROUTES.session(id) }),
  clearSessionHistory: (id: string) =>
    request<{ ok: boolean; id: string }>({ method: 'POST', path: ROUTES.sessionClearHistory(id) }),
  sessionOverview: (sessionId: string) =>
    request<SessionOverviewResponse>({ method: 'GET', path: ROUTES.sessionOverview(sessionId) }),
  addSessionOverviewItem: (sessionId: string, content: string) =>
    request<{ sessionId: string; item: SessionOverviewItemDto; items: SessionOverviewItemDto[] }>({
      method: 'POST',
      path: ROUTES.sessionOverviewItems(sessionId),
      body: { content },
    }),
  updateSessionOverviewItem: (sessionId: string, itemId: string, content: string) =>
    request<{ sessionId: string; item: SessionOverviewItemDto; items: SessionOverviewItemDto[] }>({
      method: 'PATCH',
      path: ROUTES.sessionOverviewItem(sessionId, itemId),
      body: { content },
    }),
  deleteSessionOverviewItem: (sessionId: string, itemId: string) =>
    request<{ sessionId: string; items: SessionOverviewItemDto[] }>({
      method: 'DELETE',
      path: ROUTES.sessionOverviewItem(sessionId, itemId),
    }),
  organizeSessionOverview: (sessionId: string) =>
    request<OrganizeSessionOverviewResponse>({
      method: 'POST',
      path: ROUTES.sessionOverviewOrganize(sessionId),
    }),
  quickPrompts: (scopeType: QuickPromptScopeType, scopeId: string) =>
    request<QuickPromptsResponse>({
      method: 'GET',
      path: ROUTES.quickPrompts,
      query: { scopeType, scopeId },
    }),
  createQuickPrompt: (body: {
    scopeType: QuickPromptScopeType;
    scopeId: string;
    label?: string;
    content: string;
  }) =>
    request<QuickPromptResponse>({
      method: 'POST',
      path: ROUTES.quickPrompts,
      body,
    }),
  updateQuickPrompt: (id: string, body: { label?: string; content?: string; sortOrder?: number }) =>
    request<QuickPromptResponse>({
      method: 'PATCH',
      path: ROUTES.quickPrompt(id),
      body,
    }),
  deleteQuickPrompt: (id: string) =>
    request<{ ok: boolean }>({
      method: 'DELETE',
      path: ROUTES.quickPrompt(id),
    }),
  sessionPermissions: (sessionId: string) =>
    request<{ mode: ProductPermissionMode; grants: PermissionGrantDto[] }>({
      method: 'GET',
      path: ROUTES.sessionPermissions(sessionId),
    }),
  setSessionPermissionMode: (sessionId: string, mode: ProductPermissionMode) =>
    request<{ ok: boolean; mode?: ProductPermissionMode }>({
      method: 'PATCH',
      path: ROUTES.sessionPermissions(sessionId),
      body: { mode },
    }),
  revokePermissionGrant: (sessionId: string, toolName: string) =>
    request<{ ok: boolean }>({
      method: 'DELETE',
      path: ROUTES.sessionPermissionGrant(sessionId, toolName),
    }),
  revokeAllPermissionGrants: (sessionId: string) =>
    request<{ ok: boolean }>({ method: 'DELETE', path: ROUTES.sessionPermissionGrants(sessionId) }),
  runEvents: (runId: string, after?: number) =>
    request<{ runId: string; events: SseFrame[] }>({
      method: 'GET',
      path: ROUTES.runEvents(runId),
      query: { after },
    }),
  runEventsBatch: (runIds: string[]) =>
    request<import('../../../shared/contract').BatchRunEventsResponse>({
      method: 'POST',
      path: ROUTES.runEventsBatch,
      body: { runIds },
    }),
  decidePermission: (
    permissionId: string,
    decision: PermissionDecision | 'allow_all',
    reason?: string,
    response?: unknown,
  ) =>
    request<{ ok: boolean; permission: PermissionDto }>({
      method: 'POST',
      path: ROUTES.permissionDecision(permissionId),
      // `response` only travels for UserInput answers; the daemon never stores it.
      body: response === undefined ? { decision, reason } : { decision, reason, response },
    }),
  scheduledTasks: (params?: { workspaceId?: string; sessionId?: string }) =>
    request<ScheduledTasksResponse>({ method: 'GET', path: ROUTES.scheduledTasks, query: { ...params } }),
  scheduledTask: (id: string) =>
    request<ScheduledTaskDetailResponse>({ method: 'GET', path: ROUTES.scheduledTask(id) }),
  createScheduledTask: (body: CreateScheduledTaskRequest) =>
    request<{ ok: boolean; task: ScheduledTaskDto }>({ method: 'POST', path: ROUTES.scheduledTasks, body }),
  updateScheduledTask: (id: string, patch: UpdateScheduledTaskRequest) =>
    request<{ ok: boolean; task: ScheduledTaskDto }>({
      method: 'PATCH',
      path: ROUTES.scheduledTask(id),
      body: patch,
    }),
  deleteScheduledTask: (id: string) =>
    request<{ ok: boolean; id: string }>({ method: 'DELETE', path: ROUTES.scheduledTask(id) }),
  runScheduledTaskNow: (id: string) =>
    request<RunNowResponse>({ method: 'POST', path: ROUTES.scheduledTaskRunNow(id) }),
  startTaskConfigSession: (body: { workspaceId?: string; runtime?: string }) =>
    request<TaskConfigSessionResponse>({ method: 'POST', path: ROUTES.taskConfigSession, body }),
  todos: (params?: { status?: string; workspaceId?: string; source?: string; tag?: string; priority?: string }) =>
    request<TodosResponse>({ method: 'GET', path: ROUTES.todos, query: { ...params } }),
  todoTags: () => request<TodoTagsResponse>({ method: 'GET', path: ROUTES.todoTags }),
  createTodo: (body: CreateTodoRequest) =>
    request<{ ok: boolean; todo: TodoDto }>({ method: 'POST', path: ROUTES.todos, body }),
  updateTodo: (id: string, patch: UpdateTodoRequest) =>
    request<{ ok: boolean; todo: TodoDto }>({ method: 'PATCH', path: ROUTES.todo(id), body: patch }),
  deleteTodo: (id: string) =>
    request<{ ok: boolean; id: string }>({ method: 'DELETE', path: ROUTES.todo(id) }),
  addTodoSubtask: (id: string, body: CreateTodoSubtaskRequest) =>
    request<{ ok: boolean; todo: TodoDto }>({ method: 'POST', path: ROUTES.todoSubtasks(id), body }),
  updateTodoSubtask: (id: string, subtaskId: string, body: UpdateTodoSubtaskRequest) =>
    request<{ ok: boolean; todo: TodoDto }>({
      method: 'PATCH',
      path: ROUTES.todoSubtask(id, subtaskId),
      body,
    }),
  deleteTodoSubtask: (id: string, subtaskId: string) =>
    request<{ ok: boolean; todo: TodoDto }>({
      method: 'DELETE',
      path: ROUTES.todoSubtask(id, subtaskId),
    }),
  knowledge: (
    workspaceId: string,
    filter?: { kind?: string; status?: string; verified?: boolean; q?: string },
  ) =>
    request<KnowledgeDocsResponse>({
      method: 'GET',
      path: ROUTES.knowledge(workspaceId),
      query: { ...filter },
    }),
  knowledgeDoc: (workspaceId: string, kid: string) =>
    request<KnowledgeDocResponse>({ method: 'GET', path: ROUTES.knowledgeDoc(workspaceId, kid) }),
  createKnowledgeDoc: (workspaceId: string, body: CreateKnowledgeDocRequest) =>
    request<KnowledgeDocResponse>({ method: 'POST', path: ROUTES.knowledge(workspaceId), body }),
  updateKnowledgeDoc: (workspaceId: string, kid: string, body: UpdateKnowledgeDocRequest) =>
    request<KnowledgeDocResponse>({
      method: 'PATCH',
      path: ROUTES.knowledgeDoc(workspaceId, kid),
      body,
    }),
  verifyKnowledgeDoc: (workspaceId: string, kid: string, verified: boolean) =>
    request<KnowledgeVerifyResponse>({
      method: 'POST',
      path: ROUTES.knowledgeVerify(workspaceId, kid),
      body: { verified },
    }),
  deleteKnowledgeDoc: (workspaceId: string, kid: string) =>
    request<DeleteKnowledgeDocResponse>({
      method: 'DELETE',
      path: ROUTES.knowledgeDoc(workspaceId, kid),
    }),
  setPlanStatus: (workspaceId: string, kid: string, status: KnowledgePlanStatus) =>
    request<{ document: KnowledgeDocDto }>({
      method: 'POST',
      path: ROUTES.knowledgePlanStatus(workspaceId, kid),
      body: { status },
    }),
  sessionPanel: (sessionId: string) =>
    request<SessionPanelResponse>({ method: 'GET', path: ROUTES.sessionPanel(sessionId) }),
  panels: (workspaceId: string) =>
    request<PanelsResponse>({ method: 'GET', path: ROUTES.panels(workspaceId) }),
  advisors: (workspaceId: string) =>
    request<AdvisorTemplatesResponse>({ method: 'GET', path: ROUTES.advisors(workspaceId) }),
  saveAdvisor: (workspaceId: string, body: SaveAdvisorTemplateRequest) =>
    request<AdvisorTemplateResponse>({ method: 'POST', path: ROUTES.advisors(workspaceId), body }),
  updateAdvisor: (
    workspaceId: string,
    advisorId: string,
    body: UpdateAdvisorTemplateRequest,
  ) =>
    request<AdvisorTemplateResponse>({
      method: 'PATCH',
      path: ROUTES.advisor(workspaceId, advisorId),
      body,
    }),
  deleteAdvisor: (workspaceId: string, advisorId: string) =>
    request<{ ok: true; id: string }>({
      method: 'DELETE',
      path: ROUTES.advisor(workspaceId, advisorId),
    }),
  saveAdvisorFromAgent: (workspaceId: string, agentId: string) =>
    request<AdvisorTemplateResponse>({
      method: 'POST',
      path: ROUTES.advisorFromAgent(workspaceId),
      body: { agentId },
    }),
  draftPanel: (workspaceId: string, body: DraftPanelRequest) =>
    request<DraftPanelResponse>({ method: 'POST', path: ROUTES.panelDraft(workspaceId), body }),
  createPanel: (workspaceId: string, body: CreatePanelRequest) =>
    request<CreatePanelResponse>({ method: 'POST', path: ROUTES.panels(workspaceId), body }),
  panel: (id: string) =>
    request<PanelDetailResponse>({ method: 'GET', path: ROUTES.panel(id) }),
  cancelPanel: (id: string) =>
    request<{ ok: true }>({ method: 'POST', path: ROUTES.panelCancel(id) }),
  panelNotes: (id: string, text: string, agentId?: string | null) =>
    request<PanelOpResponse>({
      method: 'POST',
      path: ROUTES.panelNotes(id),
      body: { text, ...(agentId ? { agentId } : {}) },
    }),
  panelOps: (id: string) =>
    request<PanelOpsResponse>({ method: 'GET', path: ROUTES.panelOps(id) }),
  updatePanelOp: (id: string, opId: string, body: { text?: string; agentId?: string | null }) =>
    request<PanelOpResponse>({ method: 'PATCH', path: ROUTES.panelOp(id, opId), body }),
  deletePanelOp: (id: string, opId: string) =>
    request<{ ok: true; id: string }>({ method: 'DELETE', path: ROUTES.panelOp(id, opId) }),
  convergePanel: (id: string) =>
    request<PanelOpResponse>({ method: 'POST', path: ROUTES.panelConverge(id) }),
  extendPanel: (id: string) =>
    request<PanelOpResponse>({ method: 'POST', path: ROUTES.panelExtend(id) }),
  continuePanel: (id: string, body: ContinuePanelRequest) =>
    request<ContinuePanelResponse>({ method: 'POST', path: ROUTES.panelContinue(id), body }),
  rerunAdvisor: (id: string, agentId: string) =>
    request<PanelOpResponse>({ method: 'POST', path: ROUTES.panelAdvisorRerun(id, agentId) }),
  plans: (workspaceId: string) =>
    request<PlansResponse>({ method: 'GET', path: ROUTES.plans(workspaceId) }),
  implementPlan: (
    workspaceId: string,
    planId: string,
    confirm?: boolean,
    runtime?: string | null,
  ) =>
    request<ImplementPlanResponse>({
      method: 'POST',
      path: ROUTES.planImplement(workspaceId, planId),
      body: { confirm, ...(runtime ? { runtime } : {}) },
    }),
  planVersions: (workspaceId: string, planId: string) =>
    request<PlanVersionsResponse>({
      method: 'GET',
      path: ROUTES.planVersions(workspaceId, planId),
    }),
  planVersion: (workspaceId: string, planId: string, versionId: string) =>
    request<PlanVersionDetailResponse>({
      method: 'GET',
      path: ROUTES.planVersion(workspaceId, planId, versionId),
    }),
  planDiff: (workspaceId: string, planId: string, from: string, to?: string | null) =>
    request<PlanDiffDto>({
      method: 'GET',
      path: ROUTES.planDiff(workspaceId, planId),
      query: { from, ...(to ? { to } : {}) },
    }),
  revertPlan: (workspaceId: string, planId: string, versionId: string) =>
    request<PlanResponse>({
      method: 'POST',
      path: ROUTES.planRevert(workspaceId, planId),
      body: { versionId },
    }),
  updatePlanTask: (workspaceId: string, planId: string, index: number, done: boolean) =>
    request<PlanResponse>({
      method: 'POST',
      path: ROUTES.planTasks(workspaceId, planId),
      body: { index, done },
    }),
  memoryBrief: (scope: string, agentId?: string | null) =>
    request<MemoryBriefDto>({
      method: 'GET',
      path: ROUTES.memoryBrief,
      query: agentId ? { scope, agentId } : { scope },
    }),
  memoryItems: (scope: string) =>
    request<MemoryItemsResponse>({ method: 'GET', path: ROUTES.memoryItems, query: { scope } }),
  memoryItem: (scope: string, id: string) =>
    request<MemoryItemResponse>({
      method: 'GET',
      path: ROUTES.memoryItem(id),
      query: { scope },
    }),
  createMemoryItem: (scope: string, body: CreateMemoryItemRequest) =>
    request<MemoryItemResponse>({
      method: 'POST',
      path: ROUTES.memoryItems,
      query: { scope },
      body,
    }),
  updateMemoryItem: (scope: string, id: string, body: UpdateMemoryItemRequest) =>
    request<MemoryItemResponse>({
      method: 'PATCH',
      path: ROUTES.memoryItem(id),
      query: { scope },
      body,
    }),
  forgetMemoryItem: (scope: string, id: string) =>
    request<{ ok: true; id: string }>({
      method: 'DELETE',
      path: ROUTES.memoryItem(id),
      query: { scope },
    }),
  promoteMemoryItem: (scope: string, id: string, shareClass: MemoryShareClassDto) =>
    request<{ ok: true } & MemoryItemResponse>({
      method: 'POST',
      path: ROUTES.memoryItemPromote(id),
      query: { scope },
      body: { shareClass },
    }),
  memoryEpisodes: (scope: string) =>
    request<MemoryEpisodesResponse>({ method: 'GET', path: ROUTES.memoryEpisodes, query: { scope } }),
  memoryStatus: (scope: string) =>
    request<MemoryStatusDto>({ method: 'GET', path: ROUTES.memoryStatus, query: { scope } }),
  rememberMessage: (body: MemoryRememberRequest) =>
    request<{ ok: true; sourceId: string }>({ method: 'POST', path: ROUTES.memoryRemember, body }),
  setSessionMemoryMode: (body: MemorySessionModeRequest) =>
    request<{ sessionId: string; mode: string }>({
      method: 'PATCH',
      path: ROUTES.memorySession,
      body,
    }),
  memorySearch: (scope: string, q: string, files?: string) =>
    request<MemorySearchResponse>({
      method: 'GET',
      path: ROUTES.memorySearch,
      query: files ? { scope, q, files } : { scope, q },
    }),
  workspaceMemory: (id: string) =>
    request<WorkspaceMemoryDto>({ method: 'GET', path: ROUTES.workspaceMemory(id) }),
  updateWorkspaceMemory: (
    id: string,
    patch: {
      enabled?: boolean;
      injectionEnabled?: boolean;
      profileMode?: 'off' | 'portable' | 'full';
      lifeReadable?: boolean;
      providerOverride?: string | null;
    },
  ) =>
    request<WorkspaceMemoryDto>({
      method: 'PATCH',
      path: ROUTES.workspaceMemory(id),
      body: patch,
    }),
};
