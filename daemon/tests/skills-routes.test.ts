import type { AddressInfo } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { registerSkillRoutes } from '../src/routes/skills';
import type {
  RuntimeSkillsResponse,
  SkillDto,
  SkillDetailDto,
  SkillsResponse,
} from '../src/types/api';

const tempDirs: string[] = [];
const servers: import('node:http').Server[] = [];

function tempDir(prefix: string): string {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
        }),
    ),
  );
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function startApi() {
  const db = new Db(':memory:');
  const dataDir = tempDir('paboot-skills-api-');
  const workspace = db.workspaces.createWorkspace({ name: 'demo', path: tempDir('paboot-skills-ws-') });
  const homes = {
    claude: tempDir('paboot-home-claude-'),
    codex: tempDir('paboot-home-codex-'),
    dsh: tempDir('paboot-home-dsh-'),
    antigravity: tempDir('paboot-home-antigravity-'),
  };
  const ctx = { db, config: { dataDir, runtimeHomes: homes } } as unknown as AppContext;
  const app = express();
  app.use(express.json());
  registerSkillRoutes(app, ctx);
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const request = (method: string, url: string, body?: unknown) =>
    fetch(`${base}${url}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const uploadZip = (url: string, bytes: Uint8Array) =>
    fetch(`${base}${url}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/zip' },
      body: bytes,
    });
  return { db, workspace, homes, request, uploadZip };
}

describe('skill routes', () => {
  it('manages global user skills', async () => {
    const h = await startApi();
    const put = await h.request('PUT', '/api/skills/release', {
      name: 'Release',
      description: 'Release helper',
      body: 'do the thing',
    });
    expect(put.status).toBe(200);
    const detail = (await put.json()) as { skill: SkillDetailDto };
    expect(detail.skill.scope).toBe('user');
    expect(detail.skill.workspaceId).toBeNull();

    const list = (await (await h.request('GET', '/api/skills')).json()) as SkillsResponse;
    expect(list.skills.map((skill: SkillDto) => skill.id)).toEqual(['release']);

    const one = (await (await h.request('GET', '/api/skills/release')).json()) as {
      skill: SkillDetailDto;
    };
    expect(one.skill.body).toContain('do the thing');

    // Saving links the skill into every runtime's user skill root.
    for (const home of [h.homes.claude, h.homes.codex, h.homes.dsh, h.homes.antigravity]) {
      expect(fs.lstatSync(path.join(home, 'skills', 'release')).isSymbolicLink()).toBe(true);
    }

    expect((await h.request('DELETE', '/api/skills/release')).status).toBe(200);
    expect((await h.request('GET', '/api/skills/release')).status).toBe(404);
    for (const home of [h.homes.claude, h.homes.codex, h.homes.dsh, h.homes.antigravity]) {
      expect(fs.existsSync(path.join(home, 'skills', 'release'))).toBe(false);
    }
  });

  it('manages workspace-scoped skills under the workspace path', async () => {
    const h = await startApi();
    const put = await h.request('PUT', `/api/workspaces/${h.workspace.id}/skills/local`, {
      description: 'workspace helper',
      body: 'local body',
    });
    expect(put.status).toBe(200);
    const detail = (await put.json()) as { skill: SkillDetailDto };
    expect(detail.skill.scope).toBe('workspace');
    expect(detail.skill.workspaceId).toBe(h.workspace.id);
    expect(
      fs.existsSync(path.join(h.workspace.path, '.paboot', 'skills', 'local', 'SKILL.md')),
    ).toBe(true);
    for (const dir of ['.claude', '.codex', '.dsh', '.agents']) {
      expect(
        fs.lstatSync(path.join(h.workspace.path, dir, 'skills', 'local')).isSymbolicLink(),
      ).toBe(true);
    }

    // Global list must not see workspace skills.
    const global = (await (await h.request('GET', '/api/skills')).json()) as SkillsResponse;
    expect(global.skills).toEqual([]);
  });

  it('404s on an unknown workspace', async () => {
    const h = await startApi();
    expect((await h.request('GET', '/api/workspaces/nope/skills')).status).toBe(404);
  });

  it('never creates runtime links from a GET', async () => {
    const h = await startApi();
    await h.request('PUT', '/api/skills/release', { description: 'x', body: 'y' });
    const link = path.join(h.homes.claude, 'skills', 'release');
    fs.rmSync(link, { force: true });

    await h.request('GET', '/api/skills');
    await h.request('GET', '/api/runtime-skills');
    expect(fs.existsSync(link)).toBe(false);
  });

  it('lists runtime-discovered skills and deletes only unmanaged ones', async () => {
    const h = await startApi();
    await h.request('PUT', '/api/skills/release', {
      description: 'managed',
      body: 'body',
    });

    // A skill installed by another tool (real directory, not paboot's link).
    const foreign = path.join(h.homes.claude, 'skills', 'foreign');
    fs.mkdirSync(foreign, { recursive: true });
    fs.writeFileSync(
      path.join(foreign, 'SKILL.md'),
      '---\nname: foreign\ndescription: installed elsewhere\n---\nbody\n',
    );

    const list = (await (await h.request('GET', '/api/runtime-skills')).json()) as RuntimeSkillsResponse;
    const managed = list.skills.filter((skill) => skill.id === 'release');
    expect(managed).toHaveLength(4);
    expect(managed.every((skill) => skill.managedByPaboot)).toBe(true);
    expect(list.skills.find((skill) => skill.id === 'foreign')?.managedByPaboot).toBe(false);

    expect((await h.request('DELETE', '/api/runtime-skills/claude/release')).status).toBe(409);
    expect((await h.request('DELETE', '/api/runtime-skills/claude/foreign')).status).toBe(200);
    expect(fs.existsSync(foreign)).toBe(false);
  });

  it('imports a skill zip and links it to the runtimes', async () => {
    const h = await startApi();
    const bytes = zipSync({
      'demo-skill/SKILL.md': strToU8('---\nname: demo\ndescription: from zip\n---\nbody\n'),
      'demo-skill/scripts/a.sh': strToU8('echo hi\n'),
    });

    const imported = await h.uploadZip('/api/skills/import?overwrite=1', bytes);
    expect(imported.status).toBe(201);
    const detail = (await imported.json()) as { skill: SkillDetailDto };
    expect(detail.skill.id).toBe('demo-skill');

    const list = (await (await h.request('GET', '/api/skills')).json()) as SkillsResponse;
    expect(list.skills.map((skill) => skill.id)).toContain('demo-skill');
    for (const home of [h.homes.claude, h.homes.codex, h.homes.dsh, h.homes.antigravity]) {
      expect(fs.lstatSync(path.join(home, 'skills', 'demo-skill')).isSymbolicLink()).toBe(true);
    }

    const duplicate = await h.uploadZip('/api/skills/import', bytes);
    expect(duplicate.status).toBe(409);
  });

  it('imports into a workspace scope', async () => {
    const h = await startApi();
    const bytes = zipSync({
      'SKILL.md': strToU8('---\nname: local\ndescription: local zip\n---\nbody\n'),
    });
    const imported = await h.uploadZip(
      `/api/workspaces/${h.workspace.id}/skills/import?id=local`,
      bytes,
    );
    expect(imported.status).toBe(201);

    const runtime = (await (
      await h.request('GET', `/api/workspaces/${h.workspace.id}/runtime-skills`)
    ).json()) as RuntimeSkillsResponse;
    expect(runtime.skills.filter((skill) => skill.id === 'local')).toHaveLength(4);
    expect(
      (await h.request('DELETE', `/api/workspaces/${h.workspace.id}/runtime-skills/dsh/local`))
        .status,
    ).toBe(409);
    expect(
      (
        await h.request(
          'DELETE',
          `/api/workspaces/${h.workspace.id}/runtime-skills/antigravity/local`,
        )
      ).status,
    ).toBe(409);
  });

  it('updates the runtimes a skill is linked into', async () => {
    const h = await startApi();
    await h.request('PUT', '/api/skills/release', { description: 'release', body: 'body' });

    const set = await h.request('PUT', '/api/skills/release/runtimes', {
      runtimes: ['claude', 'antigravity'],
    });
    expect(set.status).toBe(200);
    expect(((await set.json()) as { runtimes: string[] }).runtimes).toEqual([
      'claude',
      'antigravity',
    ]);

    const list = (await (await h.request('GET', '/api/skills')).json()) as SkillsResponse;
    expect(list.skills[0]?.runtimes).toEqual(['claude', 'antigravity']);
    expect(fs.existsSync(path.join(h.homes.claude, 'skills', 'release'))).toBe(true);
    expect(fs.existsSync(path.join(h.homes.codex, 'skills', 'release'))).toBe(false);
    expect(fs.existsSync(path.join(h.homes.dsh, 'skills', 'release'))).toBe(false);
    expect(fs.existsSync(path.join(h.homes.antigravity, 'skills', 'release'))).toBe(true);

    const cleared = await h.request('PUT', '/api/skills/release/runtimes', { runtimes: [] });
    expect(cleared.status).toBe(200);
    expect(fs.existsSync(path.join(h.homes.claude, 'skills', 'release'))).toBe(false);
    expect(fs.existsSync(path.join(h.homes.antigravity, 'skills', 'release'))).toBe(false);
  });

  it('rejects an unknown runtime name instead of clearing every link', async () => {
    const h = await startApi();
    await h.request('PUT', '/api/skills/release', { description: 'release', body: 'body' });

    const res = await h.request('PUT', '/api/skills/release/runtimes', { runtimes: ['gpt'] });
    expect(res.status).toBe(400);
    expect(fs.existsSync(path.join(h.homes.claude, 'skills', 'release'))).toBe(true);
  });
});
