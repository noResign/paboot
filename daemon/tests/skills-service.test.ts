import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  deleteSkill,
  getSkill,
  listSkillFiles,
  listSkills,
  SkillError,
  upsertSkill,
  type SkillScope,
} from '../src/skills/service';

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function userScope(): SkillScope {
  return { kind: 'user', dataDir: tempDir('paboot-skills-user-') };
}

describe('skill service', () => {
  it('creates, lists, updates and deletes a user skill', () => {
    const scope = userScope();
    const created = upsertSkill(scope, 'release-notes', {
      name: 'Release Notes',
      description: 'Write release notes',
      whenToUse: 'when shipping',
      allowedTools: ['Read', 'Write'],
      body: '# Steps\n1. collect commits',
    });
    expect(created.id).toBe('release-notes');
    expect(created.body).toContain('collect commits');
    expect(created.allowedTools).toEqual(['Read', 'Write']);

    expect(listSkills(scope).map((skill) => skill.id)).toEqual(['release-notes']);
    expect(getSkill(scope, 'release-notes')?.name).toBe('Release Notes');

    const updated = upsertSkill(scope, 'release-notes', {
      description: 'Write better release notes',
      body: 'new body',
    });
    expect(updated.description).toBe('Write better release notes');

    expect(deleteSkill(scope, 'release-notes')).toBe(true);
    expect(getSkill(scope, 'release-notes')).toBeNull();
  });

  it('rejects ids that could escape the skill root', () => {
    const scope = userScope();
    for (const id of ['../escape', 'a/b', '.hidden', '']) {
      expect(() => upsertSkill(scope, id, { description: 'x', body: 'y' })).toThrow(SkillError);
    }
  });

  it('requires a description and a body', () => {
    const scope = userScope();
    expect(() => upsertSkill(scope, 'ok', { description: ' ', body: 'x' })).toThrow(SkillError);
    expect(() => upsertSkill(scope, 'ok', { description: 'x', body: ' ' })).toThrow(SkillError);
  });

  it('refuses to write through a symlinked skill directory', () => {
    const scope = userScope();
    const root = (scope as { dataDir: string }).dataDir;
    const skills = path.join(root, 'skills');
    const outside = path.join(root, 'outside');
    fs.mkdirSync(skills, { recursive: true });
    fs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(outside, path.join(skills, 'evil'));
    expect(() => upsertSkill(scope, 'evil', { description: 'x', body: 'y' })).toThrow(SkillError);
  });

  it('keeps workspace skills separate from user skills', () => {
    const user = userScope();
    const workspacePath = tempDir('paboot-skills-ws-');
    const workspace: SkillScope = { kind: 'workspace', workspacePath };
    upsertSkill(user, 'global', { description: 'global skill', body: 'g' });
    upsertSkill(workspace, 'local', { description: 'local skill', body: 'l' });

    expect(listSkills(user).map((skill) => skill.id)).toEqual(['global']);
    expect(listSkills(workspace).map((skill) => skill.id)).toEqual(['local']);
    expect(fs.existsSync(path.join(workspacePath, '.paboot', 'skills', 'local', 'SKILL.md'))).toBe(true);
  });

  it('preserves third-party frontmatter keys when editing', () => {
    const scope = userScope();
    upsertSkill(scope, 'imported', { description: 'old', body: 'old body' });
    const file = path.join((scope as { dataDir: string }).dataDir, 'skills', 'imported', 'SKILL.md');
    fs.writeFileSync(
      file,
      [
        '---',
        'name: imported',
        'version: 1.2.3',
        'description: "third party"',
        'metadata:',
        '  requires:',
        '    bins: ["lark-cli"]',
        'allowed-tools:',
        '  - Read',
        '  - Bash',
        '---',
        '',
        'old body',
      ].join('\n'),
    );

    // Only description/body are provided: everything else must survive.
    upsertSkill(scope, 'imported', { description: 'new desc', body: 'new body' });
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw).toContain('version: 1.2.3');
    expect(raw).toContain('bins: ["lark-cli"]');
    expect(raw).toContain('- Bash');
    expect(raw).toContain('description: new desc');
    expect(raw).toContain('new body');
    expect(raw).not.toContain('third party');
  });

  it('writes generated bundle files and lists them in the detail', () => {
    const scope = userScope();
    upsertSkill(scope, 'bundled', {
      description: 'has files',
      body: 'see [steps](references/steps.md)',
      files: [
        { path: 'references/steps.md', content: '# Steps\n' },
        { path: 'scripts/run.sh', content: '#!/bin/sh\necho ok\n' },
      ],
    });

    const files = listSkillFiles(scope, 'bundled').map((file) => file.path);
    expect(files).toContain('SKILL.md');
    expect(files).toContain('references/steps.md');
    expect(files).toContain('scripts/run.sh');

    expect(() =>
      upsertSkill(scope, 'bundled', {
        description: 'has files',
        body: 'x',
        files: [{ path: '../escape', content: 'nope' }],
      }),
    ).toThrow(SkillError);
  });
});
