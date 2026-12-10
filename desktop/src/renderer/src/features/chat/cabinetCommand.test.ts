import { describe, expect, it } from 'vitest';
import { parseCabinetCommand } from './cabinetCommand';

describe('parseCabinetCommand', () => {
  it('accepts an empty idea (the dialog suggests one)', () => {
    expect(parseCabinetCommand('/cabinet')).toEqual({ idea: '' });
    expect(parseCabinetCommand('  /cabinet  ')).toEqual({ idea: '' });
  });

  it('keeps the rest of the line, including newlines', () => {
    expect(parseCabinetCommand('/cabinet 重构认证中间件')).toEqual({ idea: '重构认证中间件' });
    expect(parseCabinetCommand('/cabinet\n第一行\n第二行')).toEqual({ idea: '第一行\n第二行' });
  });

  it('ignores other commands and prefixes', () => {
    expect(parseCabinetCommand('/cabinetfoo')).toBeNull();
    expect(parseCabinetCommand('/implement 方案')).toBeNull();
    expect(parseCabinetCommand('请用 /cabinet 发起')).toBeNull();
  });
});
