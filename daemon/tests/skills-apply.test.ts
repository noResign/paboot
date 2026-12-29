import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { applySkill, syncScope, syncTemplateSkills, unapplySkill } from '../src/skills/apply';
import { MANAGED_COPY_MARKER, readManagedCopyMarker } from '../src/skills/managed-copy';
import { deleteRuntimeSkill, listRuntimeSkills } from '../src/skills/runtime-scan';
import { deleteSkill, SkillError, upsertSkill, type SkillScope } from '../src/skills/service';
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
    antigravity: tempDir('paboot-home-antigravity-'),
  };
}

function targets(base: ReturnType<typeof homes>): string[] {
  return [base.claude, base.codex, base.dsh, base.antigravity].map((home) =>
    path.join(home, 'skills'),
  );
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('skill runtime links', () => {
  it('links a global skill into all four runtime skill roots', () => {
    const scope: SkillScope = { kind: 'user', dataDir: tempDir('paboot-skills-apply-') };
    const h = homes();
    const saved = upsertSkill(scope, 'release', { description: 'release', body: 'body' });
    const result = applySkill(scope, saved.id, h);

    expect(result.warnings).toEqual([]);
    expect(result.applied.sort()).toEqual(['antigravity', 'claude', 'codex', 'dsh']);
    for (const dir of targets(h)) {
      expect(fs.lstatSync(path.join(dir, 'release')).isSymbolicLink()).toBe(true);
    }

    unapplySkill(scope, saved.id, h);
    for (const dir of targets(h)) {
      expect(fs.existsSync(path.join(dir, 'release'))).toBe(false);
    }
  });

  it('writes workspace skills under the workspace .claude/.codex/.dsh/.agents dirs', () => {
    const workspacePath = tempDir('paboot-skills-apply-ws-');
    const scope: SkillScope = { kind: 'workspace', workspacePath };
    const h = homes();
    const saved = upsertSkill(scope, 'local', { description: 'local', body: 'body' });
    applySkill(scope, saved.id, h);

    for (const dir of ['.claude', '.codex', '.dsh', '.agents']) {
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

    writeSkillRuntimes(scope, saved.id, ['claude', 'dsh', 'antigravity']);
    expect(readSkillRuntimes(scope, saved.id)).toEqual(['claude', 'dsh', 'antigravity']);
    applySkill(scope, saved.id, h);
    expect(fs.existsSync(path.join(h.claude, 'skills', 'picked'))).toBe(true);
    expect(fs.existsSync(path.join(h.codex, 'skills', 'picked'))).toBe(false);
    expect(fs.existsSync(path.join(h.dsh, 'skills', 'picked'))).toBe(true);
    expect(fs.existsSync(path.join(h.antigravity, 'skills', 'picked'))).toBe(true);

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
    expect(fs.existsSync(path.join(h.antigravity, 'skills', 'quiet'))).toBe(false);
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

describe('Antigravity template skill managed copy', () => {
  function writeTemplateSkill(templateRoot: string, id: string, body: string, extraFile?: string): string {
    const dir = path.join(templateRoot, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      `---\nname: ${id}\ndescription: Template ${id}\n---\n${body}\n`,
      'utf8',
    );
    if (extraFile) {
      fs.mkdirSync(path.join(dir, 'references'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'references', 'guide.md'), extraFile, 'utf8');
    }
    return dir;
  }

  it('materializes managed copy, migrates legacy symlink, updates on change, and cleans up on unbind', () => {
    const workspacePath = tempDir('paboot-agy-ws-');
    const templateRoot = tempDir('paboot-agy-tpl-');
    const h = homes();
    const srcDir = writeTemplateSkill(templateRoot, 'dewu-search', 'v1 body', 'ref v1');

    // Simulate a legacy symlink in .agents/skills pointing at the template.
    const agyLink = path.join(workspacePath, '.agents', 'skills', 'dewu-search');
    fs.mkdirSync(path.dirname(agyLink), { recursive: true });
    fs.symlinkSync(srcDir, agyLink, 'dir');

    // Sync migrates the legacy symlink to a managed real-directory copy.
    syncTemplateSkills({
      workspacePath,
      templateSkillsDir: templateRoot,
      knownTemplateRoots: [templateRoot],
      homes: h,
    });
    expect(fs.lstatSync(agyLink).isSymbolicLink()).toBe(false);
    expect(fs.lstatSync(agyLink).isDirectory()).toBe(true);
    expect(fs.readFileSync(path.join(agyLink, 'SKILL.md'), 'utf8')).toContain('v1 body');
    expect(fs.readFileSync(path.join(agyLink, 'references', 'guide.md'), 'utf8')).toBe('ref v1');
    const firstMarker = readManagedCopyMarker(agyLink);
    expect(firstMarker?.managedBy).toBe('paboot');

    // Runtime scan recognizes managed copy and refuses runtime deletion.
    const scope: SkillScope = { kind: 'workspace', workspacePath };
    const scanned = listRuntimeSkills(scope, h, [templateRoot]);
    const agyEntry = scanned.find((e) => e.runtime === 'antigravity' && e.id === 'dewu-search');
    expect(agyEntry?.managedByPaboot).toBe(true);
    expect(agyEntry?.symlink).toBe(false);
    expect(() => deleteRuntimeSkill(scope, h, 'antigravity', 'dewu-search', [templateRoot])).toThrow(
      SkillError,
    );

    // Updating template content refreshes the managed copy fingerprint & content.
    writeTemplateSkill(templateRoot, 'dewu-search', 'v2 body', 'ref v2');
    syncTemplateSkills({
      workspacePath,
      templateSkillsDir: templateRoot,
      knownTemplateRoots: [templateRoot],
      homes: h,
    });
    expect(fs.readFileSync(path.join(agyLink, 'SKILL.md'), 'utf8')).toContain('v2 body');
    expect(fs.readFileSync(path.join(agyLink, 'references', 'guide.md'), 'utf8')).toBe('ref v2');
    expect(readManagedCopyMarker(agyLink)?.fingerprint).not.toBe(firstMarker?.fingerprint);

    // A user-owned unmanaged directory in .agents/skills is never touched.
    const userDir = path.join(workspacePath, '.agents', 'skills', 'user-custom');
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(path.join(userDir, 'SKILL.md'), '---\nname: user-custom\ndescription: mine\n---\nmine\n');

    // Unbinding the template removes the managed copy but preserves the user directory.
    syncTemplateSkills({
      workspacePath,
      templateSkillsDir: null,
      knownTemplateRoots: [templateRoot],
      homes: h,
    });
    expect(fs.existsSync(agyLink)).toBe(false);
    expect(fs.existsSync(path.join(userDir, 'SKILL.md'))).toBe(true);
  });

  it('never overwrites an unmanaged directory with the same id, and workspace override replaces a managed copy', () => {
    const workspacePath = tempDir('paboot-agy-override-ws-');
    const templateRoot = tempDir('paboot-agy-override-tpl-');
    const h = homes();
    writeTemplateSkill(templateRoot, 'clash', 'template body');
    writeTemplateSkill(templateRoot, 'overridable', 'template body');

    const clashDir = path.join(workspacePath, '.agents', 'skills', 'clash');
    fs.mkdirSync(clashDir, { recursive: true });
    fs.writeFileSync(path.join(clashDir, 'SKILL.md'), 'user owned');

    syncTemplateSkills({
      workspacePath,
      templateSkillsDir: templateRoot,
      knownTemplateRoots: [templateRoot],
      homes: h,
    });

    // User-owned directory stays intact (no marker written).
    expect(fs.readFileSync(path.join(clashDir, 'SKILL.md'), 'utf8')).toBe('user owned');
    expect(fs.existsSync(path.join(clashDir, MANAGED_COPY_MARKER))).toBe(false);

    // Overridable skill was copied with marker; saving a workspace override replaces it with a symlink.
    const overridablePath = path.join(workspacePath, '.agents', 'skills', 'overridable');
    expect(fs.existsSync(path.join(overridablePath, MANAGED_COPY_MARKER))).toBe(true);

    const scope: SkillScope = { kind: 'workspace', workspacePath };
    upsertSkill(scope, 'overridable', { description: 'override', body: 'workspace override body' });
    const applied = applySkill(scope, 'overridable', h, [templateRoot]);
    expect(applied.warnings).toEqual([]);
    expect(applied.applied).toContain('antigravity');
    expect(fs.lstatSync(overridablePath).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(overridablePath, 'SKILL.md'), 'utf8')).toContain(
      'workspace override body',
    );
  });
});
