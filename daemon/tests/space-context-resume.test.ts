import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { AppContext } from '../src/app/context.js';
import { Db } from '../src/db/db.js';
import { PermissionManager } from '../src/permissions/permissions.js';
import { RunNotifier } from '../src/runs/run-notifier.js';
import { SessionNotifier } from '../src/runs/session-notifier.js';
import { startSessionRun } from '../src/runs/run-service.js';
import {
  clearSpaceCapabilityTracking,
  recordSpaceCapabilityDelivered,
  shouldResendSpaceCapabilityOnResume,
} from '../src/runs/space-context.js';
import type { Registry } from '../src/runtimes/registry.js';
import type { RuntimeDriver } from '../src/runtimes/RuntimeDriver.js';
import { defaultCapabilities } from '../src/runtimes/types.js';
import { syncTemplateSkills } from '../src/skills/apply.js';
import { upsertSkill } from '../src/skills/service.js';
import { deleteWorkspaceSkill } from '../src/space-admin/config.js';
import { SpaceCapabilityRegistry } from '../src/spaces/capabilities.js';
import { isDaemonOwnedWorkspace } from '../src/spaces/identity.js';
import { loadSpaceDefinitions } from '../src/spaces/load.js';
import { SpaceRegistry } from '../src/spaces/registry.js';

const tempDirs: string[] = [];
const dbs: Db[] = [];

afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

describe('space capability context dynamic resend on resume', () => {
  it('tracks content hash per (sessionId, memberKey) and only resends when changed on non-nativeSystemPrompt resume', () => {
    const p1 = { prefix: '<space>phase: discovery</space>', used: 31, overBudget: false, omitted: [] };
    const p2 = { prefix: '<space>phase: coding</space>', used: 28, overBudget: false, omitted: [] };

    clearSpaceCapabilityTracking('s-unit');
    // First turn (not a resume): prelude already carries it.
    expect(
      shouldResendSpaceCapabilityOnResume({
        sessionId: 's-unit',
        memberKey: 'm1',
        nativeSystemPrompt: false,
        isResume: false,
        prelude: p1,
      }),
    ).toBe(false);

    recordSpaceCapabilityDelivered('s-unit', 'm1', p1);

    // Unchanged on resume: skip.
    expect(
      shouldResendSpaceCapabilityOnResume({
        sessionId: 's-unit',
        memberKey: 'm1',
        nativeSystemPrompt: false,
        isResume: true,
        prelude: p1,
      }),
    ).toBe(false);

    // Changed on resume: resend once.
    expect(
      shouldResendSpaceCapabilityOnResume({
        sessionId: 's-unit',
        memberKey: 'm1',
        nativeSystemPrompt: false,
        isResume: true,
        prelude: p2,
      }),
    ).toBe(true);

    // Independent member in the same session tracks its own hash.
    expect(
      shouldResendSpaceCapabilityOnResume({
        sessionId: 's-unit',
        memberKey: 'm2',
        nativeSystemPrompt: false,
        isResume: true,
        prelude: p1,
      }),
    ).toBe(true);

    // Runtimes with nativeSystemPrompt already receive fresh systemContext every turn.
    expect(
      shouldResendSpaceCapabilityOnResume({
        sessionId: 's-unit',
        memberKey: 'm1',
        nativeSystemPrompt: true,
        isResume: true,
        prelude: p2,
      }),
    ).toBe(false);

    recordSpaceCapabilityDelivered('s-unit', 'm1', p2);
    expect(
      shouldResendSpaceCapabilityOnResume({
        sessionId: 's-unit',
        memberKey: 'm1',
        nativeSystemPrompt: false,
        isResume: true,
        prelude: p2,
      }),
    ).toBe(false);

    clearSpaceCapabilityTracking('s-unit');
  });

  it('re-injects changed space capability context via perTurn on external resume and skips when unchanged', async () => {
    const dir = makeTempDir('paboot-space-resend-');
    const db = new Db(':memory:');
    dbs.push(db);

    const workspace = db.workspaces.createWorkspace({
      name: 'Req Space',
      path: dir,
      family: 'dev',
      builtinKey: 'req-space',
    });
    const session = db.sessions.createSession({
      id: 'sess-resend-1',
      runtime: 'acp-ext',
      workspaceId: workspace.id,
      permissionMode: 'auto',
      cwd: dir,
    });

    let currentPhase = 'phase-1: analysis';
    const spaceCapabilities = new SpaceCapabilityRegistry();
    spaceCapabilities.register({
      id: 'req-space-cap',
      spaceKeys: ['req-space'],
      contextBlocks: () => [
        {
          source: 'req-space:state',
          kind: 'requirements',
          scope: 'workspace',
          content: currentPhase,
          stability: 'dynamic',
          trust: 'workspace',
          priority: 50,
        },
      ],
    });

    const sentPrompts: string[] = [];
    const driver: RuntimeDriver = {
      id: 'acp-ext',
      start(req) {
        sentPrompts.push(req.prompt);
        req.onNativeSessionId('native-ext-1');
        req.onEvent({ type: 'text_delta', delta: 'ok' });
        return {
          id: req.runId,
          promise: Promise.resolve({ status: 'succeeded', exitCode: 0, error: null }),
          cancel() {},
        };
      },
    };
    const registry = {
      detection: () => ({
        available: true,
        version: '1.0.0',
        capabilities: { ...defaultCapabilities, nativeSystemPrompt: false, sessionId: true },
      }),
      getDriver: (id: string) => (id === 'acp-ext' ? driver : undefined),
    } as unknown as Registry;

    const ctx = {
      db,
      registry,
      spaceCapabilities,
      permissions: new PermissionManager(5_000),
      notifier: new RunNotifier(),
      sessionNotifier: new SessionNotifier(),
      attachments: { bind() {}, get() { return undefined; } },
      knowledge: {
        root: () => path.join(dir, '.paboot', 'workspaces', workspace.id),
        confirmed: () => [],
      },
      config: {
        dataDir: path.join(dir, '.paboot'),
        host: '127.0.0.1',
        port: 4780,
        tls: false,
        agentToken: 'a',
        serverToken: 's',
        permissionTimeoutMs: 5_000,
        runIdleTimeoutMs: 0,
        runtimeHomes: {
          claude: path.join(dir, '.claude-home'),
          codex: path.join(dir, '.codex-home'),
          dsh: path.join(dir, '.dsh-home'),
          antigravity: path.join(dir, '.gemini-config'),
        },
      },
    } as unknown as AppContext;

    const sink = { frame() {} };

    // Turn 1 (fresh native session): space context is sent in first-message prelude.
    const r1 = startSessionRun(ctx, {
      session,
      workspace,
      prompt: 'turn 1',
      driver,
      trigger: 'chat',
      sink,
    });
    await r1.done;
    expect(sentPrompts[0]).toContain('phase-1: analysis');
    expect(sentPrompts[0]!.match(/phase-1: analysis/g)).toHaveLength(1);

    // Turn 2 (resume, unchanged): space context is NOT resent.
    const refreshed2 = db.sessions.getSession(session.id)!;
    expect(refreshed2.native_session_id).toBe('native-ext-1');
    const r2 = startSessionRun(ctx, {
      session: refreshed2,
      workspace,
      prompt: 'turn 2',
      driver,
      trigger: 'chat',
      sink,
    });
    await r2.done;
    expect(sentPrompts[1]).not.toContain('phase-1: analysis');
    expect(sentPrompts[1]).toBe('turn 2');

    // Turn 3 (resume, changed): new space context IS resent once via perTurn.
    currentPhase = 'phase-2: implementation';
    const r3 = startSessionRun(ctx, {
      session: db.sessions.getSession(session.id)!,
      workspace,
      prompt: 'turn 3',
      driver,
      trigger: 'chat',
      sink,
    });
    await r3.done;
    expect(sentPrompts[2]).toContain('phase-2: implementation');
    expect(sentPrompts[2]).toContain('turn 3');

    // Turn 4 (resume, still phase-2): NOT resent again.
    const r4 = startSessionRun(ctx, {
      session: db.sessions.getSession(session.id)!,
      workspace,
      prompt: 'turn 4',
      driver,
      trigger: 'chat',
      sink,
    });
    await r4.done;
    expect(sentPrompts[3]).not.toContain('phase-2: implementation');
    expect(sentPrompts[3]).toBe('turn 4');

    clearSpaceCapabilityTracking(session.id);
  });
});

describe('builtin singleton space template skills sync', () => {
  it('treats both managedCwd and builtin_key spaces as daemon-owned and syncs native-skills across runtimes', () => {
    expect(isDaemonOwnedWorkspace({ builtin_key: 'product', is_managed_cwd: 0 })).toBe(true);
    expect(isDaemonOwnedWorkspace({ builtin_key: null, is_managed_cwd: 1 })).toBe(true);
    expect(isDaemonOwnedWorkspace({ builtin_key: null, is_managed_cwd: 0 })).toBe(false);

    const root = makeTempDir('paboot-singleton-skills-');
    const spacesSource = path.join(root, 'spaces-src');
    const spaceDefDir = path.join(spacesSource, 'product');
    const nativeSkillsDir = path.join(spaceDefDir, 'native-skills');
    const skillDir = path.join(nativeSkillsDir, 'req-review');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(
      path.join(spaceDefDir, 'space.json'),
      JSON.stringify({
        schemaVersion: 1,
        key: 'product',
        name: '产品空间',
        family: 'dev',
        mode: 'singleton',
        version: '1.0.0',
        skills: 'native-skills',
      }),
    );
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: req-review\ndescription: Review requirement specs\n---\n# Req Review\n',
    );

    const defs = loadSpaceDefinitions([spacesSource]);
    const spaces = new SpaceRegistry(defs);
    const wsPath = path.join(root, 'runtime', 'spaces', 'product', 'workspace');
    fs.mkdirSync(wsPath, { recursive: true });

    const homes = {
      claude: path.join(root, 'homes', 'claude'),
      codex: path.join(root, 'homes', 'codex'),
      dsh: path.join(root, 'homes', 'dsh'),
      antigravity: path.join(root, 'homes', 'antigravity'),
    };

    const db = new Db(':memory:');
    dbs.push(db);
    const workspace = db.workspaces.createWorkspace({
      name: '产品空间',
      path: wsPath,
      family: 'dev',
      builtinKey: 'product',
    });

    // 1. Initial sync links singleton native-skills into .claude / .codex / .dsh
    //    and materializes a managed real-directory copy in .agents for Antigravity.
    syncTemplateSkills({
      workspacePath: workspace.path,
      templateSkillsDir: spaces.skillsDirFor('product'),
      knownTemplateRoots: spaces.allSkillsDirs(),
      homes,
    });
    for (const runtimeDir of ['.claude', '.codex', '.dsh']) {
      const linkPath = path.join(wsPath, runtimeDir, 'skills', 'req-review');
      expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
      expect(fs.realpathSync(linkPath)).toBe(fs.realpathSync(skillDir));
    }
    const agyCopy = path.join(wsPath, '.agents', 'skills', 'req-review');
    expect(fs.lstatSync(agyCopy).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(agyCopy).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(agyCopy, '.paboot-managed.json'))).toBe(true);
    expect(fs.readFileSync(path.join(agyCopy, 'SKILL.md'), 'utf8')).toContain('Review requirement specs');

    // 2. Saving a workspace override shadows the template skill, and deleting it
    //    via space-admin restores the singleton native-skills symlinks & managed copy.
    upsertSkill(
      { kind: 'workspace', workspacePath: wsPath },
      'req-review',
      { name: 'req-review', description: 'Local override', body: '# Override' },
    );
    const ctx = {
      db,
      spaces,
      config: { dataDir: path.join(root, 'data'), runtimeHomes: homes },
    } as unknown as AppContext;
    deleteWorkspaceSkill(ctx, workspace.id, 'req-review');

    for (const runtimeDir of ['.claude', '.codex', '.dsh']) {
      const linkPath = path.join(wsPath, runtimeDir, 'skills', 'req-review');
      expect(fs.lstatSync(linkPath).isSymbolicLink()).toBe(true);
      expect(fs.realpathSync(linkPath)).toBe(fs.realpathSync(skillDir));
    }
    expect(fs.lstatSync(agyCopy).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(agyCopy).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(agyCopy, '.paboot-managed.json'))).toBe(true);
  });
});
