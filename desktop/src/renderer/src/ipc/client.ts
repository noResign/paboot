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
  AgentProfileRequest,
  AgentProfilesResponse,
  AgentsResponse,
  ChangesResponse,
  ConfigResponse,
  CreateTurnResponse,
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
  SaveAdvisorTemplateRequest,
  UpdateAdvisorTemplateRequest,
  CreatePanelRequest,
  CreatePanelResponse,
  DraftPanelRequest,
  DraftPanelResponse,
  ImplementPlanResponse,
  PanelDetailResponse,
  PanelOpResponse,
  PanelOpsResponse,
  PanelsResponse,
  PlanDiffDto,
  PlanResponse,
  PlanVersionDetailResponse,
  PlanVersionsResponse,
  PlansResponse,
  SessionPanelResponse,
  EndImpactResponse,
  EndResponse,
  EndSuggestionsResponse,
  SessionEndsResponse,
  EndsResponse,
  MemoryBriefDto,
  MemoryClaimDto,
  MemoryClaimResponse,
  MemoryClaimsResponse,
  MemoryCorrectClaimRequest,
  MemoryRememberRequest,
  MemoryDisputesResponse,
  MemoryDisputeResolveResponse,
  MemoryDuplicatesResponse,
  MemoryEntitiesResponse,
  MemoryEntityLinkResponse,
  MemoryEntityLinksResponse,
  MemoryLoopsResponse,
  MemoryEntityResponse,
  MemorySearchResponse,
  MemorySessionModeRequest,
  MemoryStatusDto,
  MemoryTimelineResponse,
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
  WorkspaceDirsResponse,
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

async function request<T>(
  req: Omit<DaemonRequest, 'connectionId'>,
  connectionId: string | undefined = activeConnectionId ?? undefined,
): Promise<DaemonResponse<T>> {
  if (!connectionId) {
    return { status: 0, ok: false, data: { error: 'not_connected', message: '尚未连接 daemon' } } as DaemonResponse<T>;
  }
  return (await window.paboot.request({ ...req, connectionId })) as DaemonResponse<T>;
}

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
  agentModels: (id: string) =>
    request<AgentModelsResponse>({ method: 'GET', path: ROUTES.agentModels(id) }),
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
  workspaces: () => request<WorkspacesResponse>({ method: 'GET', path: ROUTES.workspaces }),
  config: () => request<ConfigResponse>({ method: 'GET', path: ROUTES.config }),
  updateConfig: (patch: {
    defaultPermissionMode?: ProductPermissionMode;
    defaultWorkspaceId?: string;
    memoryModel?: string | null;
    replyStyle?: { mode?: ReplyStyleMode; custom?: string | null };
  }) =>
    request<{ ok: boolean; config: ConfigResponse }>({ method: 'PATCH', path: ROUTES.config, body: patch }),
  createWorkspace: (path: string, name?: string) =>
    request<WorkspaceResponse>({
      method: 'POST',
      path: ROUTES.workspaces,
      body: name?.trim() ? { path, name } : { path },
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
  session: (id: string) =>
    request<SessionDetailResponse>({ method: 'GET', path: ROUTES.session(id) }),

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
  decidePeerPermission: (runId: string, permissionId: string, decision: 'allow' | 'deny') =>
    request<{ ok: boolean }>({
      method: 'POST',
      path: ROUTES.peerRunPermission(runId),
      body: { permissionId, decision },
    }),
  /** 发一次输入：202 + 任务列表，答案是走房间流的。 */
  sendTurn: (
    sessionId: string,
    prompt: string,
    mentions: string[],
    commandId: string,
    attachmentIds: string[] = [],
    planId: string | null = null,
    connectionId?: string,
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
  sessionPermissions: (sessionId: string) =>
    request<{ mode: ProductPermissionMode; grants: PermissionGrantDto[] }>({
      method: 'GET',
      path: ROUTES.sessionPermissions(sessionId),
    }),
  setSessionPermissionMode: (sessionId: string, mode: ProductPermissionMode) =>
    request<{ ok: boolean }>({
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
    filter?: { endId?: string; kind?: string; status?: string; verified?: boolean; q?: string },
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
  memoryBrief: (scope: string) =>
    request<MemoryBriefDto>({ method: 'GET', path: ROUTES.memoryBrief, query: { scope } }),
  memoryClaims: (scope: string) =>
    request<MemoryClaimsResponse>({ method: 'GET', path: ROUTES.memoryClaims, query: { scope } }),
  memoryClaim: (scope: string, id: string) =>
    request<MemoryClaimResponse>({
      method: 'GET',
      path: ROUTES.memoryClaim(id),
      query: { scope },
    }),
  correctMemoryClaim: (scope: string, id: string, body: MemoryCorrectClaimRequest) =>
    request<MemoryClaimResponse>({
      method: 'PATCH',
      path: ROUTES.memoryClaim(id),
      query: { scope },
      body,
    }),
  forgetMemoryClaim: (scope: string, id: string) =>
    request<{ ok: true; id: string }>({
      method: 'DELETE',
      path: ROUTES.memoryClaim(id),
      query: { scope },
    }),
  memoryStatus: (scope: string) =>
    request<MemoryStatusDto>({ method: 'GET', path: ROUTES.memoryStatus, query: { scope } }),
  memoryFeedback: (scope: string, body: { targetId: string; action: string; note?: string }) =>
    request<{ ok: true }>({
      method: 'POST',
      path: ROUTES.memoryFeedback,
      query: { scope },
      body: { targetType: 'claim', ...body },
    }),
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
  memoryTimeline: (scope: string) =>
    request<MemoryTimelineResponse>({ method: 'GET', path: ROUTES.memoryTimeline, query: { scope } }),
  memoryDuplicates: (scope: string, status = 'pending') =>
    request<MemoryDuplicatesResponse>({
      method: 'GET',
      path: ROUTES.memoryDuplicates,
      query: { scope, status },
    }),
  resolveMemoryDuplicate: (
    scope: string,
    id: string,
    action: 'merge' | 'distinct' | 'dismiss',
  ) =>
    request<{ ok: boolean; claim?: MemoryClaimDto }>({
      method: 'POST',
      path: ROUTES.memoryDuplicate(id),
      query: { scope },
      body: { action },
    }),
  memoryDisputes: (scope: string) =>
    request<MemoryDisputesResponse>({
      method: 'GET',
      path: ROUTES.memoryDisputes,
      query: { scope },
    }),
  resolveMemoryDispute: (
    scope: string,
    newId: string,
    oldId: string,
    keep: 'new' | 'old',
  ) =>
    request<MemoryDisputeResolveResponse>({
      method: 'POST',
      path: ROUTES.memoryDisputeResolve(newId),
      query: { scope },
      body: { oldId, keep },
    }),
  memoryEntities: (scope: string, status: 'active' | 'merged' = 'active') =>
    request<MemoryEntitiesResponse>({
      method: 'GET',
      path: ROUTES.memoryEntities,
      query: { scope, status },
    }),
  mergeMemoryEntity: (scope: string, id: string, mergeInto: string) =>
    request<MemoryEntityResponse>({
      method: 'PATCH',
      path: ROUTES.memoryEntity(id),
      query: { scope },
      body: { mergeInto },
    }),
  unmergeMemoryEntity: (scope: string, id: string) =>
    request<MemoryEntityResponse>({
      method: 'POST',
      path: ROUTES.memoryEntityUnmerge(id),
      query: { scope },
    }),
  memoryEntityLinks: (scope: string) =>
    request<MemoryEntityLinksResponse>({
      method: 'GET',
      path: ROUTES.memoryEntityLinks,
      query: { scope },
    }),
  memoryLoops: (scope: string, status: 'open' | 'candidate_done' | 'all' = 'all') =>
    request<MemoryLoopsResponse>({
      method: 'GET',
      path: ROUTES.memoryLoops,
      query: { scope, status },
    }),
  resolveMemoryLoop: (scope: string, id: string, action: 'confirm' | 'reopen') =>
    request<{ ok: true; id: string; action: string }>({
      method: 'PATCH',
      path: ROUTES.memoryLoop(id),
      query: { scope },
      body: { action },
    }),
  linkMemoryEntities: (scope: string, a: string, b: string) =>
    request<MemoryEntityLinkResponse>({
      method: 'POST',
      path: ROUTES.memoryEntityLinks,
      query: { scope },
      body: { a, b },
    }),
  unlinkMemoryEntities: (scope: string, a: string, b: string) =>
    request<{ ok: boolean }>({
      method: 'DELETE',
      path: ROUTES.memoryEntityLinks,
      query: { scope, a, b },
    }),
  promoteMemoryClaim: (scope: string, id: string, shareClass: 'portable' | 'personal' | 'life_only') =>
    request<MemoryClaimResponse>({
      method: 'POST',
      path: ROUTES.memoryClaimPromote(id),
      query: { scope },
      body: { shareClass },
    }),
  workspaceMemory: (id: string) =>
    request<WorkspaceMemoryDto>({ method: 'GET', path: ROUTES.workspaceMemory(id) }),
  workspaceEnds: (id: string) =>
    request<EndsResponse>({ method: 'GET', path: ROUTES.workspaceEnds(id) }),
  endSuggestions: (id: string) =>
    request<EndSuggestionsResponse>({ method: 'GET', path: ROUTES.workspaceEndSuggestions(id) }),
  /**
   * `kind` is an internal tag and no longer sent by the UI; `summary` / `notes`
   * are the same fields the detail pane edits, so an end can be described at
   * creation instead of only afterwards.
   */
  createWorkspaceEnd: (
    id: string,
    name: string,
    extra?: { kind?: string; summary?: string; notes?: string },
  ) =>
    request<EndResponse>({
      method: 'POST',
      path: ROUTES.workspaceEnds(id),
      body: {
        name,
        ...(extra?.kind ? { kind: extra.kind } : {}),
        ...(extra?.summary ? { summary: extra.summary } : {}),
        ...(extra?.notes ? { notes: extra.notes } : {}),
      },
    }),
  bindEndRoot: (id: string, endId: string, root: string) =>
    request<EndResponse>({
      method: 'POST',
      path: ROUTES.workspaceEndRoots(id, endId),
      body: { path: root },
    }),
  unbindEndRoot: (id: string, endId: string, root: string) =>
    request<EndResponse>({
      method: 'DELETE',
      path: ROUTES.workspaceEndRoots(id, endId),
      body: { path: root },
    }),
  deleteWorkspaceEnd: (id: string, endId: string) =>
    request<{ ok: boolean }>({ method: 'DELETE', path: ROUTES.workspaceEnd(id, endId) }),
  activateEnd: (id: string, endId: string) =>
    request<EndResponse>({ method: 'POST', path: ROUTES.workspaceEndActivate(id, endId) }),
  updateEnd: (
    id: string,
    endId: string,
    body: { name?: string; summary?: string; notes?: string },
  ) => request<EndResponse>({ method: 'PATCH', path: ROUTES.workspaceEnd(id, endId), body }),
  sessionEnds: (sessionId: string) =>
    request<SessionEndsResponse>({ method: 'GET', path: ROUTES.sessionEnds(sessionId) }),
  setSessionEnds: (sessionId: string, endIds: string[] | null) =>
    request<SessionEndsResponse>({
      method: 'PUT',
      path: ROUTES.sessionEnds(sessionId),
      body: { endIds },
    }),
  endImpact: (id: string, endId: string) =>
    request<EndImpactResponse>({ method: 'GET', path: ROUTES.workspaceEndImpact(id, endId) }),
  archiveEnd: (id: string, endId: string) =>
    request<EndResponse>({ method: 'POST', path: ROUTES.workspaceEndArchive(id, endId) }),
  restoreEnd: (id: string, endId: string) =>
    request<EndResponse>({ method: 'POST', path: ROUTES.workspaceEndRestore(id, endId) }),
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
