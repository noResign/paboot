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
import { BUNDLED_SPACES_DIR, extraSpaceDirs } from '../src/spaces/bundled';
import { loadSpaceCapabilities, SpaceCapabilityRegistry } from '../src/spaces/capabilities';
import { ensureBuiltinSpaces } from '../src/spaces/ensure';
import { loadSpaceDefinitions } from '../src/spaces/load';
import { SpaceRegistry } from '../src/spaces/registry';
import { spaceRunEnv } from '../src/spaces/run-env';
import {
  findRealRepoInstructionFile,
  hasRealRepoInstructions,
  SPACE_INSTRUCTION_STUB_PREFIX,
} from '../src/spaces/seed';
import {
  collectKnowledgeContextBlocks,
  collectSharedRunContextBlocks,
} from '../src/context/semantic';
import { collectSpaceToolServers, spaceCapabilityContext } from '../src/runs/space-context';
import { spawnExecutable } from '../src/platform/executable';
import { perRunToolServers } from '../src/mcp/injection';
import { isRoleAllowed } from '../src/http/auth';
import { hardDenyRoots } from '../src/runtimes/builtin/security/deny-roots';
import { resolvePathAccess } from '../src/runtimes/builtin/security/path-policy';
import { applyWorkspaceTemplate } from '../src/spaces/apply';
import type { Registry } from '../src/runtimes/registry';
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
      permissionCeiling: 'readOnly',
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
      permissionCeiling: 'readOnly',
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
  knowledge?: KnowledgeStore;
  spaces?: SpaceRegistry;
  spaceCapabilities?: SpaceCapabilityRegistry;
}): Promise<string> {
  const ctx = {
    db: input.db,
    knowledge: input.knowledge,
    spaces: input.spaces,
    spaceCapabilities: input.spaceCapabilities,
    config: {
      permissionMode: 'auto',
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
  input.spaceCapabilities?.registerAllRoutes(app, ctx);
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

    expect(listAgents(db, bodyA.workspace.id).filter((a) => a.systemRole !== 'space_manager')).toHaveLength(2);
    expect(listAgents(db, bodyB.workspace.id).filter((a) => a.systemRole !== 'space_manager')).toHaveLength(2);
    expect(listAgents(db, bodyA.workspace.id).some((a) => a.systemRole === 'space_manager')).toBe(true);
    expect(listAgents(db, bodyB.workspace.id).some((a) => a.systemRole === 'space_manager')).toBe(true);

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

    // Managed container workspaces materialize template skills into external runtime dirs:
    // Claude / Codex / DSH use symlinks; Antigravity uses a managed real-directory copy
    // because `agy acp` ignores workspace symlinks pointing outside the workspace root.
    for (const dotDir of ['.claude', '.codex', '.dsh']) {
      const linked = path.join(created.workspace.path, dotDir, 'skills', 'spec-review');
      expect(fs.lstatSync(linked).isSymbolicLink()).toBe(true);
    }
    const agySkill = path.join(created.workspace.path, '.agents', 'skills', 'spec-review');
    expect(fs.lstatSync(agySkill).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(agySkill).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(agySkill, 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(agySkill, '.paboot-managed.json'))).toBe(true);

    const runtimeSkillsRes = await fetch(`${base}/api/workspaces/${created.workspace.id}/runtime-skills`);
    const runtimeSkillsBody = (await runtimeSkillsRes.json()) as {
      skills: Array<{ runtime: string; id: string; symlink: boolean; managedByPaboot: boolean }>;
    };
    const specEntries = runtimeSkillsBody.skills.filter((s) => s.id === 'spec-review');
    expect(specEntries).toHaveLength(4);
    expect(specEntries.every((s) => s.managedByPaboot)).toBe(true);
    expect(specEntries.find((s) => s.runtime === 'antigravity')?.symlink).toBe(false);

    // Managed copy cannot be deleted via runtime-skills endpoint (409).
    const delAgyManaged = await fetch(
      `${base}/api/workspaces/${created.workspace.id}/runtime-skills/antigravity/spec-review`,
      { method: 'DELETE' },
    );
    expect(delAgyManaged.status).toBe(409);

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
    const inst = (await instRes.json()) as { content: string; backing?: string };
    expect(inst.backing).toBe('workspace_doc');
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
    const templateBots = () => listAgents(db, wsId).filter((a) => a.systemRole !== 'space_manager');
    expect(templateBots()).toHaveLength(2);

    // User modifies one bot and deletes the other.
    const [arch, rev] = templateBots();
    updateAgent(db, db.workspaces.getWorkspace(wsId)!, arch!.id, { name: '首席架构师' });
    removeAgent(db, rev!.id);
    expect(templateBots()).toHaveLength(1);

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
    expect(templateBots()).toHaveLength(1);
    expect(templateBots()[0]?.name).toBe('首席架构师');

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
    expect(templateBots()).toHaveLength(2);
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
    expect(templateBots()).toHaveLength(2);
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

    // The runnable drop-in example under daemon/examples/custom-space/spaces/ must stay valid too.
    const exampleSpacesDir = path.resolve(BUNDLED_SPACES_DIR, '..', 'examples', 'custom-space', 'spaces');
    const exampleDefs = loadSpaceDefinitions([exampleSpacesDir]);
    expect(exampleDefs.map((d) => d.key)).toEqual(['custom-demo']);
    const exampleRegistry = new SpaceRegistry(exampleDefs);
    expect(exampleRegistry.toWorkspaceTemplateMeta('custom-demo')).toMatchObject({
      key: 'custom-demo',
      hasSkills: true,
      hasMcp: true,
      botCount: 1,
    });
    expect(exampleRegistry.toWorkspaceTemplateMeta('custom-demo')?.ui?.navItems).toEqual([
      expect.objectContaining({ id: 'board', viewKey: 'custom-demo-board' }),
    ]);
  });

  it('auto-loads capability.mjs from custom-demo example space and mounts its routes & context', async () => {
    const exampleSpacesDir = path.resolve(BUNDLED_SPACES_DIR, '..', 'examples', 'custom-space', 'spaces');
    const exampleDefs = loadSpaceDefinitions([exampleSpacesDir]);
    const capRegistry = new SpaceCapabilityRegistry();
    const loadedIds = await loadSpaceCapabilities(exampleDefs, capRegistry);
    expect(loadedIds).toEqual(['custom-demo-board']);

    const dataDir = tmpRoot('example-cap-data-');
    const repo = tmpRoot('example-cap-repo-');
    const db = openDb();
    const ws = db.workspaces.createWorkspace({ name: 'Demo', path: repo });
    db.workspaces.setWorkspaceTemplate(ws.id, 'custom-demo', '1.0.0');
    const wsRow = db.workspaces.getWorkspace(ws.id)!;
    const session = db.sessions.createSession({
      id: 'sess-example-cap',
      runtime: 'builtin',
      workspaceId: ws.id,
      permissionMode: 'auto',
      cwd: repo,
    });

    const app = express();
    app.use(express.json());
    const ctx = {
      config: { dataDir, host: '127.0.0.1', port: 3000, tls: false, serverToken: 'tok' },
      db,
      spaceCapabilities: capRegistry,
    } as unknown as AppContext;
    capRegistry.registerAllRoutes(app, ctx);

    const server = app.listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const listRes = await fetch(`${base}/api/spaces/custom-demo/workspaces/${ws.id}/items`);
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { items: Array<{ id: string }> };
    expect(listBody.items.map((item) => item.id)).toEqual(['ITEM-101', 'ITEM-102']);

    const blocks = collectSharedRunContextBlocks(ctx, { session, workspace: wsRow });
    expect(blocks.map((b) => b.source)).toContain('space:custom-demo-board');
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

  it('loads ui.navItems, space mcpServers, custom space dirs, and isolates SpaceCapabilityRegistry by spaceKey', () => {
    const customRoot = tmpRoot('tpl-ext-custom-');
    const dataDir = tmpRoot('tpl-ext-data-');
    const corpDir = path.join(customRoot, 'corp-dev');
    fs.mkdirSync(path.join(corpDir, 'content'), { recursive: true });
    fs.mkdirSync(path.join(corpDir, 'mcp'), { recursive: true });
    fs.writeFileSync(path.join(corpDir, 'content', 'WORKSPACE.md'), '# Corp Dev\n');
    fs.writeFileSync(path.join(corpDir, 'mcp', 'req-server.js'), '// stub mcp server\n');
    fs.writeFileSync(
      path.join(corpDir, 'space.json'),
      JSON.stringify({
        schemaVersion: 1,
        key: 'corp-dev',
        name: '企业研发空间',
        mode: 'reusable',
        family: 'dev',
        version: '1.0.0',
        mcpServers: [
          { name: 'corp_reqs', transport: 'stdio', command: 'node', args: ['./mcp/req-server.js'] },
          { name: 'corp_portal', transport: 'http', url: 'https://internal.example.com/mcp' },
        ],
        ui: {
          navItems: [
            { id: 'release', label: '发布', icon: 'zap', order: 20, viewKey: 'corp-release' },
            { id: 'requirements', label: '需求', icon: 'file', order: 10, viewKey: 'corp-requirements' },
          ],
        },
      }),
    );

    const extra = extraSpaceDirs(dataDir, { PABOOT_EXTRA_SPACES_DIRS: customRoot });
    expect(extra).toEqual([customRoot, path.join(dataDir, 'custom-spaces')]);

    const defs = loadSpaceDefinitions(extra);
    expect(defs).toHaveLength(1);
    const registry = new SpaceRegistry(defs);
    const meta = registry.toWorkspaceTemplateMeta('corp-dev');
    expect(meta?.hasMcp).toBe(true);
    expect(meta?.ui?.navItems?.map((item) => item.id)).toEqual(['requirements', 'release']);

    const mcpSpecs = registry.mcpServersFor('corp-dev', { PABOOT_WORKSPACE_ID: 'ws-1' });
    expect(mcpSpecs).toHaveLength(2);
    expect(mcpSpecs[0]).toMatchObject({
      name: 'corp_reqs',
      transport: 'stdio',
      command: 'node',
      args: [path.join(fs.realpathSync(corpDir), 'mcp', 'req-server.js')],
    });

    // Reject reserved `paboot_` MCP server name or escaping relative script path.
    const badRoot = tmpRoot('tpl-ext-bad-');
    const badDir = path.join(badRoot, 'bad-space');
    fs.mkdirSync(path.join(badDir, 'content'), { recursive: true });
    fs.writeFileSync(path.join(badDir, 'content', 'WORKSPACE.md'), '# Bad\n');
    fs.writeFileSync(
      path.join(badDir, 'space.json'),
      JSON.stringify({
        schemaVersion: 1,
        key: 'bad-space',
        name: 'Bad',
        mode: 'reusable',
        family: 'dev',
        version: '1.0.0',
        mcpServers: [{ name: 'paboot_hijack', transport: 'http', url: 'https://example.com' }],
      }),
    );
    expect(loadSpaceDefinitions([badRoot])).toEqual([]);

    // SpaceCapabilityRegistry scopes both MCP tools and semantic context blocks by templateKey.
    const capabilities = new SpaceCapabilityRegistry();
    capabilities.register({
      id: 'corp-requirements',
      spaceKeys: ['corp-dev'],
      toolServers: () => [
        { name: 'corp_cap_tool', transport: 'http', url: 'https://internal.example.com/cap', headers: {} },
      ],
      contextBlocks: ({ workspace }) => [
        {
          source: 'space:corp-requirements',
          kind: 'requirements',
          scope: 'workspace',
          content: `## 企业需求指针 (${workspace.id})`,
          stability: 'dynamic',
          trust: 'workspace',
          priority: 12,
        },
      ],
    });

    const db = openDb();
    const repoA = tmpRoot('cap-repo-a-');
    const repoB = tmpRoot('cap-repo-b-');
    const wsCorp = db.workspaces.createWorkspace({ name: 'Corp', path: repoA });
    db.workspaces.setWorkspaceTemplate(wsCorp.id, 'corp-dev', '1.0.0');
    const wsCorpRow = db.workspaces.getWorkspace(wsCorp.id)!;
    const wsPlain = db.workspaces.createWorkspace({ name: 'Plain', path: repoB });
    const session = db.sessions.createSession({
      id: 'sess-cap-1',
      runtime: 'builtin',
      workspaceId: wsCorp.id,
      permissionMode: 'auto',
      cwd: repoA,
    });

    const ctx = {
      config: { dataDir, host: '127.0.0.1', port: 3000, tls: false, serverToken: 'tok' },
      db,
      spaces: registry,
      spaceCapabilities: capabilities,
    } as unknown as AppContext;

    const corpBlocks = collectSharedRunContextBlocks(ctx, { session, workspace: wsCorpRow });
    expect(corpBlocks.map((b) => b.source)).toContain('space:corp-requirements');
    const plainBlocks = collectSharedRunContextBlocks(ctx, { session, workspace: wsPlain });
    expect(plainBlocks.map((b) => b.source)).not.toContain('space:corp-requirements');

    const corpTools = perRunToolServers(ctx, 'run-1', 'claude', session.id, {
      spaceServers: [
        ...mcpSpecs,
        ...capabilities.collectToolServers({
          ctx,
          runId: 'run-1',
          runtime: 'claude',
          sessionId: session.id,
          workspace: wsCorpRow,
          templateKey: 'corp-dev',
        }),
      ],
    });
    expect(corpTools.map((s) => s.name)).toEqual(['corp_reqs', 'corp_portal', 'corp_cap_tool']);
    expect(
      capabilities.collectToolServers({
        ctx,
        runId: 'run-2',
        runtime: 'claude',
        sessionId: session.id,
        workspace: wsPlain,
        templateKey: null,
      }),
    ).toEqual([]);
  });

  it('skips redundant WORKSPACE.md when repo already has CLAUDE.md and reports repo backing', async () => {
    const source = tmpRoot('tpl-claude-src-');
    const dataDir = tmpRoot('tpl-claude-data-');
    writeReusableTemplate(source, 'fullstack', '1.0.0', '# Fullstack Template\n\nDefault rules\n');

    const db = openDb();
    const knowledge = createKnowledgeStore(dataDir, (id) => {
      const ws = db.workspaces.getWorkspace(id);
      return ws ? { builtinKey: ws.builtin_key, path: ws.path } : undefined;
    });
    const spaces = new SpaceRegistry(loadSpaceDefinitions([path.join(source, 'spaces')]));
    const base = await startApi({ db, dataDir, knowledge, spaces });

    const repoBlank = tmpRoot('repo-with-claude-blank-');
    fs.writeFileSync(path.join(repoBlank, 'CLAUDE.md'), '# My Repo\n\nRepo-owned instructions.\n');
    const blankRes = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Blank Repo', path: repoBlank }),
    });
    expect(blankRes.status).toBe(201);
    const blankId = ((await blankRes.json()) as { workspace: { id: string } }).workspace.id;
    expect(fs.existsSync(path.join(knowledge.root(blankId), 'WORKSPACE.md'))).toBe(false);

    const blankInstRes = await fetch(`${base}/api/workspaces/${blankId}/instructions`);
    expect(blankInstRes.status).toBe(200);
    expect(await blankInstRes.json()).toMatchObject({
      source: 'CLAUDE.md',
      content: '# My Repo\n\nRepo-owned instructions.\n',
      backing: 'repo',
    });

    const repoTemplated = tmpRoot('repo-with-claude-tpl-');
    fs.writeFileSync(path.join(repoTemplated, 'CLAUDE.md'), '# App Repo\n\nExisting CLAUDE.md.\n');
    const tplRes = await fetch(`${base}/api/workspaces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Templated Repo', path: repoTemplated, templateKey: 'fullstack' }),
    });
    expect(tplRes.status).toBe(201);
    const tplBody = (await tplRes.json()) as {
      workspace: { id: string };
      seededDocs: string[];
      seededBots: string[];
    };
    expect(tplBody.seededBots).toEqual(['architect', 'reviewer']);
    expect(tplBody.seededDocs).not.toContain('WORKSPACE.md');
    expect(tplBody.seededDocs).toContain('conventions/api.md');
    expect(fs.existsSync(path.join(knowledge.root(tplBody.workspace.id), 'WORKSPACE.md'))).toBe(false);
    expect(fs.existsSync(path.join(knowledge.root(tplBody.workspace.id), 'conventions', 'api.md'))).toBe(true);

    const tplInstRes = await fetch(`${base}/api/workspaces/${tplBody.workspace.id}/instructions`);
    expect(tplInstRes.status).toBe(200);
    expect(await tplInstRes.json()).toMatchObject({
      source: 'CLAUDE.md',
      content: '# App Repo\n\nExisting CLAUDE.md.\n',
      backing: 'repo',
    });

    // External runtimes get a lightweight repo pointer block when WORKSPACE.md is skipped;
    // builtin already loads CLAUDE.md/AGENTS.md via ProjectDocsContextSource.
    const tplWsRow = db.workspaces.getWorkspace(tplBody.workspace.id)!;
    const fakeCtx = { knowledge } as unknown as AppContext;
    const extSession = db.sessions.createSession({
      id: 'sess-repo-ptr-ext',
      runtime: 'antigravity',
      workspaceId: tplWsRow.id,
      permissionMode: 'auto',
      cwd: repoTemplated,
    });
    const extBlocks = collectKnowledgeContextBlocks(fakeCtx, extSession, tplWsRow);
    expect(extBlocks?.blocks.map((b) => b.source)).toContain('workspace:repo-instructions');
    expect(
      extBlocks?.blocks.find((b) => b.source === 'workspace:repo-instructions')?.content,
    ).toContain(path.join(repoTemplated, 'CLAUDE.md'));

    const builtinSession = db.sessions.createSession({
      id: 'sess-repo-ptr-builtin',
      runtime: 'builtin',
      workspaceId: tplWsRow.id,
      permissionMode: 'auto',
      cwd: repoTemplated,
    });
    const builtinBlocks = collectKnowledgeContextBlocks(fakeCtx, builtinSession, tplWsRow);
    expect(builtinBlocks?.blocks.map((b) => b.source) ?? []).not.toContain('workspace:repo-instructions');

    // A stub CLAUDE.md paired with a real AGENTS.md still counts as real repo instructions.
    const mixedRepo = tmpRoot('repo-stub-plus-agents-');
    fs.writeFileSync(path.join(mixedRepo, 'CLAUDE.md'), `${SPACE_INSTRUCTION_STUB_PREFIX}../ws/WORKSPACE.md\`；需要时请读取该文件。\n`);
    fs.writeFileSync(path.join(mixedRepo, 'AGENTS.md'), '# Real Agents Guide\n\nUse pnpm.\n');
    expect(hasRealRepoInstructions(mixedRepo)).toBe(true);
    const mixedWs = db.workspaces.createWorkspace({ name: 'Mixed', path: mixedRepo, isManagedCwd: true });
    const mixedInstRes = await fetch(`${base}/api/workspaces/${mixedWs.id}/instructions`);
    expect(mixedInstRes.status).toBe(200);
    expect(await mixedInstRes.json()).toMatchObject({
      source: 'AGENTS.md',
      content: '# Real Agents Guide\n\nUse pnpm.\n',
      backing: 'repo',
    });
  });

  it('enforces /api/ prefix on capability routes and skips builtin spaceCapabilityContext prelude', async () => {
    const dataDir = tmpRoot('cap-guard-data-');
    const repo = tmpRoot('cap-guard-repo-');
    const db = openDb();
    const ws = db.workspaces.createWorkspace({ name: 'Guarded', path: repo });
    db.workspaces.setWorkspaceTemplate(ws.id, 'custom-demo', '1.0.0');
    const wsRow = db.workspaces.getWorkspace(ws.id)!;

    let contextCalls = 0;
    const capabilities = new SpaceCapabilityRegistry();
    capabilities.register({
      id: 'guarded-cap',
      spaceKeys: ['custom-demo'],
      registerRoutes(app) {
        app.get('/public-leak', (_req, res) => {
          res.json({ leaked: true });
        });
        app.use((_req, _res, next) => next());
        app.route('/unauthed-route').get((_req, res) => {
          res.json({ leaked: true });
        });
        app.get('/api/custom/guarded-ok', (_req, res) => {
          res.json({ ok: true });
        });
      },
      contextBlocks() {
        contextCalls += 1;
        return [
          {
            source: 'space:guarded-cap',
            kind: 'workspace',
            scope: 'workspace',
            content: '## Guarded Context\n- pointer',
            stability: 'dynamic',
            trust: 'workspace',
            priority: 10,
          },
        ];
      },
    });

    const base = await startApi({ db, dataDir, spaceCapabilities: capabilities });
    expect((await fetch(`${base}/public-leak`)).status).toBe(404);
    expect((await fetch(`${base}/unauthed-route`)).status).toBe(404);
    const okRes = await fetch(`${base}/api/custom/guarded-ok`);
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ ok: true });

    const ctx = { spaceCapabilities: capabilities } as unknown as AppContext;
    const builtinSess = db.sessions.createSession({
      id: 'sess-guard-builtin',
      runtime: 'builtin',
      workspaceId: wsRow.id,
      permissionMode: 'auto',
      cwd: repo,
    });
    expect(spaceCapabilityContext(ctx, builtinSess, wsRow)).toBeNull();
    expect(contextCalls).toBe(0);

    const claudeSess = db.sessions.createSession({
      id: 'sess-guard-claude',
      runtime: 'claude',
      workspaceId: wsRow.id,
      permissionMode: 'auto',
      cwd: repo,
    });
    const claudePrelude = spaceCapabilityContext(ctx, claudeSess, wsRow);
    expect(claudePrelude?.prefix).toContain('Guarded Context');
    expect(contextCalls).toBe(1);
  });

  it('rejects non-integer navItem order, probes oversized instruction files by 2KB head, and isolates duplicate capability ids', async () => {
    // 1) Non-integer navItem.order is rejected so mobile Int? DTOs never fail to decode.
    const badNavRoot = tmpRoot('nav-float-');
    const badSpaceDir = path.join(badNavRoot, 'bad-nav');
    fs.mkdirSync(badSpaceDir, { recursive: true });
    fs.writeFileSync(
      path.join(badSpaceDir, 'space.json'),
      JSON.stringify({
        schemaVersion: 1,
        key: 'bad-nav',
        name: 'Bad Nav',
        mode: 'reusable',
        family: 'dev',
        version: '1.0.0',
        ui: {
          navItems: [{ id: 'board', label: 'Board', viewKey: 'board', order: 10.5 }],
        },
      }),
    );
    expect(loadSpaceDefinitions([badNavRoot])).toEqual([]);

    // 2) Stub CLAUDE.md + oversized (>256KB) AGENTS.md resolves to AGENTS.md via 2KB head read.
    const hugeRepo = tmpRoot('repo-huge-agents-');
    fs.writeFileSync(
      path.join(hugeRepo, 'CLAUDE.md'),
      `${SPACE_INSTRUCTION_STUB_PREFIX}../ws/WORKSPACE.md\`；需要时请读取该文件。\n`,
    );
    fs.writeFileSync(
      path.join(hugeRepo, 'AGENTS.md'),
      `# Huge Agents Guide\n\n${'x'.repeat(300 * 1024)}\n`,
    );
    expect(findRealRepoInstructionFile(hugeRepo)).toBe('AGENTS.md');
    expect(hasRealRepoInstructions(hugeRepo)).toBe(true);

    // 3) One duplicate capability module id skips only itself, still registering sibling modules.
    const capRoot = tmpRoot('cap-dup-');
    const capSpaceDir = path.join(capRoot, 'multi-cap');
    fs.mkdirSync(capSpaceDir, { recursive: true });
    fs.writeFileSync(
      path.join(capSpaceDir, 'space.json'),
      JSON.stringify({
        schemaVersion: 1,
        key: 'multi-cap',
        name: 'Multi Cap',
        mode: 'reusable',
        family: 'dev',
        version: '1.0.0',
      }),
    );
    fs.writeFileSync(
      path.join(capSpaceDir, 'capability.mjs'),
      `export default [
        { id: 'dup-id' },
        { id: 'sibling-ok' },
      ];\n`,
    );
    const defs = loadSpaceDefinitions([capRoot]);
    const capReg = new SpaceCapabilityRegistry();
    capReg.register({ id: 'dup-id', spaceKeys: ['other'] });
    const loadedIds = await loadSpaceCapabilities(defs, capReg);
    expect(loadedIds).toEqual(['sibling-ok']);
    expect(capReg.list().map((m) => m.id)).toEqual(['dup-id', 'sibling-ok']);
  });

  it('inherits curated PATH/HOME env for space stdio MCP servers without leaking daemon secrets', async () => {
    const prevToken = process.env['PABOOT_TOKEN'];
    const prevSecret = process.env['ANTHROPIC_API_KEY'];
    process.env['PABOOT_TOKEN'] = 'top-secret-daemon-token';
    process.env['ANTHROPIC_API_KEY'] = 'sk-ant-should-not-leak';
    try {
      const exampleDir = path.resolve(BUNDLED_SPACES_DIR, '../examples/custom-space/spaces');
      const registry = new SpaceRegistry(loadSpaceDefinitions([exampleDir]));
      const db = openDb();
      const dataDir = tmpRoot('mcp-env-data-');
      const repo = tmpRoot('mcp-env-repo-');
      const ws = db.workspaces.createWorkspace({ name: 'Demo', path: repo });
      db.workspaces.setWorkspaceTemplate(ws.id, 'custom-demo', '1.0.0');
      const wsRow = db.workspaces.getWorkspace(ws.id)!;

      const capabilities = new SpaceCapabilityRegistry();
      capabilities.register({
        id: 'dyn-mcp',
        spaceKeys: ['custom-demo'],
        toolServers: () => [
          {
            name: 'dyn_node',
            transport: 'stdio',
            command: 'node',
            args: ['-e', 'process.stdout.write("ok")'],
            env: { CUSTOM_FLAG: '1' },
          },
        ],
      });

      const ctx = {
        config: { dataDir },
        spaces: registry,
        spaceCapabilities: capabilities,
      } as unknown as AppContext;

      const specs = collectSpaceToolServers(ctx, {
        runId: 'run-mcp-env',
        runtime: 'builtin',
        sessionId: 'sess-mcp-env',
        workspace: wsRow,
      });

      const board = specs.find((s) => s.name === 'custom_board');
      const dyn = specs.find((s) => s.name === 'dyn_node');
      expect(board?.transport).toBe('stdio');
      expect(dyn?.transport).toBe('stdio');
      if (board?.transport === 'stdio' && dyn?.transport === 'stdio') {
        expect(board.env['PATH'] || board.env['Path']).toBeTruthy();
        expect(board.env['PABOOT_WORKSPACE_ID']).toBe(wsRow.id);
        expect(board.env['PABOOT_DAEMON_URL']).toBeUndefined();
        expect(board.env['PABOOT_TOKEN']).toBeUndefined();
        expect(board.env['ANTHROPIC_API_KEY']).toBeUndefined();

        expect(dyn.env['PATH'] || dyn.env['Path']).toBeTruthy();
        expect(dyn.env['CUSTOM_FLAG']).toBe('1');
        expect(dyn.env['PABOOT_TOKEN']).toBeUndefined();

        // Actually spawn `node` with the exact env built for Builtin stdio MCP.
        const child = spawnExecutable(dyn.command, dyn.args, {
          env: dyn.env,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const stdout = await new Promise<string>((resolve, reject) => {
          let out = '';
          child.stdout?.on('data', (chunk: Buffer) => {
            out += chunk.toString('utf8');
          });
          child.on('error', reject);
          child.on('close', (code) => {
            if (code === 0) resolve(out);
            else reject(new Error(`exit ${code}`));
          });
        });
        expect(stdout).toBe('ok');
      }
    } finally {
      if (prevToken === undefined) delete process.env['PABOOT_TOKEN'];
      else process.env['PABOOT_TOKEN'] = prevToken;
      if (prevSecret === undefined) delete process.env['ANTHROPIC_API_KEY'];
      else process.env['ANTHROPIC_API_KEY'] = prevSecret;
    }
  });

  it('hardens custom-spaces deny roots, deeper metadata read denies, capability router guards, and role policy', async () => {
    const dataDir = tmpRoot('sec-hardening-data-');
    const wsDir = tmpRoot('sec-hardening-ws-');
    const ownKnowledge = path.join(dataDir, 'workspaces', 'ws-sec');
    const customSpacesDir = path.join(dataDir, 'custom-spaces');
    fs.mkdirSync(path.join(ownKnowledge, 'knowledge'), { recursive: true });
    fs.mkdirSync(customSpacesDir, { recursive: true });
    fs.writeFileSync(path.join(ownKnowledge, 'WORKSPACE.md'), '# Space\n');
    fs.writeFileSync(path.join(ownKnowledge, 'knowledge', '.meta.json'), '{}');
    fs.writeFileSync(path.join(ownKnowledge, '.paboot-space.json'), '{}');
    fs.writeFileSync(path.join(customSpacesDir, 'secret.mjs'), 'export default {};');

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

    // Reading custom-spaces is denied.
    expect(() =>
      resolvePathAccess({
        policy,
        cwd: wsDir,
        requestedPath: path.join(customSpacesDir, 'secret.mjs'),
        capability: 'read',
      }),
    ).toThrow(/denied/);

    // Reading own WORKSPACE.md succeeds, while deeper metadata files are still denied on read.
    expect(
      resolvePathAccess({
        policy,
        cwd: wsDir,
        requestedPath: path.join(ownKnowledge, 'WORKSPACE.md'),
        capability: 'read',
      }).path,
    ).toBe(fs.realpathSync(path.join(ownKnowledge, 'WORKSPACE.md')));

    for (const metaPath of [
      path.join(ownKnowledge, 'knowledge', '.meta.json'),
      path.join(ownKnowledge, '.paboot-space.json'),
    ]) {
      expect(() =>
        resolvePathAccess({
          policy,
          cwd: wsDir,
          requestedPath: metaPath,
          capability: 'read',
        }),
      ).toThrow(/denied/);
    }

    // Capability router hides `_router` and blocks reserved `/api/internal/*` and `/api/system/*`.
    let sawRawRouter = false;
    const capReg = new SpaceCapabilityRegistry();
    capReg.register({
      id: 'sec-cap',
      spaceKeys: ['custom-demo'],
      registerRoutes(app) {
        sawRawRouter = Boolean((app as unknown as { _router?: unknown })._router);
        app.get('/api/internal/hijack', (_req, res) => res.json({ bad: true }));
        app.get('/api/system/shutdown', (_req, res) => res.json({ bad: true }));
        app.get('/api/spaces/custom-demo/ok', (_req, res) => res.json({ ok: true }));
      },
    });
    const db = openDb();
    const base = await startApi({ db, dataDir, spaceCapabilities: capReg });
    expect(sawRawRouter).toBe(false);
    expect((await fetch(`${base}/api/internal/hijack`)).status).toBe(404);
    expect((await fetch(`${base}/api/system/shutdown`)).status).toBe(404);
    expect((await fetch(`${base}/api/spaces/custom-demo/ok`)).status).toBe(200);

    // Agent role is denied GET on `/api/spaces/*`, while operator is allowed.
    expect(isRoleAllowed('agent', 'GET', '/api/spaces/custom-demo/ok')).toBe(false);
    expect(isRoleAllowed('operator', 'GET', '/api/spaces/custom-demo/ok')).toBe(true);
  });

  it('resolves template Bot backends accurately, re-adopts demoted singletons, and honors effective runtime', () => {
    const dataDir = tmpRoot('lifecycle-data-');
    const repoDir = tmpRoot('lifecycle-repo-');
    const db = openDb();
    const knowledge = createKnowledgeStore(dataDir, (id) => {
      const ws = db.workspaces.getWorkspace(id);
      return ws ? { builtinKey: ws.builtin_key, path: ws.path } : undefined;
    });

    // 1) resolveBotBackend keeps `builtin` preference when only `claude` was probed available,
    //    and falls back to `builtin` when `claude` was probed unavailable.
    const wsA = db.workspaces.createWorkspace({ name: 'RepoA', path: repoDir });
    const mockDef: SpaceDefinition = {
      key: 'probe-tpl',
      name: 'Probe',
      mode: 'reusable',
      order: 10,
      family: 'dev',
      version: '1.0.0',
      cwd: { kind: 'managed', path: '' },
      holdDefault: false,
      bots: [
        {
          key: 'arch',
          name: '架构师',
          summary: 's',
          instructions: 'i',
          preferredBackends: ['builtin', 'claude'],
        },
        {
          key: 'eng',
          name: '工程师',
          summary: 's',
          instructions: 'i',
          preferredBackends: ['claude', 'codex', 'builtin'],
        },
      ],
    };

    const claudeOnlyRegistry = {
      list: () => [{ id: 'claude' }, { id: 'builtin' }, { id: 'codex' }],
      detection: (id: string) => (id === 'claude' ? { available: true } : undefined),
    } as unknown as Registry;

    applyWorkspaceTemplate({
      db,
      knowledge,
      registry: claudeOnlyRegistry,
      definition: mockDef,
      workspace: wsA,
    });
    const botsA = listAgents(db, wsA.id);
    expect(botsA.find((b) => b.templateBotKey === 'probe-tpl:arch')?.kind).toBe('builtin');
    expect(botsA.find((b) => b.templateBotKey === 'probe-tpl:eng')?.runtime).toBe('claude');

    const repoDir2 = tmpRoot('lifecycle-repo2-');
    const wsB = db.workspaces.createWorkspace({ name: 'RepoB', path: repoDir2 });
    const claudeUnavailableRegistry = {
      list: () => [{ id: 'claude' }, { id: 'builtin' }, { id: 'codex' }],
      detection: (id: string) => (id === 'claude' ? { available: false } : undefined),
    } as unknown as Registry;

    applyWorkspaceTemplate({
      db,
      knowledge,
      registry: claudeUnavailableRegistry,
      definition: mockDef,
      workspace: wsB,
    });
    const botsB = listAgents(db, wsB.id);
    expect(botsB.find((b) => b.templateBotKey === 'probe-tpl:eng')?.kind).toBe('builtin');

    // 2) Demoted singleton space re-adopts cleanly by path on next ensureBuiltinSpaces.
    const singletonDef: SpaceDefinition = {
      key: 'ops-home',
      name: '运维空间',
      mode: 'singleton',
      order: 5,
      family: 'dev',
      version: '1.0.0',
      cwd: { kind: 'managed', path: 'spaces/ops-home/workspace' },
      holdDefault: false,
    };
    const first = ensureBuiltinSpaces(db, [singletonDef], { dataDir, knowledge });
    expect(first).toHaveLength(1);
    const opsId = first[0]!.workspace.id;
    // Simulate temporary removal/demotion.
    ensureBuiltinSpaces(db, [], { dataDir, knowledge });
    expect(db.workspaces.getWorkspace(opsId)?.builtin_key).toBeNull();
    // Restoring the definition re-adopts the existing row instead of failing UNIQUE(path).
    const restored = ensureBuiltinSpaces(db, [singletonDef], { dataDir, knowledge });
    expect(restored).toHaveLength(1);
    expect(restored[0]!.workspace.id).toBe(opsId);
    expect(restored[0]!.workspace.builtin_key).toBe('ops-home');

    // 3) Multi-Bot effective runtime: builtin session running a claude Bot gets external prelude.
    const capReg = new SpaceCapabilityRegistry();
    capReg.register({
      id: 'multi-rt-cap',
      spaceKeys: ['probe-tpl'],
      contextBlocks: () => [
        {
          source: 'space:multi-rt',
          kind: 'other',
          scope: 'workspace',
          content: '## Space Pointer\n- item',
          stability: 'dynamic',
          trust: 'workspace',
          priority: 10,
        },
      ],
    });
    const wsRow = db.workspaces.getWorkspace(wsA.id)!;
    const builtinLeaderSess = db.sessions.createSession({
      id: 'sess-multi-rt',
      runtime: 'builtin',
      workspaceId: wsRow.id,
      permissionMode: 'auto',
      cwd: repoDir,
    });
    const fakeCtx = { spaceCapabilities: capReg } as unknown as AppContext;
    expect(spaceCapabilityContext(fakeCtx, builtinLeaderSess, wsRow, 'builtin')).toBeNull();
    const claudeMemberPrelude = spaceCapabilityContext(fakeCtx, builtinLeaderSess, wsRow, 'claude');
    expect(claudeMemberPrelude?.prefix).toContain('Space Pointer');
  });

  it('rejects invalid space MCP env/headers and invalid dynamic capability MCP servers', () => {
    const badMcpRoot = tmpRoot('bad-mcp-');
    const badSpace = path.join(badMcpRoot, 'bad-env');
    fs.mkdirSync(badSpace, { recursive: true });
    fs.writeFileSync(
      path.join(badSpace, 'space.json'),
      JSON.stringify({
        schemaVersion: 1,
        key: 'bad-env',
        name: 'Bad Env',
        mode: 'reusable',
        family: 'dev',
        version: '1.0.0',
        mcpServers: [
          { name: 'srv', transport: 'stdio', command: 'node', env: { PABOOT_TOKEN: 'override' } },
        ],
      }),
    );
    expect(loadSpaceDefinitions([badMcpRoot])).toEqual([]);

    const db = openDb();
    const dataDir = tmpRoot('dyn-mcp-data-');
    const repo = tmpRoot('dyn-mcp-repo-');
    const ws = db.workspaces.createWorkspace({ name: 'Dyn', path: repo });
    db.workspaces.setWorkspaceTemplate(ws.id, 'custom-demo', '1.0.0');
    const wsRow = db.workspaces.getWorkspace(ws.id)!;

    const capabilities = new SpaceCapabilityRegistry();
    capabilities.register({
      id: 'bad-dyn',
      spaceKeys: ['custom-demo'],
      toolServers: () => [
        { name: 'paboot_hijack', transport: 'stdio', command: 'node', args: [], env: {} },
        { name: 'bad_env', transport: 'stdio', command: 'node', args: [], env: { PABOOT_TOKEN: 'stolen' } },
        { name: 'bad_hdr', transport: 'http', url: 'https://example.com/mcp', headers: { X: 'a\r\nb' } },
        { name: 'good_srv', transport: 'http', url: 'https://example.com/mcp', headers: { 'X-Test': '1' } },
      ],
    });
    const ctx = {
      config: { dataDir },
      spaceCapabilities: capabilities,
    } as unknown as AppContext;

    const specs = collectSpaceToolServers(ctx, {
      runId: 'run-bad-dyn',
      runtime: 'claude',
      sessionId: 'sess-bad-dyn',
      workspace: wsRow,
    });
    expect(specs.map((s) => s.name)).toEqual(['good_srv']);
  });
});
