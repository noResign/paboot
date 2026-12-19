import fs from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';

import { createAgent, getAgent, listAgents, removeAgent, updateAgent } from '../src/agents/index';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { createKnowledgeStore, type KnowledgeStore } from '../src/knowledge/store';
import { deniedPathReason, normalizeToolCall } from '../src/peer/access';
import { registerSkillRoutes } from '../src/routes/skills';
import { registerWorkspaceRoutes } from '../src/routes/workspaces';
import { skillRootsFor } from '../src/skills/roots';
import { BUNDLED_SPACES_DIR } from '../src/spaces/bundled';
import { ensureBuiltinSpaces } from '../src/spaces/ensure';
import { loadSpaceDefinitions } from '../src/spaces/load';
import { SpaceRegistry } from '../src/spaces/registry';
import { spaceRunEnv } from '../src/spaces/run-env';
import { hardDenyRoots } from '../src/runtimes/builtin/security/deny-roots';
import { resolvePathAccess } from '../src/runtimes/builtin/security/path-policy';
import type { SpaceDefinition } from '../src/types/spaces';

const dbs: Db[] = [];
const servers: Server[] = [];
const tmpDirs: string[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpRoot(prefix = 'paboot-space-tpl-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

function openDb(): Db {
  const db = new Db(':memory:');
  dbs.push(db);
  return db;
}

function writeReusableTemplate(sourceRoot: string, key = 'fullstack', version = '1.0.0', docBody = '# Fullstack\n\nv1 rules\n'): string {
  const dir = path.join(sourceRoot, 'spaces', key);
  fs.mkdirSync(path.join(dir, 'content', 'conventions'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'bots'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'skills', 'spec-review'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });

  fs.writeFileSync(
    path.join(dir, 'space.json'),
    JSON.stringify(
      {
        schemaVersion: 1,
        key,
        name: '全栈开发空间',
        description: '前后端与多端协作的工程空间模版',
        mode: 'reusable',
        order: 10,
        family: 'dev',
        version,
        bin: 'bin',
        ui: {
          icon: 'layers',
          tagline: '全栈工程协作',
          modules: ['overview-doc', 'directories', 'knowledge', 'memory', 'recent'],
          quickActions: [
            { id: 'review', label: '代码审查', botKey: 'reviewer', prompt: '请审查当前改动' },
          ],
        },
      },
      null,
      2,
    ),
  );
  fs.writeFileSync(path.join(dir, 'content', 'WORKSPACE.md'), docBody);
  fs.writeFileSync(path.join(dir, 'content', 'conventions', 'api.md'), '# API Contract\n\nKeep DTOs synced.\n');
  fs.writeFileSync(
    path.join(dir, 'bots', '01-architect.json'),
    JSON.stringify({
      key: 'architect',
      name: '架构师',
      summary: '方案拆解与边界设计',
      instructions: '你是架构师。',
      readOnly: true,
      permissionCeiling: 'ask',
      preferredBackends: ['builtin', 'claude'],
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'bots', '02-reviewer.json'),
    JSON.stringify({
      key: 'reviewer',
      name: '代码审查',
      summary: 'Diff 与安全边界评审',
      instructions: '你是代码审查官。',
      readOnly: true,
      permissionCeiling: 'ask',
      preferredBackends: ['builtin'],
    }),
  );
  fs.writeFileSync(
    path.join(dir, 'skills', 'spec-review', 'SKILL.md'),
    '---\nname: Spec Review\ndescription: Review specs\nversion: "1.0"\n---\n# Spec Review\nCheck contracts.\n',
  );
  return dir;
}

async function startApi(input: {
  db: Db;
  dataDir: string;
  knowledge: KnowledgeStore;
  spaces: SpaceRegistry;
}): Promise<string> {
  const ctx = {
    db: input.db,
    knowledge: input.knowledge,
    spaces: input.spaces,
    config: {
      permissionMode: 'ask',
      host: '0.0.0.0',
      port: 4780,
      dataDir: input.dataDir,
      tls: null,
      runtimeHomes: {},
    },
  } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  registerWorkspaceRoutes(app, ctx);
  registerSkillRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

describe('Space Templates engine', () => {
  it('reusable templates are not auto-ensured and can instantiate across N workspaces', async () => {
    const source = tmpRoot('tpl-src-');
    const dataDir = tmpRoot('tpl-data-');
    writeReusableTemplate(source);

    const defs = loadSpaceDefinitions([path.join(source, 'spaces')]);
    expect(defs).toHaveLength(1);
    expect(defs[0]?.mode).toBe('reusable');
    expect(defs[0]?.bots?.map((b) => b.key)).toEqual(['architect', 'reviewer']);

    const db = openDb();
    const knowledge = createKnowledgeStore(dataDir, (id) => {
      const ws = db.workspaces.getWorkspace(id);
      return ws ? { builtinKey: ws.builtin_key, path: ws.path } : undefined;
    });
    const spaces = new SpaceRegistry(defs);

    // Reusable templates must NOT be auto-instantiated on startup.
    expect(ensureBuiltinSpaces(db, defs, { dataDir, knowledge })).toEqual([]);
    expect(db.workspaces.listWorkspaces()).toHaveLength(0);

    const base = await startApi({ db, dataDir, knowledge, spaces });

    // GET /api/space-templates returns rich preview metadata.
    const tplRes = await fetch(`${base}/api/space-templates`);
    expect(tplRes.status).toBe(200);
    const tplBody = (await tplRes.json()) as {
      templates: Array<{ key: string; mode: string; skillIds: string[]; bots: Array<{ key: string }> }>;
    };
    expect(tplBody.templates[0]).toMatchObject({
      key: 'fullstack',
      mode: 'reusable',
      skillIds: ['spec-review'],
    });
    expect(tplBody.templates[0]?.bots.map((b) => b.key)).toEqual(['architect', 'reviewer']);

    // Instantiate the same template on two different project directories (1:N).
    const repoA = tmpRoot('repo-a-');
    const repoB = tmpRoot('repo-b-');
    const resA = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Project A', path: repoA, templateKey: 'fullstack' }),
    });
    expect(resA.status).toBe(201);
    const bodyA = (await resA.json()) as {
      workspace: { id: string; templateKey: string; managedCwd: boolean; templateMeta: { key: string; hasSkills: boolean } };
      seededBots: string[];
      seededDocs: string[];
    };
    expect(bodyA.workspace.templateKey).toBe('fullstack');
    expect(bodyA.workspace.managedCwd).toBe(false);
    expect(bodyA.workspace.templateMeta?.hasSkills).toBe(true);
    expect(bodyA.seededBots).toEqual(['architect', 'reviewer']);
    expect(bodyA.seededDocs).toContain('WORKSPACE.md');
    // User git repo must NOT be polluted with CLAUDE.md / AGENTS.md stubs.
    expect(fs.existsSync(path.join(repoA, 'CLAUDE.md'))).toBe(false);
    expect(fs.existsSync(path.join(repoA, 'AGENTS.md'))).toBe(false);

    const resB = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Project B', path: repoB, templateKey: 'fullstack' }),
    });
    expect(resB.status).toBe(201);
    const bodyB = (await resB.json()) as { workspace: { id: string } };

    expect(listAgents(db, bodyA.workspace.id)).toHaveLength(2);
    expect(listAgents(db, bodyB.workspace.id)).toHaveLength(2);

    // Template skills appear read-only in workspace skills endpoint and skillRootsFor.
    const skillsRes = await fetch(`${base}/api/workspaces/${bodyA.workspace.id}/skills`);
    const skillsBody = (await skillsRes.json()) as { skills: Array<{ id: string; source: string }> };
    expect(skillsBody.skills).toEqual([expect.objectContaining({ id: 'spec-review', source: 'template' })]);
    const roots = skillRootsFor({
      workspacePath: repoA,
      templateSkillsDir: spaces.skillsDirFor('fullstack'),
      dataDir,
    });
    expect(roots.map((r) => r.source)).toEqual(['workspace', 'template', 'user']);

    // Template bin is mounted in spaceRunEnv via template_key.
    const runEnv = spaceRunEnv(spaces, 'fullstack', { PATH: '/usr/bin' });
    expect(runEnv?.PATH).toContain(path.join(source, 'spaces', 'fullstack', 'bin'));
  });

  it('supports managedCwd multi-repo workspaces, Bot cwd in extraDirs, and dir removal fallback', async () => {
    const source = tmpRoot('tpl-multi-src-');
    const dataDir = tmpRoot('tpl-multi-data-');
    writeReusableTemplate(source);
    const defs = loadSpaceDefinitions([path.join(source, 'spaces')]);
    const db = openDb();
    const knowledge = createKnowledgeStore(dataDir, (id) => {
      const ws = db.workspaces.getWorkspace(id);
      return ws ? { builtinKey: ws.builtin_key, path: ws.path } : undefined;
    });
    const spaces = new SpaceRegistry(defs);
    const base = await startApi({ db, dataDir, knowledge, spaces });

    const apiRepo = tmpRoot('multi-api-');
    const webRepo = tmpRoot('multi-web-');
    const createdRes = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: '全栈多仓项目',
        managedCwd: true,
        templateKey: 'fullstack',
        dirs: [apiRepo, webRepo],
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = (await createdRes.json()) as {
      workspace: { id: string; path: string; dirs: string[]; managedCwd: boolean };
    };
    expect(created.workspace.managedCwd).toBe(true);
    expect(created.workspace.path).toBe(fs.realpathSync(path.join(dataDir, 'managed', created.workspace.id)));
    expect(created.workspace.dirs).toEqual([apiRepo, webRepo]);

    // Managed container workspaces auto-symlink template skills into external runtime dirs.
    for (const dotDir of ['.claude', '.codex', '.dsh']) {
      const linked = path.join(created.workspace.path, dotDir, 'skills', 'spec-review');
      expect(fs.lstatSync(linked).isSymbolicLink()).toBe(true);
    }
    const runtimeSkillsRes = await fetch(`${base}/api/workspaces/${created.workspace.id}/runtime-skills`);
    const runtimeSkillsBody = (await runtimeSkillsRes.json()) as {
      skills: Array<{ id: string; managedByPaboot: boolean }>;
    };
    expect(runtimeSkillsBody.skills.filter((s) => s.id === 'spec-review')).toHaveLength(3);
    expect(runtimeSkillsBody.skills.every((s) => s.managedByPaboot)).toBe(true);

    // Read-only template skills return 409 template_skill_readonly on delete or runtime sync change.
    const delTemplateSkill = await fetch(
      `${base}/api/workspaces/${created.workspace.id}/skills/spec-review`,
      { method: 'DELETE' },
    );
    expect(delTemplateSkill.status).toBe(409);
    expect(((await delTemplateSkill.json()) as { code: string }).code).toBe('template_skill_readonly');

    const syncTemplateSkill = await fetch(
      `${base}/api/workspaces/${created.workspace.id}/skills/spec-review/runtimes`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ runtimes: ['claude'] }),
      },
    );
    expect(syncTemplateSkill.status).toBe(409);
    expect(((await syncTemplateSkill.json()) as { code: string }).code).toBe('template_skill_readonly');

    // Saving a workspace override replaces the template symlink with the workspace override cleanly.
    const overrideRes = await fetch(
      `${base}/api/workspaces/${created.workspace.id}/skills/spec-review`,
      {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ description: 'Custom override', body: '# Custom spec review' }),
      },
    );
    expect(overrideRes.status).toBe(200);
    expect(fs.realpathSync(path.join(created.workspace.path, '.claude', 'skills', 'spec-review'))).toBe(
      fs.realpathSync(path.join(created.workspace.path, '.paboot', 'skills', 'spec-review')),
    );

    // Deleting the workspace override restores the managed template symlink.
    const delOverride = await fetch(
      `${base}/api/workspaces/${created.workspace.id}/skills/spec-review`,
      { method: 'DELETE' },
    );
    expect(delOverride.status).toBe(200);
    expect(fs.realpathSync(path.join(created.workspace.path, '.claude', 'skills', 'spec-review'))).toBe(
      fs.realpathSync(path.join(source, 'spaces', 'fullstack', 'skills', 'spec-review')),
    );

    // A Bot may bind its cwd directly to one of the extra code repositories.
    const wsRow = db.workspaces.getWorkspace(created.workspace.id)!;
    const webBot = createAgent(db, wsRow, {
      workspaceId: wsRow.id,
      name: '前端开发',
      kind: 'builtin',
      cwd: webRepo,
      extraDirs: [apiRepo],
    });
    expect(webBot.cwd).toBe(webRepo);
    expect(webBot.extraDirs).toEqual([apiRepo]);

    // Removing the extra dir automatically falls the Bot's cwd back to null (workspace primary dir).
    const delDir = await fetch(`${base}/api/workspaces/${wsRow.id}/dirs`, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ path: webRepo }),
    });
    expect(delDir.status).toBe(200);
    expect(getAgent(db, webBot.id)?.cwd).toBeNull();
    expect(getAgent(db, webBot.id)?.extraDirs).toEqual([apiRepo]);

    // Managed cwd workspaces expose WORKSPACE.md via /instructions instead of the stub pointer.
    const instRes = await fetch(`${base}/api/workspaces/${wsRow.id}/instructions`);
    expect(instRes.status).toBe(200);
    const inst = (await instRes.json()) as { content: string };
    expect(inst.content).toContain('v1 rules');
    expect(inst.content).not.toContain('这个空间的完整规则在');

    // Deleting a managed workspace cleans its knowledge root but preserves user files in managed cwd.
    const userCode = path.join(created.workspace.path, 'notes.ts');
    fs.writeFileSync(userCode, 'export const keepMe = true;\n');
    // Seed a fallback workspace so the managed workspace can be deleted.
    db.workspaces.createWorkspace({ name: 'Fallback', path: apiRepo, isDefault: false });
    const delWs = await fetch(`${base}/api/workspaces/${wsRow.id}?cascade=1`, { method: 'DELETE' });
    expect(delWs.status).toBe(200);
    expect(fs.existsSync(path.join(dataDir, 'workspaces', wsRow.id))).toBe(false);
    expect(fs.existsSync(userCode)).toBe(true);
  });

  it('respects deleted preset Bots on re-apply, allows unbind/reset, and upgrades untouched docs by hash', async () => {
    const source = tmpRoot('tpl-life-src-');
    const dataDir = tmpRoot('tpl-life-data-');
    writeReusableTemplate(source, 'fullstack', '1.0.0', '# Fullstack\n\nv1 rules\n');

    const db = openDb();
    const knowledge = createKnowledgeStore(dataDir, (id) => {
      const ws = db.workspaces.getWorkspace(id);
      return ws ? { builtinKey: ws.builtin_key, path: ws.path } : undefined;
    });
    const repo = tmpRoot('tpl-life-repo-');
    let spaces = new SpaceRegistry(loadSpaceDefinitions([path.join(source, 'spaces')]));
    let base = await startApi({ db, dataDir, knowledge, spaces });

    // Create blank workspace, then apply template via PUT /template.
    const blankRes = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Existing Repo', path: repo }),
    });
    const wsId = ((await blankRes.json()) as { workspace: { id: string } }).workspace.id;

    const applyRes = await fetch(`${base}/api/workspaces/${wsId}/template`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateKey: 'fullstack' }),
    });
    expect(applyRes.status).toBe(200);
    expect(listAgents(db, wsId)).toHaveLength(2);

    // User modifies one bot and deletes the other.
    const [arch, rev] = listAgents(db, wsId);
    updateAgent(db, db.workspaces.getWorkspace(wsId)!, arch!.id, { name: '首席架构师' });
    removeAgent(db, rev!.id);
    expect(listAgents(db, wsId)).toHaveLength(1);

    // Upgrade template to v2.0.0: untouched api.md upgrades, user-edited WORKSPACE.md stays,
    // deleted reviewer bot does NOT resurrect on re-apply.
    fs.writeFileSync(path.join(knowledge.root(wsId), 'WORKSPACE.md'), '# Custom User Rules\n');
    writeReusableTemplate(source, 'fullstack', '2.0.0', '# Fullstack\n\nv2 rules\n');
    fs.writeFileSync(
      path.join(source, 'spaces', 'fullstack', 'content', 'conventions', 'api.md'),
      '# API Contract v2\n\nUpdated contract.\n',
    );
    spaces = new SpaceRegistry(loadSpaceDefinitions([path.join(source, 'spaces')]));
    base = await startApi({ db, dataDir, knowledge, spaces });

    const reapplyRes = await fetch(`${base}/api/workspaces/${wsId}/template`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateKey: 'fullstack' }),
    });
    expect(reapplyRes.status).toBe(200);
    expect(fs.readFileSync(path.join(knowledge.root(wsId), 'WORKSPACE.md'), 'utf8')).toBe('# Custom User Rules\n');
    expect(fs.readFileSync(path.join(knowledge.root(wsId), 'conventions', 'api.md'), 'utf8')).toContain('API Contract v2');
    expect(listAgents(db, wsId)).toHaveLength(1);
    expect(listAgents(db, wsId)[0]?.name).toBe('首席架构师');

    // Explicit reset restores missing bots and template docs.
    const resetRes = await fetch(`${base}/api/workspaces/${wsId}/template/reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ docs: true, bots: true }),
    });
    expect(resetRes.status).toBe(200);
    const resetBody = (await resetRes.json()) as { restoredBots: string[]; restoredDocs: string[] };
    expect(resetBody.restoredBots).toEqual(['reviewer']);
    expect(resetBody.restoredDocs).toContain('WORKSPACE.md');
    expect(listAgents(db, wsId)).toHaveLength(2);
    expect(fs.readFileSync(path.join(knowledge.root(wsId), 'WORKSPACE.md'), 'utf8')).toContain('v2 rules');

    // Unbinding keeps seeded Bots/docs but clears templateKey and live skills.
    const unbindRes = await fetch(`${base}/api/workspaces/${wsId}/template`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ templateKey: null }),
    });
    expect(unbindRes.status).toBe(200);
    const unbindBody = (await unbindRes.json()) as { workspace: { templateKey: string | null } };
    expect(unbindBody.workspace.templateKey).toBeNull();
    expect(listAgents(db, wsId)).toHaveLength(2);
  });

  it('demotes retired singleton built-in spaces and exempts built-in roots from peer dataDir deny', () => {
    const dataDir = tmpRoot('tpl-retire-');
    const db = openDb();
    const retiredDef: SpaceDefinition = {
      schemaVersion: 1,
      key: 'retired-demo',
      name: '旧内置',
      mode: 'singleton',
      order: 50,
      family: 'dev',
      cwd: { base: 'dataDir', path: path.join('spaces', 'retired-demo', 'workspace') },
      version: '1.0.0',
      holdDefault: false,
    };
    const [ensured] = ensureBuiltinSpaces(db, [retiredDef], { dataDir });
    const id = ensured!.workspace.id;
    expect(db.workspaces.getWorkspace(id)?.builtin_key).toBe('retired-demo');

    // Peer path policy must allow reading inside the built-in space when exempted.
    const spaceFile = path.join(ensured!.workspace.path, 'notes.md');
    const call = normalizeToolCall({
      cwd: ensured!.workspace.path,
      toolName: 'Read',
      toolInput: { file_path: spaceFile },
    });
    expect(
      deniedPathReason(call, {
        dataDir,
        roots: [ensured!.workspace.path],
        pathScope: 'workspace',
        exemptRoots: [ensured!.workspace.path],
      }),
    ).toBeNull();
    // Still blocks sibling secrets in dataDir (e.g. token).
    const secretCall = normalizeToolCall({
      cwd: ensured!.workspace.path,
      toolName: 'Read',
      toolInput: { file_path: path.join(dataDir, 'token') },
    });
    expect(
      deniedPathReason(secretCall, {
        dataDir,
        roots: [ensured!.workspace.path],
        pathScope: 'workspace',
        exemptRoots: [ensured!.workspace.path],
      }),
    ).toBe('peer run may not touch the daemon data dir');

    // Next startup without `retired-demo` demotes it so the user can delete it.
    ensureBuiltinSpaces(db, [], { dataDir });
    expect(db.workspaces.getWorkspace(id)?.builtin_key).toBeNull();
    expect(db.workspaces.getWorkspace(id)?.is_builtin).toBe(0);
    expect(() => db.workspaces.deleteWorkspace(id)).not.toThrow();
  });

  it('ships valid bundled life and fullstack definitions in daemon/spaces/', () => {
    const bundled = loadSpaceDefinitions([BUNDLED_SPACES_DIR]);
    const registry = new SpaceRegistry(bundled);
    expect(bundled.map((d) => d.key)).toEqual(['life', 'fullstack']);

    const life = registry.get('life');
    expect(life).toMatchObject({ mode: 'singleton', family: 'life', order: 0 });

    const fullstack = registry.get('fullstack');
    expect(fullstack).toMatchObject({ mode: 'reusable', family: 'dev', order: 10 });
    expect(fullstack?.bots?.map((b) => b.key)).toEqual(['architect', 'engineer', 'reviewer']);
    expect(registry.skillIdsFor('fullstack').sort()).toEqual(['code-review', 'release-check', 'spec-review']);
    expect(
      fs.existsSync(path.join(BUNDLED_SPACES_DIR, 'fullstack', 'content', 'conventions', 'knowledge-usage.md')),
    ).toBe(true);
  });

  it('allows Builtin local writes to own knowledge root while denying .meta.json and sibling workspaces', () => {
    const dataDir = tmpRoot('builtin-kn-write-data-');
    const wsDir = tmpRoot('builtin-kn-write-ws-');
    const ownKnowledge = path.join(dataDir, 'workspaces', 'ws-own');
    const otherKnowledge = path.join(dataDir, 'workspaces', 'ws-other');
    fs.mkdirSync(path.join(ownKnowledge, 'knowledge'), { recursive: true });
    fs.mkdirSync(otherKnowledge, { recursive: true });

    const policy = {
      mode: 'local' as const,
      grants: [
        { root: wsDir, capabilities: ['read' as const, 'write' as const, 'list' as const] },
        { root: ownKnowledge, capabilities: ['read' as const, 'write' as const, 'list' as const] },
      ],
      denyRoots: [
        ...hardDenyRoots(dataDir),
        path.join(ownKnowledge, 'knowledge', '.meta.json'),
        path.join(ownKnowledge, '.paboot-space.json'),
      ],
      allowRoots: [ownKnowledge],
      unrestrictedRoots: [ownKnowledge],
    };

    // Allowed: writing a markdown doc inside own knowledge root.
    expect(
      resolvePathAccess({
        policy,
        cwd: wsDir,
        requestedPath: path.join(ownKnowledge, 'knowledge', 'backend', 'auth.md'),
        capability: 'write',
      }).path,
    ).toBe(path.join(fs.realpathSync(ownKnowledge), 'knowledge', 'backend', 'auth.md'));

    // Denied: daemon-owned metadata inside own knowledge root.
    expect(() =>
      resolvePathAccess({
        policy,
        cwd: wsDir,
        requestedPath: path.join(ownKnowledge, 'knowledge', '.meta.json'),
        capability: 'write',
      }),
    ).toThrow(/denied/);
    expect(() =>
      resolvePathAccess({
        policy,
        cwd: wsDir,
        requestedPath: path.join(ownKnowledge, '.paboot-space.json'),
        capability: 'write',
      }),
    ).toThrow(/denied/);

    // Denied: sibling workspace knowledge root.
    expect(() =>
      resolvePathAccess({
        policy,
        cwd: wsDir,
        requestedPath: path.join(otherKnowledge, 'WORKSPACE.md'),
        capability: 'write',
      }),
    ).toThrow(/denied/);
  });

  it('syncs newly shipped template docs on startup for bound reusable workspaces without resurrecting deleted docs', async () => {
    const source = tmpRoot('tpl-boot-sync-src-');
    const dataDir = tmpRoot('tpl-boot-sync-data-');
    const repo = tmpRoot('tpl-boot-sync-repo-');
    writeReusableTemplate(source, 'fullstack', '1.0.0', '# Fullstack\n\nv1\n');

    const db = openDb();
    const knowledge = createKnowledgeStore(dataDir, (id) => {
      const ws = db.workspaces.getWorkspace(id);
      return ws ? { builtinKey: ws.builtin_key, path: ws.path } : undefined;
    });
    const defsV1 = loadSpaceDefinitions([path.join(source, 'spaces')]);
    const spacesV1 = new SpaceRegistry(defsV1);
    const base = await startApi({ db, dataDir, knowledge, spaces: spacesV1 });

    const createdRes = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Bound Repo', path: repo, templateKey: 'fullstack' }),
    });
    expect(createdRes.status).toBe(201);
    const wsId = ((await createdRes.json()) as { workspace: { id: string } }).workspace.id;
    const knRoot = knowledge.root(wsId);

    // User deletes a previously seeded convention doc.
    fs.rmSync(path.join(knRoot, 'conventions', 'api.md'));

    // Template ships a brand-new doc in v1.1.0.
    fs.writeFileSync(
      path.join(source, 'spaces', 'fullstack', 'content', 'conventions', 'knowledge-usage.md'),
      '# 知识库读写规范\n\n新规范内容\n',
    );
    const defsV2 = loadSpaceDefinitions([path.join(source, 'spaces')]);
    ensureBuiltinSpaces(db, defsV2, { dataDir, knowledge });

    // New doc is automatically added, while user-deleted doc stays deleted.
    expect(fs.existsSync(path.join(knRoot, 'conventions', 'knowledge-usage.md'))).toBe(true);
    expect(fs.existsSync(path.join(knRoot, 'conventions', 'api.md'))).toBe(false);
  });
});
