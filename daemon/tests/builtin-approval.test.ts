import { describe, expect, it } from 'vitest';

import { defaultToolApprovalPolicy } from '../src/runtimes/builtin/tools/policy';
import type { AgentRunContext, ToolDescriptor } from '../src/runtimes/builtin/types';

function agent(permissionMode: string): AgentRunContext {
  return { permissionMode, readOnly: false } as unknown as AgentRunContext;
}

function tool(name: string, sideEffect: ToolDescriptor['sideEffect']): ToolDescriptor {
  return { name, sideEffect } as ToolDescriptor;
}

describe('builtin approval policy', () => {
  it('applies the live untrusted-input taint latch like external runtimes', () => {
    const decide = defaultToolApprovalPolicy.decide;
    let tainted = false;
    const ctx = { ...agent('auto'), isUntrustedInput: () => tainted } as AgentRunContext;
    expect(decide({ descriptor: tool('WebFetch', 'network'), input: { url: 'https://x' }, agent: ctx })).toBe('allow');
    tainted = true;
    expect(decide({ descriptor: tool('WebFetch', 'network'), input: { url: 'https://x' }, agent: ctx })).toBe('deny');
    expect(decide({ descriptor: tool('Read', 'read'), input: { filePath: 'a.md' }, agent: ctx })).toBe('allow');
  });
  it('still asks for a user-scope skill install under auto', () => {
    const decide = defaultToolApprovalPolicy.decide;
    expect(
      decide({
        descriptor: tool('save_skill', 'write'),
        input: { scope: 'user', id: 'shared', description: 'd', body: 'b' },
        agent: agent('auto'),
      }),
    ).toBe('ask');
  });

  it('auto-allows a workspace-scope skill install under auto', () => {
    const decide = defaultToolApprovalPolicy.decide;
    expect(
      decide({
        descriptor: tool('save_skill', 'write'),
        input: { id: 'local', description: 'd', body: 'b' },
        agent: agent('auto'),
      }),
    ).toBe('allow');
  });

  it('hard-denies skill installs under readOnly', () => {
    const decide = defaultToolApprovalPolicy.decide;
    expect(
      decide({
        descriptor: tool('save_skill', 'write'),
        input: { id: 'local', description: 'd', body: 'b' },
        agent: agent('readOnly'),
      }),
    ).toBe('deny');
  });
});
