import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StdioRpcError } from '../src/runtimes/stdio-rpc';

const rpc = vi.hoisted(() => ({
  request: vi.fn(),
  close: vi.fn(async () => undefined),
}));

vi.mock('../src/runtimes/codex/rpc', () => ({
  spawnCodexAppServer: vi.fn(() => ({ request: rpc.request, close: rpc.close })),
  initializeCodexAppServer: vi.fn(async () => ({})),
}));

const { deleteCodexThread } = await import('../src/runtimes/codex/thread-delete');

beforeEach(() => {
  rpc.request.mockReset();
  rpc.close.mockClear();
});

describe('deleteCodexThread', () => {
  it('deletes the thread for good when thread/delete exists', async () => {
    rpc.request.mockResolvedValue({});
    await expect(deleteCodexThread({ threadId: 't1', env: {} })).resolves.toBe('deleted');
    expect(rpc.request.mock.calls.map((call) => call[0])).toEqual(['thread/delete']);
    expect(rpc.close).toHaveBeenCalled();
  });

  it('falls back to thread/archive on app-servers without thread/delete', async () => {
    rpc.request.mockImplementation(async (method: string) => {
      if (method === 'thread/delete') {
        throw new StdioRpcError('Invalid request: unknown variant `thread/delete`', -32600);
      }
      return {};
    });
    await expect(deleteCodexThread({ threadId: 't1', env: {} })).resolves.toBe('archived');
    expect(rpc.request.mock.calls.map((call) => call[0])).toEqual(['thread/delete', 'thread/archive']);
  });

  it('treats a thread the server no longer knows as already deleted', async () => {
    rpc.request.mockRejectedValue(new StdioRpcError('thread not found: t1', -32600));
    await expect(deleteCodexThread({ threadId: 't1', env: {} })).resolves.toBe('deleted');
  });

  it('surfaces other failures and still closes the app-server', async () => {
    rpc.request.mockRejectedValue(new StdioRpcError('thread is busy', -32600));
    await expect(deleteCodexThread({ threadId: 't1', env: {} })).rejects.toThrow('busy');
    expect(rpc.close).toHaveBeenCalled();
  });
});
