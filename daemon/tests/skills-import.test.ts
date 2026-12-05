import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { importSkillZip } from '../src/skills/import';
import { getSkill, SkillError, type SkillScope } from '../src/skills/service';
import { readSkillRuntimes, writeSkillRuntimes } from '../src/skills/sync-targets';

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function userScope(): SkillScope {
  return { kind: 'user', dataDir: tempDir('paboot-skills-zip-') };
}

function zip(files: Record<string, string>): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, content] of Object.entries(files)) entries[name] = strToU8(content);
  return zipSync(entries);
}

const skillMd = (description = 'from zip') =>
  `---\nname: demo-skill\ndescription: ${description}\n---\n\n# Steps\n`;

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('skill zip import', () => {
  it('imports a wrapped skill directory and keeps extra files', () => {
    const scope = userScope();
    const saved = importSkillZip({
      scope,
      bytes: zip({
        'demo-skill/SKILL.md': skillMd(),
        'demo-skill/scripts/run.sh': 'echo hi\n',
        '__MACOSX/._SKILL.md': 'junk',
      }),
    });

    expect(saved.id).toBe('demo-skill');
    expect(saved.description).toBe('from zip');
    const dir = path.join((scope as { dataDir: string }).dataDir, 'skills', 'demo-skill');
    expect(fs.existsSync(path.join(dir, 'scripts', 'run.sh'))).toBe(true);
    expect(fs.existsSync(path.join(dir, '__MACOSX'))).toBe(false);
  });

  it('ignores directory entries that standard zip tools emit', () => {
    const scope = userScope();
    const saved = importSkillZip({
      scope,
      bytes: zip({
        'demo-skill/': '',
        'demo-skill/assets/': '',
        'demo-skill/assets/guide.md': '# Guide\n',
        'demo-skill/SKILL.md': skillMd('with dirs'),
      }),
    });
    expect(saved.id).toBe('demo-skill');
    const dir = path.join((scope as { dataDir: string }).dataDir, 'skills', 'demo-skill');
    expect(fs.statSync(path.join(dir, 'assets')).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'assets', 'guide.md'), 'utf8')).toContain('Guide');
  });

  it('imports a GitHub-style nested skill and strips the wrapper prefix', () => {
    const scope = userScope();
    const saved = importSkillZip({
      scope,
      bytes: zip({
        'repo-main/README.md': 'repo docs',
        'repo-main/skills/nested/SKILL.md': skillMd('nested'),
        'repo-main/skills/nested/references/a.md': 'ref',
      }),
    });
    expect(saved.id).toBe('nested');
    const dir = path.join((scope as { dataDir: string }).dataDir, 'skills', 'nested');
    expect(fs.existsSync(path.join(dir, 'references', 'a.md'))).toBe(true);
    expect(fs.existsSync(path.join(dir, 'README.md'))).toBe(false);
  });

  it('imports a root SKILL.md with an explicit id', () => {
    const scope = userScope();
    const saved = importSkillZip({
      scope,
      id: 'custom-id',
      bytes: zip({ 'SKILL.md': skillMd('root zip') }),
    });
    expect(saved.id).toBe('custom-id');
    expect(getSkill(scope, 'custom-id')?.description).toBe('root zip');
  });

  it('refuses to overwrite unless asked, then replaces', () => {
    const scope = userScope();
    importSkillZip({ scope, bytes: zip({ 'demo-skill/SKILL.md': skillMd('one') }) });
    expect(() =>
      importSkillZip({ scope, bytes: zip({ 'demo-skill/SKILL.md': skillMd('two') }) }),
    ).toThrow(SkillError);

    const saved = importSkillZip({
      scope,
      overwrite: true,
      bytes: zip({ 'demo-skill/SKILL.md': skillMd('two') }),
    });
    expect(saved.description).toBe('two');
  });

  it('keeps the runtime sync choice across an overwrite import', () => {
    const scope = userScope();
    const first = importSkillZip({
      scope,
      bytes: zip({ 'demo-skill/SKILL.md': skillMd('one') }),
    });
    writeSkillRuntimes(scope, first.id, ['claude']);

    importSkillZip({
      scope,
      overwrite: true,
      bytes: zip({ 'demo-skill/SKILL.md': skillMd('two') }),
    });

    expect(readSkillRuntimes(scope, first.id)).toEqual(['claude']);
  });

  it('rejects ambiguous archives and unsafe paths', () => {
    const scope = userScope();
    expect(() =>
      importSkillZip({
        scope,
        bytes: zip({
          'a/SKILL.md': skillMd(),
          'b/SKILL.md': skillMd(),
        }),
      }),
    ).toThrow(/exactly one/);

    const escaped = importSkillZip({
      scope,
      id: 'safe',
      bytes: zip({
        'SKILL.md': skillMd(),
        '../../evil.txt': 'nope',
      }),
    });
    expect(escaped.id).toBe('safe');
    expect(fs.existsSync(path.join((scope as { dataDir: string }).dataDir, '..', '..', 'evil.txt'))).toBe(
      false,
    );
  });

  it('requires frontmatter with a description', () => {
    const scope = userScope();
    expect(() =>
      importSkillZip({ scope, id: 'bad', bytes: zip({ 'SKILL.md': 'no frontmatter' }) }),
    ).toThrow(/frontmatter/);
  });
});
