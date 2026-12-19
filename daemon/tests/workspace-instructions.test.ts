import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { PermissionManager } from '../src/permissions/permissions';
import { registerWorkspaceRoutes } from '../src/routes/workspaces';
import { RunNotifier } from '../src/runs/run-notifier';
import { SessionNotifier } from '../src/runs/session-notifier';
import {
  MAX_INSTRUCTION_BYTES,
  readWorkspaceInstructions,
  writeWorkspaceInstructions,
} from '../src/workspaces/instructions';
import { WorkspaceValidationError } from '../src/workspaces/workspace-service';

const tempDirs: string[] = [];
const servers: import('node:http').Server[] = [];
const dbs: Db[] = [];

function tempDir(prefix = 'paboot-ws-inst-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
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
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function startApi() {
  const workspacePath = tempDir();
  const db = new Db(':memory:');
  dbs.push(db);
  const workspace = db.workspaces.createWorkspace({
    name: 'demo',
    path: workspacePath,
  });

  const ctx = {
    db,
    permissions: new PermissionManager(db),
    notifier: new RunNotifier(),
    sessionNotifier: new SessionNotifier(),
    runtimes: new Map(),
    defaultRuntimeId: 'claude',
  } as unknown as AppContext;

  const app = express();
  app.use(express.json());
  registerWorkspaceRoutes(app, ctx);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { workspace, workspacePath, base: `http://127.0.0.1:${port}` };
}

describe('workspace instructions service', () => {
  it('returns empty state when neither CLAUDE.md nor AGENTS.md exists, and ignores singular AGENT.md', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'AGENT.md'), '# legacy singular file\n', 'utf8');

    const dto = readWorkspaceInstructions(dir);
    expect(dto).toEqual({
      files: [],
      source: null,
      content: '',
      updatedAt: null,
      diverged: false,
    });
  });

  it('reads CLAUDE.md first, falls back to AGENTS.md when CLAUDE.md is blank, and flags divergence', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Agents intro\n', 'utf8');

    expect(readWorkspaceInstructions(dir)).toMatchObject({
      files: ['AGENTS.md'],
      source: 'AGENTS.md',
      content: '# Agents intro\n',
      diverged: false,
    });

    // Blank CLAUDE.md falls back to non-empty AGENTS.md
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '   \n', 'utf8');
    expect(readWorkspaceInstructions(dir)).toMatchObject({
      files: ['CLAUDE.md', 'AGENTS.md'],
      source: 'AGENTS.md',
      content: '# Agents intro\n',
      diverged: true,
    });

    // Non-empty CLAUDE.md takes precedence
    fs.writeFileSync(path.join(dir, 'CLAUDE.md'), '# Claude intro\n', 'utf8');
    expect(readWorkspaceInstructions(dir)).toMatchObject({
      files: ['CLAUDE.md', 'AGENTS.md'],
      source: 'CLAUDE.md',
      content: '# Claude intro\n',
      diverged: true,
    });
  });

  it('writes identical content to both CLAUDE.md and AGENTS.md without touching AGENT.md', () => {
    const dir = tempDir();
    const content = '# Demo Workspace\n\nBuild with pnpm.\n';

    const saved = writeWorkspaceInstructions(dir, content);
    expect(saved).toMatchObject({
      files: ['CLAUDE.md', 'AGENTS.md'],
      source: 'CLAUDE.md',
      content,
      diverged: false,
    });
    expect(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')).toBe(content);
    expect(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')).toBe(content);
    expect(fs.existsSync(path.join(dir, 'AGENT.md'))).toBe(false);
  });

  it('rejects escaping symlinks, directories, non-strings, and oversized payloads', () => {
    const dir = tempDir();
    const outsideDir = tempDir('paboot-ws-outside-');
    const outsideFile = path.join(outsideDir, 'secret.md');
    fs.writeFileSync(outsideFile, 'secret', 'utf8');
    fs.symlinkSync(outsideFile, path.join(dir, 'AGENTS.md'));

    // Read ignores escaping symlink
    expect(readWorkspaceInstructions(dir).files).toEqual([]);

    // Write refuses escaping symlink without modifying CLAUDE.md or outsideFile
    expect(() => writeWorkspaceInstructions(dir, '# hello')).toThrowError(WorkspaceValidationError);
    expect(fs.existsSync(path.join(dir, 'CLAUDE.md'))).toBe(false);
    expect(fs.readFileSync(outsideFile, 'utf8')).toBe('secret');

    // Directory collision refused
    const dir2 = tempDir();
    fs.mkdirSync(path.join(dir2, 'CLAUDE.md'));
    expect(() => writeWorkspaceInstructions(dir2, '# hello')).toThrowError(WorkspaceValidationError);

    // Non-string and oversized content refused
    const dir3 = tempDir();
    expect(() => writeWorkspaceInstructions(dir3, 123)).toThrowError(WorkspaceValidationError);
    expect(() => writeWorkspaceInstructions(dir3, 'a'.repeat(MAX_INSTRUCTION_BYTES + 1))).toThrowError(
      WorkspaceValidationError,
    );
  });
});

describe('workspace instructions HTTP routes', () => {
  it('supports GET and PUT /api/workspaces/:id/instructions and returns 404 for unknown workspace', async () => {
    const { workspace, workspacePath, base } = await startApi();

    const missing = await fetch(`${base}/api/workspaces/does-not-exist/instructions`);
    expect(missing.status).toBe(404);

    const initialRes = await fetch(`${base}/api/workspaces/${workspace.id}/instructions`);
    expect(initialRes.status).toBe(200);
    expect(await initialRes.json()).toEqual({
      files: [],
      source: null,
      content: '',
      updatedAt: null,
      diverged: false,
      backing: 'repo',
    });

    const putRes = await fetch(`${base}/api/workspaces/${workspace.id}/instructions`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: '# Workspace Overview\n\nRules here.\n' }),
    });
    expect(putRes.status).toBe(200);
    const saved = await putRes.json();
    expect(saved).toMatchObject({
      files: ['CLAUDE.md', 'AGENTS.md'],
      source: 'CLAUDE.md',
      content: '# Workspace Overview\n\nRules here.\n',
      diverged: false,
      backing: 'repo',
    });
    expect(fs.readFileSync(path.join(workspacePath, 'CLAUDE.md'), 'utf8')).toBe(
      '# Workspace Overview\n\nRules here.\n',
    );
    expect(fs.readFileSync(path.join(workspacePath, 'AGENTS.md'), 'utf8')).toBe(
      '# Workspace Overview\n\nRules here.\n',
    );
  });
});
