import { describe, expect, it } from 'vitest';

import {
  clampPermissionMode,
  permissionModeLabel,
  permissionModeOptions,
} from '../src/shared/runtime-identity';

describe('permission mode options', () => {
  it('offers bypass only when the daemon allows it', () => {
    expect(permissionModeOptions('builtin').map((option) => option.mode)).toEqual([
      'readOnly',
      'auto',
      'bypass',
    ]);
    expect(permissionModeOptions('builtin', true).map((option) => option.mode)).toEqual([
      'readOnly',
      'auto',
      'bypass',
    ]);
    expect(permissionModeOptions('builtin', false).map((option) => option.mode)).toEqual([
      'readOnly',
      'auto',
    ]);
  });

  it('clamps bypass to auto when disallowed while keeping readOnly and auto intact', () => {
    expect(clampPermissionMode('bypass', false)).toBe('auto');
    expect(clampPermissionMode('bypass', true)).toBe('bypass');
    expect(clampPermissionMode('auto', false)).toBe('auto');
    expect(clampPermissionMode('readOnly', false)).toBe('readOnly');
  });

  it('labels readOnly, auto, bypass, and unknown wire values without throwing', () => {
    expect(permissionModeLabel('readOnly')).toBe('Read-only');
    expect(permissionModeLabel('auto')).toBe('Auto');
    expect(permissionModeLabel('bypass')).toBe('Bypass');
    expect(permissionModeLabel('legacy-mode')).toBe('legacy-mode');
  });
});
