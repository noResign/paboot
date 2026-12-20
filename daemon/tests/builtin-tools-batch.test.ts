import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { ProductPermissionMode } from '../src/types/api';
import {
  NativeToolProvider,
  ToolExecutor,
  ToolRegistry,
  type AgentRunContext,
  type ToolDescriptor,
  type ToolImplementation,
  type ToolResult,
} from '../src/runtimes/builtin/index';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-batch-'));
  tempDirs.push(dir);
  return dir;
}

function makeAgent(root: string, signal?: AbortSignal): AgentRunContext {
  return {
    runId: 'run-1',
    sessionId: 'session-1',
    actor: { id: 'builtin', name: 'Builtin', role: 'coder' },
    workspace: { id: 'ws-1', name: 'Acme', family: 'dev', root },
    cwd: root,
    extraDirs: [],
    pathPolicy: {
      mode: 'server-strict',
      grants: [{ root, capabilities: ['read', 'write', 'list'] }],
      denyRoots: [],
    },
    permissionMode: 'ask' as ProductPermissionMode,
    signal: signal ?? new AbortController().signal,
    budget: { maxSteps: 10, maxToolCalls: 20 },
    eventSink: { emit: () => undefined },
    permissionBroker: { request: async () => ({ status: 'allowed' }) },
  } as AgentRunContext;
}

function slowTool(
  name: string,
  safe: boolean,
  delayMs: number,
): ToolImplementation {
  const descriptor: ToolDescriptor = {
    name,
    title: name,
    description: name,
    inputSchema: { type: 'object' },
    source: { kind: 'native', id: 'test' },
    sideEffect: 'read',
    concurrencySafe: safe,
    timeoutMs: 5_000,
  };
  return {
    descriptor,
    async call(): Promise<ToolResult> {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return { content: name, isError: false };
    },
  };
}

describe('ToolExecutor.executeBatch', () => {
  it('runs an all-safe batch concurrently and preserves call order', async () => {
    const root = tempDir();
    const agent = makeAgent(root);
    const registry = new ToolRegistry([
      new NativeToolProvider([slowTool('A', true, 80), slowTool('B', true, 80)]),
    ]);
    const executor = new ToolExecutor({ registry });

    const started = Date.now();
    const results = await executor.executeBatch(
      [
        { id: 't1', name: 'A', input: {} },
        { id: 't2', name: 'B', input: {} },
      ],
      agent,
    );

    expect(results.map((result) => result.content)).toEqual(['A', 'B']);
    expect(Date.now() - started).toBeLessThan(150);
  });

  it('runs an unsafe tool serially after preceding safe calls', async () => {
    const root = tempDir();
    const agent = makeAgent(root);
    const registry = new ToolRegistry([
      new NativeToolProvider([slowTool('A', true, 60), slowTool('B', false, 60)]),
    ]);
    const executor = new ToolExecutor({ registry });

    const started = Date.now();
    const results = await executor.executeBatch(
      [
        { id: 't1', name: 'A', input: {} },
        { id: 't2', name: 'B', input: {} },
      ],
      agent,
    );

    expect(results.map((result) => result.content)).toEqual(['A', 'B']);
    expect(Date.now() - started).toBeGreaterThanOrEqual(100);
  });

  it('returns one interrupted result per call when the run aborts mid-batch', async () => {
    const root = tempDir();
    const controller = new AbortController();
    const agent = makeAgent(root, controller.signal);
    const registry = new ToolRegistry([
      new NativeToolProvider([slowTool('A', true, 1_000), slowTool('B', true, 1_000)]),
    ]);
    const executor = new ToolExecutor({ registry });
    setTimeout(() => controller.abort(), 30);

    const results = await executor.executeBatch(
      [
        { id: 't1', name: 'A', input: {} },
        { id: 't2', name: 'B', input: {} },
      ],
      agent,
    );

    expect(results).toHaveLength(2);
    expect(results.every((result) => result.interrupted === true)).toBe(true);
  });

  it('runs consecutive safe calls in parallel around a serial unsafe barrier', async () => {
    const root = tempDir();
    const agent = makeAgent(root);
    const events: string[] = [];
    let inflight = 0;
    let maxInflightBeforeWrite = 0;
    let maxInflightAfterWrite = 0;
    let sawWrite = false;
    const trackedTool = (name: string, safe: boolean, delayMs: number): ToolImplementation => ({
      descriptor: {
        name,
        title: name,
        description: name,
        inputSchema: { type: 'object' },
        source: { kind: 'native', id: 'test' },
        sideEffect: safe ? 'read' : 'write',
        concurrencySafe: safe,
        timeoutMs: 5_000,
      },
      async call(): Promise<ToolResult> {
        events.push(`start:${name}`);
        inflight += 1;
        if (!safe) {
          expect(inflight).toBe(1);
          sawWrite = true;
        } else if (!sawWrite) {
          maxInflightBeforeWrite = Math.max(maxInflightBeforeWrite, inflight);
        } else {
          maxInflightAfterWrite = Math.max(maxInflightAfterWrite, inflight);
        }
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        inflight -= 1;
        events.push(`end:${name}`);
        return { content: name, isError: false };
      },
    });

    const registry = new ToolRegistry([
      new NativeToolProvider([
        trackedTool('R1', true, 40),
        trackedTool('R2', true, 40),
        trackedTool('W1', false, 20),
        trackedTool('R3', true, 40),
        trackedTool('R4', true, 40),
      ]),
    ]);
    const executor = new ToolExecutor({ registry });

    const results = await executor.executeBatch(
      [
        { id: 't1', name: 'R1', input: {} },
        { id: 't2', name: 'R2', input: {} },
        { id: 't3', name: 'W1', input: {} },
        { id: 't4', name: 'R3', input: {} },
        { id: 't5', name: 'R4', input: {} },
      ],
      agent,
    );

    expect(results.map((r) => r.content)).toEqual(['R1', 'R2', 'W1', 'R3', 'R4']);
    expect(maxInflightBeforeWrite).toBe(2);
    expect(maxInflightAfterWrite).toBe(2);
    // R1 and R2 must both finish before W1 starts; W1 must finish before R3/R4 start.
    const w1Start = events.indexOf('start:W1');
    const w1End = events.indexOf('end:W1');
    expect(events.indexOf('end:R1')).toBeLessThan(w1Start);
    expect(events.indexOf('end:R2')).toBeLessThan(w1Start);
    expect(w1End).toBeLessThan(events.indexOf('start:R3'));
    expect(w1End).toBeLessThan(events.indexOf('start:R4'));
  });
});
