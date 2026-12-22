export {
  SPACE_MANAGER_DEFAULT_INSTRUCTIONS,
  SPACE_MANAGER_DEFAULT_NAME,
  SPACE_MANAGER_DEFAULT_SUMMARY,
  SPACE_MANAGER_ROLE,
  ensureAllWorkspacesSpaceManager,
  ensureWorkspaceSpaceManager,
} from './ensure.js';
export { SpaceAdminError } from './shared.js';
export {
  cancelWorkspaceSession,
  deleteWorkspaceSession,
  listWorkspaceSessions,
  readWorkspaceSession,
  searchWorkspaceSessions,
} from './sessions.js';
export {
  createWorkspaceBot,
  deleteWorkspaceBot,
  getWorkspaceBotDetail,
  updateWorkspaceBot,
} from './bots.js';
export {
  MAX_CONCURRENT_CHILDREN,
  createDelegatedSession,
  getWorkspaceSessionStatus,
  sendToWorkspaceSession,
} from './delegation.js';
export {
  applyWorkspaceSpaceTemplate,
  buildSpaceAdminSnapshot,
  deleteWorkspaceKnowledgeDoc,
  deleteWorkspaceSkill,
  getWorkspaceOverview,
  listWorkspaceQuickPrompts,
  manageWorkspaceQuickPrompts,
  updateWorkspaceSettings,
  writeWorkspaceInstructionsDoc,
  writeWorkspaceKnowledgeDoc,
} from './config.js';
