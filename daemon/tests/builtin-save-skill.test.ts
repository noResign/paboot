import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createSaveSkillTool } from '../src/runtimes/builtin/index';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix = 'paboot-save-skill-'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function setup(options: { allowUserScope?: boolean } = {}) {
  const workspacePath = tempDir('paboot-save-ws-');
  const dataDir = tempDir('paboot-save-data-');
  const homes = {
    claude: tempDir('paboot-save-claude-'),
    codex: tempDir('paboot-save-codex-'),
    dsh: tempDir('paboot-save-dsh-'),
    antigravity: tempDir('paboot-save-antigravity-'),
  };
  const tool = createSaveSkillTool({
    workspacePath,
    dataDir,
    runtimeHomes: homes,
    ...(options.allowUserScope === undefined ? {} : { allowUserScope: options.allowUserScope }),
  });
  return { tool, workspacePath, dataDir, homes };
}

const context = { callId: 'call-1' } as never;

describe('builtin save_skill tool', () => {
  it('writes a workspace skill and links all runtime mirrors', () => {
    const { tool, workspacePath } = setup();
    const result = tool.call(
      { id: 'release', description: 'Release helper', body: 'Do the release.' },
      context,
    );

    expect(result.isError).toBe(false);
    expect(result.content).toContain('release');
    const skillMd = path.join(workspacePath, '.paboot', 'skills', 'release', 'SKILL.md');
    const raw = fs.readFileSync(skillMd, 'utf8');
    expect(raw).toContain('description: Release helper');
    expect(raw).toContain('Do the release.');
    for (const dir of ['.claude', '.codex', '.dsh', '.agents']) {
      expect(
        fs.lstatSync(path.join(workspacePath, dir, 'skills', 'release')).isSymbolicLink(),
      ).toBe(true);
    }
  });

  it('refuses the shared user scope unless allowed', () => {
    const { tool } = setup({ allowUserScope: false });
    expect(() =>
      tool.call(
        { id: 'shared', scope: 'user', description: 'Shared', body: 'body' },
        context,
      ),
    ).toThrow(/user skill scope is disabled/);
  });

  it('writes the user scope under the data dir when allowed', () => {
    const { tool, dataDir } = setup({ allowUserScope: true });
    const result = tool.call(
      { id: 'shared', scope: 'user', description: 'Shared', body: 'body' },
      context,
    );
    expect(result.isError).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'skills', 'shared', 'SKILL.md'))).toBe(true);
  });

  it('rejects an invalid skill id', () => {
    const { tool } = setup();
    expect(() =>
      tool.call({ id: 'not allowed', description: 'x', body: 'y' }, context),
    ).toThrow(/must match/);
  });
});
