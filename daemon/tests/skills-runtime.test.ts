import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySkill, type RuntimeHomes } from '../src/skills/apply';
import {
  deleteRuntimeSkill,
  listRuntimeSkills,
} from '../src/skills/runtime-scan';
import { SkillError, upsertSkill, type SkillScope } from '../src/skills/service';

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function homes(): RuntimeHomes {
  return {
    claude: tempDir('paboot-home-claude-'),
    codex: tempDir('paboot-home-codex-'),
    dsh: tempDir('paboot-home-dsh-'),
    antigravity: tempDir('paboot-home-antigravity-'),
  };
}

function writeSkill(dir: string, id: string, description: string): void {
  fs.mkdirSync(path.join(dir, id), { recursive: true });
  fs.writeFileSync(
    path.join(dir, id, 'SKILL.md'),
    `---\nname: ${id}\ndescription: ${description}\n---\nbody\n`,
    'utf8',
  );
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('runtime skill scan', () => {
  it('lists paboot links, real user skills, and flat DSH files', () => {
    const scope: SkillScope = { kind: 'user', dataDir: tempDir('paboot-skills-scan-') };
    const h = homes();
    const saved = upsertSkill(scope, 'linked', { description: 'paboot skill', body: 'body' });
    applySkill(scope, saved.id, h);

    writeSkill(path.join(h.claude, 'skills'), 'user-owned', 'installed by another tool');
    fs.mkdirSync(path.join(h.dsh, 'skills'), { recursive: true });
    fs.writeFileSync(
      path.join(h.dsh, 'skills', 'flat.md'),
      '---\nname: flat\ndescription: flat skill\n---\nbody\n',
      'utf8',
    );
    fs.mkdirSync(path.join(h.codex, 'skills', '.system'), { recursive: true });

    const skills = listRuntimeSkills(scope, h);
    const byKey = new Map(skills.map((skill) => [`${skill.runtime}:${skill.id}`, skill]));

    expect(byKey.get('claude:linked')?.managedByPaboot).toBe(true);
    expect(byKey.get('claude:linked')?.symlink).toBe(true);
    expect(byKey.get('antigravity:linked')?.managedByPaboot).toBe(true);
    expect(byKey.get('antigravity:linked')?.symlink).toBe(true);
    expect(byKey.get('claude:user-owned')?.managedByPaboot).toBe(false);
    expect(byKey.get('dsh:flat')?.layout).toBe('file');
    expect(skills.some((skill) => skill.id.startsWith('.'))).toBe(false);
  });

  it('deletes real skills but refuses paboot-managed links', () => {
    const scope: SkillScope = { kind: 'user', dataDir: tempDir('paboot-skills-scan-') };
    const h = homes();
    writeSkill(path.join(h.claude, 'skills'), 'user-owned', 'other tool');
    deleteRuntimeSkill(scope, h, 'claude', 'user-owned');
    expect(fs.existsSync(path.join(h.claude, 'skills', 'user-owned'))).toBe(false);

    const saved = upsertSkill(scope, 'linked', { description: 'paboot skill', body: 'body' });
    applySkill(scope, saved.id, h);
    expect(() => deleteRuntimeSkill(scope, h, 'claude', 'linked')).toThrow(SkillError);
    expect(fs.existsSync(path.join(h.claude, 'skills', 'linked'))).toBe(true);

    expect(() => deleteRuntimeSkill(scope, h, 'claude', 'missing')).toThrow(/not found/);
  });

  it('removes a flat file without touching its siblings', () => {
    const scope: SkillScope = { kind: 'workspace', workspacePath: tempDir('paboot-skills-ws-') };
    const h = homes();
    const dir = path.join(scope.workspacePath, '.codex', 'skills');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'flat.md'), '---\nname: flat\ndescription: x\n---\nbody\n');
    deleteRuntimeSkill(scope, h, 'codex', 'flat');
    expect(fs.existsSync(path.join(dir, 'flat.md'))).toBe(false);
    expect(fs.existsSync(dir)).toBe(true);
  });
});
