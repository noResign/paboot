import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySkill, syncScope, unapplySkill } from '../src/skills/apply';
import { deleteSkill, upsertSkill, type SkillScope } from '../src/skills/service';
import { readSkillRuntimes, writeSkillRuntimes } from '../src/skills/sync-targets';

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function homes() {
  return {
    claude: tempDir('paboot-home-claude-'),
    codex: tempDir('paboot-home-codex-'),
    dsh: tempDir('paboot-home-dsh-'),
  };
}

function targets(base: ReturnType<typeof homes>): string[] {
  return [base.claude, base.codex, base.dsh].map((home) => path.join(home, 'skills'));
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('skill runtime links', () => {
  it('links a global skill into all three runtime skill roots', () => {
    const scope: SkillScope = { kind: 'user', dataDir: tempDir('paboot-skills-apply-') };
    const h = homes();
    const saved = upsertSkill(scope, 'release', { description: 'release', body: 'body' });
    const result = applySkill(scope, saved.id, h);

    expect(result.warnings).toEqual([]);
    expect(result.applied.sort()).toEqual(['claude', 'codex', 'dsh']);
    for (const dir of targets(h)) {
      expect(fs.lstatSync(path.join(dir, 'release')).isSymbolicLink()).toBe(true);
    }

    unapplySkill(scope, saved.id, h);
    for (const dir of targets(h)) {
      expect(fs.existsSync(path.join(dir, 'release'))).toBe(false);
    }
  });

  it('writes workspace skills under the workspace .claude/.codex/.dsh dirs', () => {
    const workspacePath = tempDir('paboot-skills-apply-ws-');
    const scope: SkillScope = { kind: 'workspace', workspacePath };
    const h = homes();
    const saved = upsertSkill(scope, 'local', { description: 'local', body: 'body' });
    applySkill(scope, saved.id, h);

    for (const dir of ['.claude', '.codex', '.dsh']) {
      expect(
        fs.lstatSync(path.join(workspacePath, dir, 'skills', 'local')).isSymbolicLink(),
      ).toBe(true);
    }
  });

  it('never overwrites an unmanaged skill directory with the same id', () => {
    const scope: SkillScope = { kind: 'user', dataDir: tempDir('paboot-skills-apply-') };
    const h = homes();
    const clash = path.join(h.claude, 'skills', 'release');
    fs.mkdirSync(clash, { recursive: true });
    fs.writeFileSync(path.join(clash, 'SKILL.md'), 'user owned');

    const saved = upsertSkill(scope, 'release', { description: 'release', body: 'body' });
    const result = applySkill(scope, saved.id, h);

    expect(result.warnings.join('\n')).toMatch(/not managed by paboot/);
    expect(fs.lstatSync(clash).isSymbolicLink()).toBe(false);
    expect(fs.readFileSync(path.join(clash, 'SKILL.md'), 'utf8')).toBe('user owned');
  });

  it('links only the selected runtimes and removes deselected links', () => {
    const scope: SkillScope = { kind: 'user', dataDir: tempDir('paboot-skills-apply-') };
    const h = homes();
    const saved = upsertSkill(scope, 'picked', { description: 'picked', body: 'body' });

    writeSkillRuntimes(scope, saved.id, ['claude', 'dsh']);
    expect(readSkillRuntimes(scope, saved.id)).toEqual(['claude', 'dsh']);
    applySkill(scope, saved.id, h);
    expect(fs.existsSync(path.join(h.claude, 'skills', 'picked'))).toBe(true);
    expect(fs.existsSync(path.join(h.codex, 'skills', 'picked'))).toBe(false);
    expect(fs.existsSync(path.join(h.dsh, 'skills', 'picked'))).toBe(true);

    writeSkillRuntimes(scope, saved.id, []);
    applySkill(scope, saved.id, h);
    for (const dir of targets(h)) {
      expect(fs.existsSync(path.join(dir, 'picked'))).toBe(false);
    }
  });

  it('refuses to write sync targets through a symlinked skill dir', () => {
    const dataDir = tempDir('paboot-skills-apply-');
    const scope: SkillScope = { kind: 'user', dataDir };
    const outside = tempDir('paboot-skills-outside-');
    const root = path.join(dataDir, 'skills');
    fs.mkdirSync(root, { recursive: true });
    fs.symlinkSync(outside, path.join(root, 'evil'), 'dir');

    expect(() => writeSkillRuntimes(scope, 'evil', ['claude'])).toThrow(/symlink/);
    expect(fs.existsSync(path.join(outside, '.runtime-sync.json'))).toBe(false);
  });

  it('syncScope does not re-link a deselected runtime', () => {
    const scope: SkillScope = { kind: 'user', dataDir: tempDir('paboot-skills-apply-') };
    const h = homes();
    const saved = upsertSkill(scope, 'quiet', { description: 'quiet', body: 'body' });
    applySkill(scope, saved.id, h);
    writeSkillRuntimes(scope, saved.id, ['codex']);

    syncScope(scope, h);
    expect(fs.existsSync(path.join(h.claude, 'skills', 'quiet'))).toBe(false);
    expect(fs.existsSync(path.join(h.codex, 'skills', 'quiet'))).toBe(true);
    expect(fs.existsSync(path.join(h.dsh, 'skills', 'quiet'))).toBe(false);
  });

  it('prunes links whose source was removed outside the API', () => {
    const scope: SkillScope = { kind: 'user', dataDir: tempDir('paboot-skills-apply-') };
    const h = homes();
    const saved = upsertSkill(scope, 'stale', { description: 'stale', body: 'body' });
    applySkill(scope, saved.id, h);
    deleteSkill(scope, saved.id); // link left behind on purpose

    syncScope(scope, h);
    for (const dir of targets(h)) {
      expect(fs.existsSync(path.join(dir, 'stale'))).toBe(false);
    }
  });
});
