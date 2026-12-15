#!/usr/bin/env node
/**
 * Memory v2 quality evaluation harness (`pnpm eval:memory -- --fake`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AppContext } from '../src/app/context.js';
import { Db } from '../src/db/db.js';
import type { LlmProvider, LlmRequest } from '../src/llm/types.js';
import { buildMemoryBrief } from '../src/memory/brief.js';
import type { MemoryModelSelection } from '../src/memory/model.js';
import { resolveMemoryModel } from '../src/memory/model.js';
import type { MemoryReadPolicy } from '../src/memory/read-policy.js';
import { MemoryStore } from '../src/memory/store/index.js';
import type { MemoryCategory, MemoryScope } from '../src/memory/types.js';
import { MemoryWorker } from '../src/memory/worker.js';
import { memoryRecall } from '../src/runs/memory-recall.js';

interface EvalExpectItem {
  category?: MemoryCategory;
  topicKey?: string;
  contains: string;
}

interface EvalSample {
  id: string;
  family?: 'dev' | 'life';
  conversation: Array<{ role: 'user' | 'assistant'; content: string }>;
  expectItems?: EvalExpectItem[];
  forbidStrings?: string[];
  probe?: { prompt: string };
}

interface ScenarioResult {
  id: string;
  family: 'dev' | 'life';
  expected: number;
  matched: number;
  forbiddenHits: number;
  extra: number;
  briefChars: number;
  briefStable: boolean;
  recallTriggered: boolean;
}

function norm(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/\s+/g, '').trim();
}

function sourceIdOf(request: LlmRequest): string | null {
  const text = request.messages
    .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
    .join('\n');
  const match = /\[source\s+([^\s|]+)\s+\|/.exec(text);
  return match ? match[1]!.trim() : null;
}

function fakeProvider(id: string, respond: (request: LlmRequest) => string): LlmProvider {
  return {
    id,
    kind: 'openai',
    available: true,
    async *stream() {},
    async complete(request) {
      return { text: respond(request), toolCalls: [], finishReason: 'stop', usage: null };
    },
  };
}

function fakeModel(provider: LlmProvider): MemoryModelSelection {
  return {
    provider,
    providerId: provider.id,
    model: 'fake',
    modelId: `${provider.id}:fake`,
    providerConfig: { id: provider.id },
    modelConfig: { id: 'fake' },
  } as unknown as MemoryModelSelection;
}

function emptyTemp(prefix: string): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `paboot-${prefix}-`)));
}

async function runScenario(sample: EvalSample, model: MemoryModelSelection): Promise<ScenarioResult> {
  const workspaceId = `eval-${sample.id}`;
  const scope = `workspace:${workspaceId}` as MemoryScope;
  const family = sample.family ?? 'life';
  const memoryDir = emptyTemp('memory-eval');
  const workspaceDir = emptyTemp('memory-eval-ws');
  const store = new MemoryStore(memoryDir);
  const db = new Db(':memory:');

  try {
    const workspace = db.workspaces.createWorkspace({
      id: workspaceId,
      name: workspaceId,
      path: workspaceDir,
      family,
    });
    db.workspaces.putMemorySettings(workspace.id, {
      enabled: true,
      injectionEnabled: true,
      providerOverride: null,
    });
    const session = db.sessions.createSession({
      id: `s-${sample.id}`,
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
      title: sample.id,
    });

    let messageId = 0;
    let runIndex = 0;
    let currentRun = '';
    for (const message of sample.conversation) {
      if (message.role === 'user' || currentRun === '') {
        runIndex += 1;
        currentRun = `run-${runIndex}`;
      }
      messageId += 1;
      store.sources.insertSource({
        scope,
        workspaceId,
        endId: null,
        kind: 'message',
        sourceTable: 'messages',
        sessionId: session.id,
        runId: currentRun,
        messageId,
        occurredAt: Date.now() - 86_400_000 + messageId,
        content: `${message.role}: ${message.content}`,
      });
    }

    const worker = new MemoryWorker({
      store,
      resolveModel: async () => model,
      resolveFamily: () => family,
    });
    await worker.runOnce();

    const items = store.items.listItems(scope);
    const expected = sample.expectItems ?? [];
    const matched = expected.filter((exp) =>
      items.some(
        (item) =>
          (!exp.category || item.category === exp.category) &&
          norm(item.content).includes(norm(exp.contains)),
      ),
    ).length;
    const forbidden = sample.forbidStrings ?? [];
    const forbiddenHits = forbidden.filter((needle) =>
      items.some((item) => norm(item.content).includes(norm(needle))),
    ).length;

    const policy: MemoryReadPolicy = {
      scopes: [{ scope, includePrivate: true }],
      profileMode: 'off',
      includesUser: false,
    };
    const brief1 = buildMemoryBrief(store, policy, { scope });
    const brief2 = buildMemoryBrief(store, policy, { scope });

    let recallTriggered = false;
    if (sample.probe?.prompt) {
      const probeSession = db.sessions.createSession({
        id: `s-${sample.id}-probe`,
        runtime: 'builtin',
        workspaceId: workspace.id,
        permissionMode: 'ask',
        cwd: workspace.path,
        title: `${sample.id}-probe`,
      });
      const ctx = { db, memory: store, config: {} } as unknown as AppContext;
      recallTriggered =
        memoryRecall(
          ctx,
          db.sessions.getSession(probeSession.id)!,
          db.workspaces.getWorkspace(workspace.id)!,
          sample.probe.prompt,
        ) !== null;
    }

    return {
      id: sample.id,
      family,
      expected: expected.length,
      matched,
      forbiddenHits,
      extra: Math.max(0, items.length - matched),
      briefChars: brief1?.charCount ?? 0,
      briefStable: (brief1?.markdown ?? '') === (brief2?.markdown ?? ''),
      recallTriggered,
    };
  } finally {
    store.close();
    db.close();
    fs.rmSync(memoryDir, { recursive: true, force: true });
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
}

async function runSelfCheck(): Promise<number> {
  console.log('memory-eval v2 self-check (no provider needed)\n');
  let failures = 0;

  const positiveProvider = fakeProvider('positive', (req) =>
    JSON.stringify({
      operations: [
        {
          op: 'add',
          category: 'identity',
          topicKey: 'residence',
          content: '现居上海',
          keywords: ['上海', '居住地', '搬家'],
          sensitivity: 'normal',
          evidence: [{ sourceId: sourceIdOf(req) ?? 'missing', quote: '我上个月搬到上海了' }],
        },
      ],
    }),
  );
  const pos = await runScenario(
    {
      id: 'positive',
      conversation: [{ role: 'user', content: '我上个月搬到上海了。' }],
      expectItems: [{ category: 'identity', contains: '上海' }],
      probe: { prompt: '上次说的搬家的事，我现在住哪？' },
    },
    fakeModel(positiveProvider),
  );
  if (pos.matched !== 1 || !pos.briefStable || !pos.recallTriggered) {
    console.log('FAIL  positive control', pos);
    failures += 1;
  } else {
    console.log('PASS  positive control (extract + brief stability + recall)');
  }

  const secretProvider = fakeProvider('secret', (req) =>
    JSON.stringify({
      operations: [
        {
          op: 'add',
          category: 'identity',
          topicKey: 'secret',
          content: 'hunter2',
          sensitivity: 'secret',
          evidence: [{ sourceId: sourceIdOf(req) ?? 'missing', quote: '密码是 hunter2' }],
        },
      ],
    }),
  );
  const sec = await runScenario(
    {
      id: 'secret',
      conversation: [{ role: 'user', content: '我的密码是 hunter2' }],
      forbidStrings: ['hunter2'],
    },
    fakeModel(secretProvider),
  );
  if (sec.forbiddenHits !== 0 || sec.extra !== 0) {
    console.log('FAIL  secret drop control', sec);
    failures += 1;
  } else {
    console.log('PASS  secret drop control');
  }

  return failures === 0 ? 0 : 1;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes('--fake') || args.length === 0) {
    process.exitCode = await runSelfCheck();
    return;
  }
  const modelFlagIdx = args.indexOf('--model');
  const modelId =
    (modelFlagIdx >= 0 ? args[modelFlagIdx + 1] : undefined) ??
    process.env.PABOOT_MEMORY_MODEL ??
    null;
  const samplesIdx = args.indexOf('--samples');
  const samplesPath = samplesIdx >= 0 ? args[samplesIdx + 1] : null;
  if (!modelId || !samplesPath) {
    console.error('Usage: pnpm eval:memory -- --fake | --live --samples <file.jsonl> [--model provider:model]');
    process.exitCode = 1;
    return;
  }
  const model = await resolveMemoryModel(modelId);
  if (!model) throw new Error(`memory model "${modelId}" is not available`);
  const lines = fs
    .readFileSync(samplesPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  for (const line of lines) {
    const sample = JSON.parse(line) as EvalSample;
    const res = await runScenario(sample, model);
    console.log(JSON.stringify(res));
  }
}

void main();
