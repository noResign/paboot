import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { SpaceRegistry } from '../src/spaces/registry';
import { spaceRunEnv } from '../src/spaces/run-env';
import type { SpaceDefinition } from '../src/types/spaces';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-space-env-'));
  dirs.push(dir);
  return dir;
}

function definition(root: string, bin?: string): SpaceDefinition {
  return {
    schemaVersion: 1,
    key: 'demo',
    name: 'Demo',
    order: 10,
    family: 'dev',
    cwd: { base: 'dataDir', path: 'spaces/demo/workspace' },
    version: '1',
    holdDefault: false,
    sourceDir: root,
    ...(bin ? { bin } : {}),
  };
}

describe('space run env', () => {
  it('returns no env when the space ships no commands', () => {
    const root = tmp();
    const registry = new SpaceRegistry([definition(root)]);
    expect(spaceRunEnv(registry, 'demo')).toBeUndefined();
    expect(spaceRunEnv(registry, null)).toBeUndefined();
    expect(spaceRunEnv(registry, 'unknown')).toBeUndefined();
    expect(spaceRunEnv(undefined, 'demo')).toBeUndefined();
  });

  it('appends the bin dir to PATH without touching the base environment', () => {
    const root = tmp();
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const registry = new SpaceRegistry([definition(root, bin)]);
    const base = { PATH: '/usr/bin', HOME: '/home/test' };

    const env = spaceRunEnv(registry, 'demo', base);

    expect(env?.PATH).toBe(`/usr/bin${path.delimiter}${bin}`);
    // System commands come first; shipped ones can never shadow them.
    expect(env?.PATH?.endsWith(bin)).toBe(true);
    expect(base.PATH).toBe('/usr/bin');
  });

  it('keeps the existing PATH key casing (Windows `Path`)', () => {
    const root = tmp();
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const registry = new SpaceRegistry([definition(root, bin)]);

    const env = spaceRunEnv(registry, 'demo', { Path: '/usr/bin' });

    expect(env?.Path).toBe(`/usr/bin${path.delimiter}${bin}`);
    expect(env && Object.keys(env).filter((key) => key.toUpperCase() === 'PATH')).toEqual(['Path']);
  });

  it('skips a bin directory that disappeared after loading', () => {
    const root = tmp();
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const registry = new SpaceRegistry([definition(root, bin)]);
    fs.rmSync(bin, { recursive: true, force: true });

    expect(registry.binFor('demo')).toBeNull();
    expect(spaceRunEnv(registry, 'demo')).toBeUndefined();
  });
});
