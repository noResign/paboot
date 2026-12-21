import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { registerAgentRoutes } from '../src/routes/agent';
import type { RuntimeQuotaDto } from '../src/types/api';

const servers: Server[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function api(registry: Record<string, unknown>): Promise<string> {
  const app = express();
  registerAgentRoutes(app, { registry } as unknown as AppContext);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const subscription: RuntimeQuotaDto = {
  runtime: 'codex',
  billing: 'subscription',
  supported: true,
  reason: null,
  planType: 'plus',
  windows: [{ id: 'primary:300', label: '5 小时', utilization: 42, resetsAt: null, windowMins: 300 }],
  fetchedAt: 1,
  error: null,
};

describe('GET /api/agents/:id/quota', () => {
  it('returns the snapshot and 404s a runtime the registry does not know', async () => {
    const base = await api({
      quota: async (id: string) => (id === 'codex' ? subscription : undefined),
    });

    const ok = await fetch(`${base}/api/agents/codex/quota`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ quota: subscription });

    const unknown = await fetch(`${base}/api/agents/nope/quota`);
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: 'unknown_runtime' });
  });

  it('refreshes only the quota cache when asked, and answers an unsupported runtime with 200', async () => {
    const invalidated: string[] = [];
    const invalidatedAll: string[] = [];
    const base = await api({
      invalidate: (id: string) => invalidatedAll.push(id),
      invalidateQuota: (id: string) => invalidated.push(id),
      quota: async (id: string) =>
        id === 'deepseek'
          ? ({
              runtime: 'deepseek',
              billing: 'api_key',
              supported: false,
              reason: 'api_key',
              planType: null,
              windows: [],
              fetchedAt: null,
              error: null,
            } satisfies RuntimeQuotaDto)
          : undefined,
    });

    const body = await (await fetch(`${base}/api/agents/deepseek/quota?refresh=1`)).json();
    expect(invalidated).toEqual(['deepseek']);
    expect(invalidatedAll).toEqual([]);
    expect(body.quota.supported).toBe(false);
    expect(body.quota.billing).toBe('api_key');
  });
});
