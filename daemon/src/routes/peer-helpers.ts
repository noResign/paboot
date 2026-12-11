import os from 'node:os';
import type { Request, Response } from 'express';
import { getAgent, type Agent } from '../agents/index.js';
import type { AppContext } from '../app/context.js';
import { resolveServerId } from '../db/server-id.js';
import {
  findGuestCredential,
  getExposure,
  loopbackInviteHost,
  pickAdvertisedHost,
} from '../peer/index.js';
import type { ExposedAgentContract } from '../peer/index.js';
import type { PeerContractDto, PeerExposedAgentDto } from '../types/api.js';

export function guestTokenResolver(ctx: AppContext) {
  return (token: string) => findGuestCredential(ctx.db, token);
}

export function requireAgent(ctx: AppContext, id: string, res: Response): Agent | null {
  const agent = getAgent(ctx.db, id);
  if (!agent) {
    res.status(404).json({ error: 'agent not found', code: 'not_found' });
    return null;
  }
  return agent;
}

export function exposureDto(exposure: ReturnType<typeof getExposure>): PeerExposedAgentDto {
  if (!exposure) throw new Error('exposure dto requires a value');
  return {
    agentId: exposure.agentId,
    enabled: exposure.enabled,
    contract: contractDto(exposure.contract),
    hasTokens: exposure.hasTokens,
  };
}

export function contractDto(contract: ExposedAgentContract): PeerContractDto {
  return {
    agentId: contract.agentId,
    publicName: contract.publicName,
    summary: contract.summary,
    access: contract.access,
    dirs: contract.dirs,
    approvalPolicy: contract.approvalPolicy,
    maxConcurrentRuns: contract.maxConcurrentRuns,
    quota: contract.quota,
    capture: contract.capture,
    protocolVersion: contract.protocolVersion,
    version: contract.version,
  };
}

export function inviteUrl(
  req: Request,
  ctx: AppContext,
  token: string,
  expiresAt: number,
): string {
  const header = req.get('host') ?? '';
  let headerHost = '';
  let port = String(ctx.config.port);
  if (header) {
    try {
      const parsed = new URL(`http://${header}`);
      headerHost = parsed.hostname;
      port = parsed.port || port;
    } catch {
      // Keep the config fallback; a malformed Host header is not worth a 500.
    }
  }
  // The desktop reaches us at 127.0.0.1, which is useless in an invite for
  // another machine. Prefer a real interface address in that case.
  const host =
    pickAdvertisedHost({
      hostHeader: headerHost,
      configuredHost: ctx.config.host,
      interfaces: os.networkInterfaces(),
    }) ?? loopbackInviteHost();
  const params = new URLSearchParams({
    host,
    port,
    fp: resolveServerId(ctx.db),
    t: token,
    exp: String(expiresAt),
  });
  return `paboot://join?${params.toString()}`;
}
