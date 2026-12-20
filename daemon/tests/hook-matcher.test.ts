import { describe, expect, it } from 'vitest';
import { claudePermissionHookMatcher } from '../src/permissions/hook-matcher';

function matcher(mode: 'readOnly' | 'auto'): RegExp {
  return new RegExp(`^(?:${claudePermissionHookMatcher(mode)})$`);
}

describe('claudePermissionHookMatcher', () => {
  it('gates write/bash/mcp tools in readOnly mode while skipping reads and web search', () => {
    const re = matcher('readOnly');
    for (const name of ['Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit']) {
      expect(re.test(name)).toBe(true);
    }
    expect(re.test('Read')).toBe(false);
    expect(re.test('WebSearch')).toBe(false);
    expect(re.test('WebFetch')).toBe(false);
    expect(re.test('mcp__paboot_tasks__schedule_task')).toBe(true);
  });

  it('gates only bash and remaining mcp in auto mode', () => {
    const re = matcher('auto');
    expect(re.test('Bash')).toBe(true);
    expect(re.test('Write')).toBe(false);
    expect(re.test('Edit')).toBe(false);
    expect(re.test('WebSearch')).toBe(false);
    expect(re.test('mcp__paboot_tasks__schedule_task')).toBe(true);
  });

  it('excludes the self-gating memory server', () => {
    for (const mode of ['readOnly', 'auto'] as const) {
      const re = matcher(mode);
      expect(re.test('mcp__paboot_memory__forget')).toBe(false);
      expect(re.test('mcp__paboot_memory__search')).toBe(false);
    }
  });

  it('excludes the cabinet plan server, which is mounted only for cabinet meetings', () => {
    for (const mode of ['readOnly', 'auto'] as const) {
      const re = matcher(mode);
      expect(re.test('mcp__paboot_plans__save_plan')).toBe(false);
    }
  });

  it('includes reads and web tools when includeReads is enabled for peer runs', () => {
    for (const mode of ['readOnly', 'auto'] as const) {
      const re = new RegExp(`^(?:${claudePermissionHookMatcher(mode, { includeReads: true })})$`);
      for (const name of ['Read', 'Grep', 'Glob', 'WebSearch', 'WebFetch']) {
        expect(re.test(name), `${mode} peer matcher should match ${name}`).toBe(true);
      }
    }
  });

  it('gates writes, web, shell, and all MCPs (including memory/plans) when tainted by untrusted input', () => {
    const re = new RegExp(`^(?:${claudePermissionHookMatcher('auto', { untrusted: true })})$`);
    for (const name of [
      'Bash',
      'Write',
      'Edit',
      'MultiEdit',
      'NotebookEdit',
      'WebSearch',
      'WebFetch',
      'mcp__paboot_memory__memory_save',
      'mcp__paboot_plans__save_plan',
      'mcp__paboot_tasks__schedule_task',
    ]) {
      expect(re.test(name), `tainted matcher should match ${name}`).toBe(true);
    }
  });
});
