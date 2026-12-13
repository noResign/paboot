/**
 * `peer/` — cross-machine agent sharing.
 *
 * Everything outside this folder imports *this file only*. The internal split
 * (contract / store / token / service) is free to change. The module owns the
 * A-side authorization model; it must not import `routes/`, and `agents/` must
 * never import it (agents describe who runs, peer decides who may reach them).
 */
export {
  type NormalizedPeerToolCall,
  type PeerAuthorizationResult,
  type PeerCapabilities,
  type PeerToolDecision,
  PEER_READ_TOOLS,
  decideTool,
  deniedPathReason,
  isSensitivePath,
  normalizeToolCall,
  resolveCapabilities,
} from './access.js';
export {
  buildContract,
  DEFAULT_QUOTA,
  isShareableBackend,
  parseStoredContract,
  PeerValidationError,
  shareableAccess,
} from './contract.js';

export {
  createInvite,
  exposeAgent,
  findGuestCredential,
  findGuestToken,
  getExposure,
  listExposures,
  redeemInvite,
  removeExposure,
  revokeAgentAccess,
  setExposureEnabled,
} from './service.js';

export { generatePeerToken, hashPeerToken, peerTokenId } from './token.js';

export {
  evaluatePeerTool,
  type PeerToolPolicyInput,
  type PeerToolPolicyResult,
} from './tool-policy.js';

export {
  cancelPeerRun,
  openPeerRun,
  parseInvite,
  probePeer,
  readPeerFrames,
  redeemPeer,
} from './client.js';
export { joinPeer, listPeerConnections, probeConnection, removePeerConnection } from './join.js';
export { probeOutboundPeers, startPeerMonitor } from './monitor.js';
export {
  startPeerTaskRun,
  type PeerTaskRunHandle,
  type PeerTaskRunInput,
} from './backend.js';
export { reconcilePeerRuns } from './reconcile.js';
export { loopbackInviteHost, pickAdvertisedHost } from './address.js';

export {
  assertPeerInputBudget,
  PEER_BOUNDARY_PROMPT,
  resetPeerQuotaForTests,
  startPeerRun,
  type PeerRunHandle,
  type PeerRunRequest,
} from './runs.js';

export type {
  ContractAgent,
  ContractDefaults,
  CreatedInvite,
  ExposedAgentContract,
  ExposedAgentDto,
  GuestCredential,
  GuestTokenInfo,
  PeerMetaEvent,
  PeerAccess,
} from './types.js';

export { PEER_PROTOCOL_VERSION } from './types.js';
