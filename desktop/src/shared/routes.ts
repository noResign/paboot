/**
 * Every daemon path the client touches, in one place. The renderer's typed API
 * facade (renderer/src/ipc/client.ts) builds on these, so a path typo is a
 * compile error here rather than a runtime 404 there.
 */
export const ROUTES = {
  health: '/api/health',
  agents: '/api/agents',
  providers: '/api/providers',
  provider: (id: string) => `/api/providers/${encodeURIComponent(id)}`,
  providerTest: (id: string) => `/api/providers/${encodeURIComponent(id)}/test`,
  providerModelsRefresh: (id: string) => `/api/providers/${encodeURIComponent(id)}/models/refresh`,
  agent: '/api/agent',
  agentModels: (id: string) => `/api/agents/${encodeURIComponent(id)}/models`,
  // Agent profiles（会话里的「助手」）——与上面 `agents`（runtime 插件清单）区分：
  // 那个列的是能驱动的后端，这个管的是房间里干活的那个助手。
  workspaceAgents: (id: string) => `/api/workspaces/${encodeURIComponent(id)}/agents`,
  workspaceAgentDefinitionDraft: (id: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/agent-definition-draft`,
  workspaceAgentDraft: (id: string) => `/api/workspaces/${encodeURIComponent(id)}/agent-draft`,
  agentProfiles: (id: string) => `/api/agent-profiles/${encodeURIComponent(id)}`,
  // Cross-machine sharing (P3).
  agentExposed: (id: string) => `/api/agent-profiles/${encodeURIComponent(id)}/exposed`,
  agentExposedInvites: (id: string) => `/api/agent-profiles/${encodeURIComponent(id)}/exposed/invites`,
  agentExposedTokens: (id: string) => `/api/agent-profiles/${encodeURIComponent(id)}/exposed/tokens`,
  peers: '/api/peer/peers',
  peer: (id: string) => `/api/peer/peers/${encodeURIComponent(id)}`,
  peerProbe: (id: string) => `/api/peer/peers/${encodeURIComponent(id)}/probe`,
  peerRunPermission: (runId: string) =>
    `/api/peer/runs/${encodeURIComponent(runId)}/permission`,
  peerSessions: (workspaceId?: string) =>
    `/api/peer/sessions${workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : ''}`,
  sessionAgents: (id: string) => `/api/sessions/${encodeURIComponent(id)}/agents`,
  sessionAgent: (id: string, agentId: string) =>
    `/api/sessions/${encodeURIComponent(id)}/agents/${encodeURIComponent(agentId)}`,
  sessionAgentReset: (id: string, agentId: string) =>
    `/api/sessions/${encodeURIComponent(id)}/agents/${encodeURIComponent(agentId)}/reset-context`,
  workspaces: '/api/workspaces',
  workspace: (id: string) => `/api/workspaces/${encodeURIComponent(id)}`,
  workspaceDirs: (id: string) => `/api/workspaces/${encodeURIComponent(id)}/dirs`,
  workspaceShortcuts: (id: string) => `/api/workspaces/${encodeURIComponent(id)}/shortcuts`,
  knowledge: (id: string) => `/api/workspaces/${encodeURIComponent(id)}/knowledge`,
  knowledgeDoc: (id: string, kid: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/knowledge/${encodeURIComponent(kid)}`,
  knowledgeVerify: (id: string, kid: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/knowledge/${encodeURIComponent(kid)}/verify`,
  knowledgePlanStatus: (id: string, kid: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/knowledge/${encodeURIComponent(kid)}/plan-status`,
  knowledgeExport: (id: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/knowledge/export`,
  sessionPanel: (id: string) => `/api/sessions/${encodeURIComponent(id)}/panel`,
  sessionLeader: (id: string) => `/api/sessions/${encodeURIComponent(id)}/leader`,
  panels: (workspaceId: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/panels`,
  advisors: (workspaceId: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/advisors`,
  advisor: (workspaceId: string, advisorId: string) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/advisors/${encodeURIComponent(advisorId)}`,
  advisorFromAgent: (workspaceId: string) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/advisors/from-agent`,
  panelDraft: (workspaceId: string) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/panels/draft`,
  panel: (id: string) => `/api/panels/${encodeURIComponent(id)}`,
  panelCancel: (id: string) => `/api/panels/${encodeURIComponent(id)}/cancel`,
  panelNotes: (id: string) => `/api/panels/${encodeURIComponent(id)}/notes`,
  panelOps: (id: string) => `/api/panels/${encodeURIComponent(id)}/ops`,
  panelOp: (id: string, opId: string) =>
    `/api/panels/${encodeURIComponent(id)}/ops/${encodeURIComponent(opId)}`,
  panelConverge: (id: string) => `/api/panels/${encodeURIComponent(id)}/converge`,
  panelExtend: (id: string) => `/api/panels/${encodeURIComponent(id)}/extend`,
  panelAdvisorRerun: (id: string, agentId: string) =>
    `/api/panels/${encodeURIComponent(id)}/advisors/${encodeURIComponent(agentId)}/rerun`,
  plans: (workspaceId: string) => `/api/workspaces/${encodeURIComponent(workspaceId)}/plans`,
  planImplement: (workspaceId: string, kid: string) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/plans/${encodeURIComponent(kid)}/implement`,
  planVersions: (workspaceId: string, kid: string) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/plans/${encodeURIComponent(kid)}/versions`,
  planVersion: (workspaceId: string, kid: string, vid: string) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/plans/${encodeURIComponent(kid)}/versions/${encodeURIComponent(vid)}`,
  planDiff: (workspaceId: string, kid: string) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/plans/${encodeURIComponent(kid)}/diff`,
  planRevert: (workspaceId: string, kid: string) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/plans/${encodeURIComponent(kid)}/revert`,
  planTasks: (workspaceId: string, kid: string) =>
    `/api/workspaces/${encodeURIComponent(workspaceId)}/plans/${encodeURIComponent(kid)}/tasks`,
  memoryBrief: '/api/memory/brief',
  memoryClaims: '/api/memory/claims',
  memoryClaim: (id: string) => `/api/memory/claims/${encodeURIComponent(id)}`,
  memoryStatus: '/api/memory/status',
  memoryFeedback: '/api/memory/feedback',
  memoryRemember: '/api/memory/remember',
  memorySession: '/api/memory/session',
  memorySearch: '/api/memory/search',
  memoryTimeline: '/api/memory/timeline',
  memoryDuplicates: '/api/memory/duplicates',
  memoryDuplicate: (id: string) =>
    `/api/memory/duplicates/${encodeURIComponent(id)}`,
  memoryDisputes: '/api/memory/disputes',
  memoryDisputeResolve: (newId: string) =>
    `/api/memory/disputes/${encodeURIComponent(newId)}/resolve`,
  memoryEntities: '/api/memory/entities',
  memoryEntity: (id: string) => `/api/memory/entities/${encodeURIComponent(id)}`,
  memoryEntityUnmerge: (id: string) =>
    `/api/memory/entities/${encodeURIComponent(id)}/unmerge`,
  memoryEntityLinks: '/api/memory/entity-links',
  memoryLoops: '/api/memory/loops',
  memoryLoop: (id: string) => `/api/memory/loops/${encodeURIComponent(id)}`,
  memorySource: (id: string) => `/api/memory/sources/${encodeURIComponent(id)}`,
  memoryClaimPromote: (id: string) =>
    `/api/memory/claims/${encodeURIComponent(id)}/promote`,
  workspaceMemory: (id: string) => `/api/workspaces/${encodeURIComponent(id)}/memory`,
  workspaceEnds: (id: string) => `/api/workspaces/${encodeURIComponent(id)}/ends`,
  workspaceEndSuggestions: (id: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/end-suggestions`,
  workspaceEnd: (id: string, endId: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/ends/${encodeURIComponent(endId)}`,
  workspaceEndRoots: (id: string, endId: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/ends/${encodeURIComponent(endId)}/roots`,
  workspaceEndActivate: (id: string, endId: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/ends/${encodeURIComponent(endId)}/activate`,
  sessionEnds: (id: string) => `/api/sessions/${encodeURIComponent(id)}/ends`,
  workspaceEndImpact: (id: string, endId: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/ends/${encodeURIComponent(endId)}/impact`,
  workspaceEndArchive: (id: string, endId: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/ends/${encodeURIComponent(endId)}/archive`,
  workspaceEndRestore: (id: string, endId: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/ends/${encodeURIComponent(endId)}/restore`,
  directories: '/api/fs/directories',
  config: '/api/config',
  files: '/api/files',
  fileContent: '/api/files/content',
  fileRaw: '/api/files/raw',
  changes: '/api/changes',
  changesDiff: '/api/changes/diff',
  sessions: '/api/sessions',
  session: (id: string) => `/api/sessions/${encodeURIComponent(id)}`,
  sessionEvents: (id: string) => `/api/sessions/${encodeURIComponent(id)}/events`,
  /** 房间流：一个会话里所有 agent 的帧，一个游标。 */
  sessionStream: (id: string) => `/api/sessions/${encodeURIComponent(id)}/stream`,
  /** 发一次输入：202 + 任务列表，答案是走房间流的。 */
  sessionTurns: (id: string) => `/api/sessions/${encodeURIComponent(id)}/turns`,
  /** 停止该会话当前所有 room 任务。 */
  sessionCancel: (id: string) => `/api/sessions/${encodeURIComponent(id)}/cancel`,
  /** 只停一个排队/运行中的任务，兄弟任务不受影响。 */
  taskCancel: (id: string) => `/api/tasks/${encodeURIComponent(id)}/cancel`,
  sessionModel: (id: string) => `/api/sessions/${encodeURIComponent(id)}/model`,
  runs: '/api/runs',
  run: (id: string) => `/api/runs/${encodeURIComponent(id)}`,
  runStream: (id: string) => `/api/runs/${encodeURIComponent(id)}/stream`,
  runCancel: (id: string) => `/api/runs/${encodeURIComponent(id)}/cancel`,
  runEvents: (id: string) => `/api/runs/${encodeURIComponent(id)}/events`,
  chat: '/api/chat',
  permissions: '/api/permissions',
  permissionDecision: (id: string) => `/api/permissions/${encodeURIComponent(id)}/decision`,
  sessionPermissions: (id: string) => `/api/sessions/${encodeURIComponent(id)}/permissions`,
  sessionPermissionGrants: (id: string) => `/api/sessions/${encodeURIComponent(id)}/permissions/grants`,
  sessionPermissionGrant: (id: string, toolName: string) =>
    `/api/sessions/${encodeURIComponent(id)}/permissions/grants/${encodeURIComponent(toolName)}`,
  // User-managed MCP servers (stdio or remote) and skills (user + workspace).
  mcpServers: '/api/mcp-servers',
  mcpServer: (id: string) => `/api/mcp-servers/${encodeURIComponent(id)}`,
  mcpServerTest: (id: string) => `/api/mcp-servers/${encodeURIComponent(id)}/test`,
  skills: '/api/skills',
  skill: (id: string) => `/api/skills/${encodeURIComponent(id)}`,
  skillRuntimes: (id: string) => `/api/skills/${encodeURIComponent(id)}/runtimes`,
  workspaceSkills: (id: string) => `/api/workspaces/${encodeURIComponent(id)}/skills`,
  workspaceSkill: (id: string, skillId: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/skills/${encodeURIComponent(skillId)}`,
  workspaceSkillRuntimes: (id: string, skillId: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/skills/${encodeURIComponent(skillId)}/runtimes`,
  /** Skills already present in the runtimes' .claude/.codex/.dsh dirs. */
  runtimeSkills: '/api/runtime-skills',
  runtimeSkill: (runtime: string, id: string) =>
    `/api/runtime-skills/${encodeURIComponent(runtime)}/${encodeURIComponent(id)}`,
  workspaceRuntimeSkills: (id: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/runtime-skills`,
  workspaceRuntimeSkill: (id: string, runtime: string, skillId: string) =>
    `/api/workspaces/${encodeURIComponent(id)}/runtime-skills/${encodeURIComponent(runtime)}/${encodeURIComponent(skillId)}`,
  scheduledTasks: '/api/scheduled-tasks',
  scheduledTask: (id: string) => `/api/scheduled-tasks/${encodeURIComponent(id)}`,
  scheduledTaskRunNow: (id: string) => `/api/scheduled-tasks/${encodeURIComponent(id)}/run-now`,
  taskConfigSession: '/api/scheduled-tasks/config-session',
  todos: '/api/todos',
  todo: (id: string) => `/api/todos/${encodeURIComponent(id)}`,
  todoTags: '/api/todos/tags',
  todoSubtasks: (id: string) => `/api/todos/${encodeURIComponent(id)}/subtasks`,
  todoSubtask: (id: string, subtaskId: string) =>
    `/api/todos/${encodeURIComponent(id)}/subtasks/${encodeURIComponent(subtaskId)}`,
} as const;
