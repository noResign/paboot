import { describe, expect, it } from 'vitest';
import { ANTIGRAVITY_BIN, detectAntigravity } from '../src/runtimes/antigravity/detect';

describe('detectAntigravity', () => {
  it('uses `agy` as the default binary name', () => {
    expect(ANTIGRAVITY_BIN).toBe('agy');
  });

  it('reports unavailable when the executable does not exist', async () => {
    const detection = await detectAntigravity('/nonexistent/paboot-agy-does-not-exist', {});
    expect(detection.id).toBe('antigravity');
    expect(detection.name).toBe('Antigravity');
    expect(detection.available).toBe(false);
    expect(detection.version).toBeNull();
    expect(detection.authed).toBeNull();
    expect(detection.capabilities.imageInput).toBe(true);
    expect(detection.error).toContain('agy not found');
    expect(detection.error).toContain('agy acp --login');
  });
});
