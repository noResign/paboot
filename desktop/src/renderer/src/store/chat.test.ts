import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('../ipc/client', () => ({
  api: {
    session: vi.fn(),
    sessionMessages: vi.fn(),
    createSession: vi.fn(),
    updateSessionModel: vi.fn(),
    sendTurn: vi.fn(),
    sessionAgents: vi.fn(),
    cancelSessionRuns: vi.fn(),
    cancelTask: vi.fn(),
    decidePermission: vi.fn(),
    runEvents: vi.fn(),
    runEventsBatch: vi.fn(),
  },
  connectionApi: { streamStart: vi.fn(), streamCancel: vi.fn() },
}));
vi.mock('./sessions', () => ({ useSessions: { getState: () => ({ refreshCurrent: vi.fn() }) } }));
vi.mock('../notify/notifier', () => ({
  notifyRunFinished: vi.fn(),
  notifyPanelFinished: vi.fn(),
  notifyPermission: vi.fn(),
  closePermissionNotification: vi.fn(),
  notifyQuestion: vi.fn(),
  closeQuestionNotification: vi.fn(),
}));
import { api, connectionApi } from '../ipc/client';
import { reduceRoomFrames, streamStartErrorMessage, useChat } from './chat';
import { emptyChat } from './chat/types';
import type { ChatMessage } from './chat/types';
import type { RunDto } from '../../../shared/contract';

const run = { id: 'r', status: 'succeeded' } as RunDto;
const key = 'host::s';

describe('stream start errors', () => {
  it('does not claim the daemon is offline after one failed transcript handshake', () => {
    const message = streamStartErrorMessage({
      ok: false,
      httpCode: -1,
      apiCode: null,
      message: 'network reset',
    });

    expect(message).toContain('任务可能仍在运行');
    expect(message).not.toContain('无法连接 daemon');
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  useChat.setState({
    activeKey: key, streamKeys: { stream: key }, failedIds: [],
    byKey: { [key]: { ...emptyChat(key, 'host'), sessionId: 's', streamId: 'stream', runId: 'r', phase: 'live',
      messages: [{ kind: 'user', id: 'u', text: 'hello', runId: 'r' }] } },
  });
});

describe('single-task cancel', () => {
  it('drops the queued row once the daemon accepts', async () => {
    const chat = useChat.getState().byKey[key]!;
    useChat.setState({
      byKey: {
        ...useChat.getState().byKey,
        [key]: { ...chat, dispatchedTasks: [{ taskId: 'task-1', agentId: 'a1' }] },
      },
    });
    vi.mocked(api.cancelTask).mockResolvedValue({
      ok: true,
      status: 200,
      data: { ok: true, taskId: 'task-1', status: 'cancelled' },
    } as never);

    await expect(useChat.getState().cancelTask('task-1')).resolves.toBe(true);
    expect(api.cancelTask).toHaveBeenCalledWith('task-1');
    expect(useChat.getState().byKey[key]!.dispatchedTasks).toHaveLength(0);
  });

  it('treats an already-finished task as benign and drops the stale row', async () => {
    const chat = useChat.getState().byKey[key]!;
    useChat.setState({
      byKey: {
        ...useChat.getState().byKey,
        [key]: { ...chat, dispatchedTasks: [{ taskId: 'task-1', agentId: 'a1' }] },
      },
    });
    vi.mocked(api.cancelTask).mockResolvedValue({
      ok: false,
      status: 404,
      data: { code: 'task_not_found', error: 'task is no longer running' },
    } as never);

    // The daemon returns 404 on purpose for a task that already settled; the
    // caller should refresh, not surface an error.
    await expect(useChat.getState().cancelTask('task-1')).resolves.toBe(true);
    expect(useChat.getState().byKey[key]!.dispatchedTasks).toHaveLength(0);
    expect(useChat.getState().byKey[key]!.error).toBeFalsy();
  });

  it('keeps the row and reports the error on a genuine failure', async () => {
    const chat = useChat.getState().byKey[key]!;
    useChat.setState({
      byKey: {
        ...useChat.getState().byKey,
        [key]: { ...chat, dispatchedTasks: [{ taskId: 'task-1', agentId: 'a1' }] },
      },
    });
    vi.mocked(api.cancelTask).mockResolvedValue({
      ok: false,
      status: 500,
      data: { code: 'internal_error', error: 'boom' },
    } as never);

    await expect(useChat.getState().cancelTask('task-1')).resolves.toBe(false);
    expect(useChat.getState().byKey[key]!.dispatchedTasks).toHaveLength(1);
    expect(useChat.getState().byKey[key]!.error).toBeTruthy();
  });
});

describe('model selection before the session exists', () => {
  const newKey = 'host::new';

  beforeEach(() => {
    useChat.setState({
      activeKey: newKey,
      streamKeys: {},
      byKey: {
        [newKey]: {
          ...emptyChat(newKey, 'host'),
          runtime: 'builtin',
          pendingNew: { runtime: 'builtin', workspaceId: 'w', permissionMode: 'auto' },
        },
      },
    });
  });

  it('keeps the choice in state instead of calling the session endpoint', async () => {
    await useChat.getState().setSessionSelection('p:m', { reasoningEffort: 'high' });
    const chat = useChat.getState().byKey[newKey]!;
    expect(chat.model).toBe('p:m');
    expect(chat.modelParameters).toEqual({ reasoningEffort: 'high' });
    expect(api.updateSessionModel).not.toHaveBeenCalled();
  });

  it('creates the session, then sends the first message as a normal turn', async () => {
    vi.mocked(api.createSession).mockResolvedValue({
      ok: true,
      status: 201,
      data: {
        session: {
          id: 's-new',
          runtime: 'builtin',
          workspaceId: 'w',
          permissionMode: 'auto' as const,
          model: 'p:m',
          modelParameters: { reasoningEffort: 'high' },
          cwd: '/w',
          title: 'hi',
          createdAt: 1,
          lastActiveAt: 1,
          running: false,
          runningRunId: null,
        },
      },
    } as never);
    vi.mocked(api.sessionAgents).mockResolvedValue({
      ok: true,
      status: 200,
      data: { leaderId: 'a1', agents: [] },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true, streamId: 's1' } as never);
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: { turnId: 't1', tasks: [] },
    } as never);

    await useChat.getState().setSessionSelection('p:m', { reasoningEffort: 'high' });
    await useChat.getState().send('hi');

    expect(api.createSession).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'w',
        runtime: 'builtin',
        permissionMode: 'auto' as const,
        model: 'p:m',
        modelParameters: { reasoningEffort: 'high' },
        title: 'hi',
        prompt: 'hi',
      }),
      'host',
    );
    // No merged turn on an older daemon: the stream opens live-only (after null)
    // and the message still waits for it before POSTing the turn.
    expect(vi.mocked(connectionApi.streamStart).mock.calls[0]![0]).toMatchObject({
      kind: 'room',
      sessionId: 's-new',
      after: null,
    });
    // The chat existed before the session did, so it also has to open the
    // session watch itself — the first-turn title update arrives there.
    expect(vi.mocked(connectionApi.streamStart).mock.calls[1]![0]).toMatchObject({
      kind: 'session',
      sessionId: 's-new',
    });
    expect(api.sendTurn).toHaveBeenCalledWith(
      's-new',
      'hi',
      [],
      expect.any(String),
      [],
      null,
      'host',
    );
  });

  it('starts the first turn inside the create request and replays the room stream', async () => {
    vi.mocked(api.createSession).mockResolvedValue({
      ok: true,
      status: 201,
      data: {
        session: {
          id: 's-new',
          runtime: 'builtin',
          workspaceId: 'w',
          permissionMode: 'auto' as const,
          model: null,
          modelParameters: null,
          cwd: '/w',
          title: 'hi',
          createdAt: 1,
          lastActiveAt: 1,
          running: true,
          runningRunId: 'r1',
        },
        turn: {
          turnId: 't1',
          addressed: [],
          dropped: [],
          tasks: [{ id: 'task-1', agentId: 'a1', source: 'leader_default', status: 'running' }],
        },
      },
    } as never);
    vi.mocked(api.sessionAgents).mockResolvedValue({
      ok: true,
      status: 200,
      data: { leaderId: 'a1', agents: [] },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().send('hi');

    // No second round trip: the create request already started the turn.
    expect(api.sendTurn).not.toHaveBeenCalled();
    const chat = useChat.getState().byKey[newKey]!;
    expect(chat.messages[0]).toMatchObject({ kind: 'user', text: 'hi', turnId: 't1' });
    expect(chat.dispatchedTasks).toEqual([{ taskId: 'task-1', agentId: 'a1' }]);
    expect(chat.turnSending).toBe(false);

    // The agent is running before the stream opens, so it must replay from 0.
    await vi.waitFor(() => expect(connectionApi.streamStart).toHaveBeenCalled());
    expect(vi.mocked(connectionApi.streamStart).mock.calls[0]![0]).toMatchObject({
      kind: 'room',
      sessionId: 's-new',
      after: 0,
    });
  });
});

describe('permission mode before the session exists', () => {
  const newKey = 'host::new';

  beforeEach(() => {
    useChat.setState({
      activeKey: newKey,
      streamKeys: {},
      byKey: {
        [newKey]: {
          ...emptyChat(newKey, 'host'),
          runtime: 'builtin',
          pendingNew: { runtime: 'builtin', workspaceId: 'w', permissionMode: 'auto' },
        },
      },
    });
  });

  // `send` reads the creation parameters from `pendingNew`, so a mode picked on
  // the pending page has to land there too — patching only the visible field
  // would show a mode the first run does not use.
  it('updates the creation parameter, not just the visible one', () => {
    useChat.getState().setPermissionMode('readOnly');
    const chat = useChat.getState().byKey[newKey]!;
    expect(chat.permissionMode).toBe('readOnly');
    expect(chat.pendingNew?.permissionMode).toBe('readOnly');
  });

  it('carries the mode into session creation and the subsequent room turn', async () => {
    vi.mocked(api.createSession).mockResolvedValue({
      ok: true,
      status: 201,
      data: {
        session: {
          id: 's-new',
          runtime: 'builtin',
          workspaceId: 'w',
          permissionMode: 'bypass',
          model: null,
          modelParameters: null,
          cwd: '/w',
          title: 'hi',
          createdAt: 1,
          lastActiveAt: 1,
          running: false,
          runningRunId: null,
        },
      },
    } as never);
    vi.mocked(api.sessionAgents).mockResolvedValue({
      ok: true,
      status: 200,
      data: { leaderId: 'a1', agents: [] },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true, streamId: 's1' } as never);
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: { turnId: 't1', tasks: [] },
    } as never);

    useChat.getState().setPermissionMode('bypass');
    await useChat.getState().send('hi');

    expect(api.createSession).toHaveBeenCalledWith(
      expect.objectContaining({ permissionMode: 'bypass' }),
      'host',
    );
    expect(vi.mocked(connectionApi.streamStart).mock.calls[0]![0]).toMatchObject({
      kind: 'room',
      sessionId: 's-new',
    });
  });

  it('leaves an existing session without creation parameters', () => {
    const chat = { ...emptyChat(newKey, 'host'), sessionId: 's' };
    useChat.setState({ byKey: { [newKey]: chat } });
    useChat.getState().setPermissionMode('auto');
    expect(useChat.getState().byKey[newKey]!.pendingNew).toBeNull();
  });
});

describe('host switch while a send is in flight', () => {
  const switchKey = 'host::new';

  beforeEach(() => {
    useChat.setState({
      activeKey: switchKey,
      streamKeys: {},
      failedIds: [],
      byKey: {
        [switchKey]: {
          ...emptyChat(switchKey, 'host'),
          runtime: 'builtin',
          pendingNew: { runtime: 'builtin', workspaceId: 'w', permissionMode: 'auto' },
        },
      },
    });
  });

  it('still creates and sends on the original host after the user leaves', async () => {
    let releaseCreate!: (value: unknown) => void;
    vi.mocked(api.createSession).mockReturnValue(
      new Promise((resolve) => {
        releaseCreate = resolve;
      }) as never,
    );
    vi.mocked(api.sessionAgents).mockResolvedValue({
      ok: true,
      status: 200,
      data: { leaderId: 'a1', agents: [] },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true, streamId: 's1' } as never);
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: { turnId: 't1', tasks: [] },
    } as never);

    const sending = useChat.getState().send('hi');
    await vi.waitFor(() => expect(api.createSession).toHaveBeenCalled());

    // Switching hosts nulls the global active key/connection while the create
    // is still in flight. The rest of the send must not follow it.
    useChat.getState().leave();
    expect(useChat.getState().activeKey).toBeNull();

    releaseCreate({
      ok: true,
      status: 201,
      data: {
        session: {
          id: 's-new',
          runtime: 'builtin',
          workspaceId: 'w',
          permissionMode: 'auto' as const,
          model: null,
          modelParameters: null,
          cwd: '/w',
          title: 'hi',
          createdAt: 1,
          lastActiveAt: 1,
          running: false,
          runningRunId: null,
        },
      },
    });
    await sending;

    expect(api.sendTurn).toHaveBeenCalledWith(
      's-new',
      'hi',
      [],
      expect.any(String),
      [],
      null,
      'host',
    );
    // The bubble is no longer local-only: the turn id proves it reached the host.
    expect(useChat.getState().byKey[switchKey]!.messages[0]).toMatchObject({
      kind: 'user',
      text: 'hi',
      turnId: 't1',
    });
  });
});

describe('title sync', () => {
  it('renames the open chat in place', () => {
    useChat.getState().patchTitle('host', 's', '新名字');
    expect(useChat.getState().byKey[key]!.title).toBe('新名字');
  });
});

describe('finished run metadata', () => {
  it('refreshes run metadata without reopening or replacing the transcript', async () => {
    vi.mocked(api.session).mockResolvedValue({ ok: true, status: 200, data: { runs: [run] } } as never);
    useChat.getState().applyStreamEvent({ streamId: 'stream', kind: 'done', outcome: 'finished', httpCode: null, apiCode: null, message: null });
    await vi.waitFor(() => expect(useChat.getState().byKey[key]!.runs).toEqual([run]));
    expect(api.session).toHaveBeenCalledWith('s', { limit: 20 });
    expect(useChat.getState().byKey[key]!.messages).toEqual([{ kind: 'user', id: 'u', text: 'hello', runId: 'r' }]);
    expect(useChat.getState().byKey[key]!.phase).toBe('idle');
  });

  it('does not overwrite a reopened chat with an older response', async () => {
    let resolve!: (value: unknown) => void;
    vi.mocked(api.session).mockReturnValue(new Promise((done) => { resolve = done; }) as never);
    useChat.getState().applyStreamEvent({ streamId: 'stream', kind: 'done', outcome: 'finished', httpCode: null, apiCode: null, message: null });
    const newer = { ...emptyChat(key, 'host'), sessionId: 's', runs: [{ ...run, id: 'newer' }] };
    useChat.setState({ byKey: { [key]: newer } });
    resolve({ ok: true, status: 200, data: { runs: [run] } });
    await new Promise((done) => setImmediate(done));
    expect(useChat.getState().byKey[key]).toBe(newer);
  });
});

describe('session watch hints for a run already on screen', () => {
  // The daemon publishes `run_started` / `run_finished` for every run, including
  // the one this client is streaming. The terminal hint can land after `done`
  // cleared `streamId` and before the refetched `runs` list arrives, which is
  // exactly when "is it in `runs`?" answers "no" — and the prompt got appended a
  // second time, duplicating the user bubble and replaying the whole reply.
  //
  // The condition is the transcript itself: a rendered run has a user message
  // carrying its id (stamped from the first streamed frame, and by the rebuild).
  it('does not append a finished run that this client streamed itself', () => {
    useChat.setState({
      activeKey: key,
      streamKeys: { watch: key },
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's',
          // The user message carries the run id, exactly as `reduceFrames` stamps it.
          messages: [{ kind: 'user', id: 'u', text: 'hello', runId: 'r' }],
          // `done` already closed the stream; `runs` is still stale.
          streamId: null,
          sessionStreamId: 'watch',
          runs: [],
        },
      },
    });

    useChat.getState().applyStreamEvent({
      streamId: 'watch',
      kind: 'session',
      event: {
        type: 'run_finished',
        sessionId: 's',
        run: { id: 'r', prompt: 'hello', startedAt: 1, attachmentIds: [], status: 'succeeded' },
      },
    } as never);

    expect(useChat.getState().byKey[key]!.messages).toEqual([
      { kind: 'user', id: 'u', text: 'hello', runId: 'r' },
    ]);
  });

  it('still appends a run started on another device', () => {
    useChat.setState({
      activeKey: key,
      streamKeys: { watch: key },
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's',
          streamId: null,
          sessionStreamId: 'watch',
        },
      },
    });

    useChat.getState().applyStreamEvent({
      streamId: 'watch',
      kind: 'session',
      event: {
        type: 'run_started',
        sessionId: 's',
        run: { id: 'other', prompt: 'from phone', startedAt: 1, attachmentIds: [], status: 'running' },
      },
    } as never);

    const messages = useChat.getState().byKey[key]!.messages;
    expect(messages[0]).toMatchObject({ kind: 'user', text: 'from phone', runId: 'other' });
  });

  // Reopening a session empties `messages` until the rebuild lands, so a hint in
  // that window has nothing to check against and would append a bubble the
  // rebuild immediately re-orders.
  it('ignores hints while history is loading', () => {
    useChat.setState({
      activeKey: key,
      streamKeys: { watch: key },
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's',
          historyLoading: true,
          streamId: null,
          sessionStreamId: 'watch',
        },
      },
    });

    useChat.getState().applyStreamEvent({
      streamId: 'watch',
      kind: 'session',
      event: {
        type: 'run_finished',
        sessionId: 's',
        run: { id: 'r', prompt: 'hello', startedAt: 1, attachmentIds: [], status: 'succeeded' },
      },
    } as never);

    expect(useChat.getState().byKey[key]!.messages).toEqual([]);
  });

  // After a reload the transcript is the only memory: rebuilt history stamps each
  // user message with its run id, so "already on screen" still answers true.
  it('does not re-append a prompt that is already on screen', () => {
    useChat.setState({
      activeKey: key,
      streamKeys: { watch: key },
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's',
          streamId: null,
          sessionStreamId: 'watch',
          messages: [{ kind: 'user', id: 'u', text: 'hello', runId: 'r' }],
        },
      },
    });

    useChat.getState().applyStreamEvent({
      streamId: 'watch',
      kind: 'session',
      event: {
        type: 'run_finished',
        sessionId: 's',
        run: { id: 'r', prompt: 'hello', startedAt: 1, attachmentIds: [], status: 'succeeded' },
      },
    } as never);

    expect(useChat.getState().byKey[key]!.messages).toHaveLength(1);
  });
});

describe('question answers', () => {
  it('finds questions in live/queued answers and marks every copy answered', async () => {
    vi.mocked(api.decidePermission).mockResolvedValue({
      ok: true,
      status: 200,
      data: { ok: true },
    } as never);
    const question = {
      kind: 'question' as const,
      toolUseId: 'q1',
      questions: [],
      answered: false,
      permissionId: 'p1',
    };
    const message = (id: string) => ({
      kind: 'assistant' as const,
      id,
      runId: 'run-q',
      agentId: 'a1',
      done: false,
      error: null,
      usage: null,
      blocks: [question],
    });
    const key = 'host::question';
    useChat.setState({
      activeKey: key,
      streamKeys: {},
      failedIds: [],
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's-question',
          pendingAnswers: [{ runId: 'run-q', agentId: 'a1', message: message('live') }],
          displayQueue: [{ runId: 'run-q-2', agentId: 'a1', message: message('queued') }],
        },
      },
    });

    useChat.getState().answerQuestion('q1', '答案', { q: ['A'] });

    const chat = useChat.getState().byKey[key]!;
    expect(chat.pendingAnswers[0]!.message.blocks[0]).toMatchObject({ answered: true });
    expect(chat.displayQueue[0]!.message.blocks[0]).toMatchObject({ answered: true });
    // The picks are stored on the block, not only sent to the daemon: a live
    // block comes from an event with no answer, so without this the card shows
    // a blank option list until the session is reloaded from events.
    expect(chat.pendingAnswers[0]!.message.blocks[0]).toMatchObject({ answers: { q: ['A'] } });
    await vi.waitFor(() =>
      expect(api.decidePermission).toHaveBeenCalledWith(
        'p1',
        'allow',
        undefined,
        { answers: { q: { answers: ['A'] } } },
      ),
    );
  });

  it('routes a non-leader non-blocking answer back to the agent that asked', async () => {
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: { turnId: 't2', tasks: [] },
    } as never);
    const key = 'host::nonblocking';
    useChat.setState({
      activeKey: key,
      streamKeys: {},
      failedIds: [],
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's-nonblocking',
          leaderAgentId: 'leader',
          roomStreamId: 'room',
          messages: [
            { kind: 'user', id: 'u', text: '请回答', turnId: 't1' },
            {
              kind: 'assistant',
              id: 'a',
              runId: 'r',
              agentId: 'member',
              done: true,
              error: null,
              usage: null,
              blocks: [{ kind: 'question', toolUseId: 'q-nb', questions: [], answered: false }],
            },
          ],
        },
      },
    });

    useChat.getState().answerQuestion('q-nb', '答案', { q: ['A'] });

    const block = useChat.getState().byKey[key]!.messages[1]!;
    if (block.kind !== 'assistant') throw new Error('expected assistant message');
    // The card must keep the picks after the turn ends, even though the answer
    // itself travels as a normal continuation message.
    expect(block.blocks[0]).toMatchObject({ answered: true, answers: { q: ['A'] } });

    await vi.waitFor(() => expect(api.sendTurn).toHaveBeenCalled());
    const call = vi.mocked(api.sendTurn).mock.calls[0]!;
    expect(call[0]).toBe('s-nonblocking');
    expect(call[1]).toBe('答案');
    expect(call[2]).toEqual(['member']);
  });

  it('routes to the asker even before the roster names a leader', async () => {
    vi.mocked(api.sessionAgents).mockResolvedValue(undefined as never);
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: { turnId: 't3', tasks: [] },
    } as never);
    const key = 'host::nonblocking-no-leader';
    useChat.setState({
      activeKey: key,
      streamKeys: {},
      failedIds: [],
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's-no-leader',
          roomStreamId: 'room',
          messages: [
            { kind: 'user', id: 'u', text: '请回答', turnId: 't1' },
            {
              kind: 'assistant',
              id: 'a',
              runId: 'r',
              agentId: 'member',
              done: true,
              error: null,
              usage: null,
              blocks: [{ kind: 'question', toolUseId: 'q-nb-2', questions: [], answered: false }],
            },
          ],
        },
      },
    });

    useChat.getState().answerQuestion('q-nb-2', '答案', {});

    await vi.waitFor(() => expect(api.sendTurn).toHaveBeenCalled());
    expect(vi.mocked(api.sendTurn).mock.calls[0]![2]).toEqual(['member']);
  });

  it('does not send a non-blocking question that was already answered', () => {
    const key = 'host::answered-question';
    useChat.setState({
      activeKey: key,
      streamKeys: {},
      failedIds: [],
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's-answered',
          leaderAgentId: 'leader',
          roomStreamId: 'room',
          messages: [
            {
              kind: 'assistant',
              id: 'a',
              runId: 'r',
              agentId: 'leader',
              done: true,
              error: null,
              usage: null,
              blocks: [{ kind: 'question', toolUseId: 'q-done', questions: [], answered: true }],
            },
          ],
        },
      },
    });

    useChat.getState().answerQuestion('q-done', '答案', {});
    expect(api.sendTurn).not.toHaveBeenCalled();
  });

  it('does not call the permission endpoint for a blocking question whose run ended', () => {
    const key = 'host::closed-question';
    useChat.setState({
      activeKey: key,
      streamKeys: {},
      failedIds: [],
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's-closed',
          messages: [
            {
              kind: 'assistant',
              id: 'a',
              runId: 'r',
              agentId: 'a1',
              done: true,
              error: null,
              usage: null,
              blocks: [
                {
                  kind: 'question',
                  toolUseId: 'q-closed',
                  questions: [],
                  answered: false,
                  permissionId: 'p-closed',
                },
              ],
            },
          ],
        },
      },
    });

    useChat.getState().answerQuestion('q-closed', '答案', {});
    expect(api.decidePermission).not.toHaveBeenCalled();
  });
});

describe('room stream reducer', () => {
  const frame = (runId: string, agentId: string | null, seq: number, event: unknown) =>
    ({ runId, seq, agentId, event }) as never;

  it('inserts another client’s user message and reconciles the optimistic bubble', () => {
    const base = {
      ...emptyChat('host::room', 'host'),
      messages: [
        {
          kind: 'user' as const,
          id: 'local-u1',
          text: '本端刚发送',
          commandId: 'cmd-local',
        },
      ],
    };
    const next = reduceRoomFrames(base, [
      frame('', null, 0, {
        type: 'user_message',
        messageId: 41,
        turnId: 'turn-local',
        commandId: 'cmd-local',
        text: '本端刚发送',
        attachmentIds: [],
        createdAt: 1000,
      }),
      frame('', null, 0, {
        type: 'user_message',
        messageId: 42,
        turnId: 'turn-remote',
        commandId: null,
        text: '另一端发送',
        attachmentIds: ['image-1'],
        createdAt: 2000,
      }),
    ]);

    expect(next.messages).toHaveLength(2);
    expect(next.messages[0]).toMatchObject({
      id: 'local-u1',
      kind: 'user',
      turnId: 'turn-local',
      serverMessageId: 41,
    });
    expect(next.messages[1]).toMatchObject({
      kind: 'user',
      text: '另一端发送',
      turnId: 'turn-remote',
      serverMessageId: 42,
      attachmentIds: ['image-1'],
    });
  });

  it('recovers a missing user bubble from run_started while the room stream is open', () => {
    const sessionKey = 'host::run-hint-user';
    useChat.setState({
      activeKey: sessionKey,
      streamKeys: { session: sessionKey, room: sessionKey },
      byKey: {
        [sessionKey]: {
          ...emptyChat(sessionKey, 'host'),
          sessionId: 's-hint',
          sessionStreamId: 'session',
          roomStreamId: 'room',
        },
      },
      failedIds: [],
    });

    useChat.getState().applyStreamEvent({
      streamId: 'session',
      kind: 'session',
      event: {
        type: 'run_started',
        sessionId: 's-hint',
        run: {
          id: 'run-hint',
          prompt: '房间流期间发出的问题',
          turnId: 'turn-hint',
          startedAt: 3000,
          attachmentIds: [],
        },
      },
    } as never);

    expect(useChat.getState().byKey[sessionKey]!.messages).toEqual([
      expect.objectContaining({
        kind: 'user',
        text: '房间流期间发出的问题',
        turnId: 'turn-hint',
      }),
    ]);
  });

  it('ignores internal panel/summon prompts and historyLoading in run_started', () => {
    const sessionKey = 'host::run-hint-guard';
    useChat.setState({
      activeKey: sessionKey,
      streamKeys: { session: sessionKey, room: sessionKey },
      byKey: {
        [sessionKey]: {
          ...emptyChat(sessionKey, 'host'),
          sessionId: 's-guard',
          sessionStreamId: 'session',
          roomStreamId: 'room',
        },
      },
      failedIds: [],
    });

    for (const taskSource of ['panel', 'summon']) {
      useChat.getState().applyStreamEvent({
        streamId: 'session',
        kind: 'session',
        event: {
          type: 'run_started',
          sessionId: 's-guard',
          run: {
            id: `run-${taskSource}`,
            prompt: `internal ${taskSource} prompt`,
            turnId: `turn-${taskSource}`,
            taskSource,
            startedAt: 3000,
            attachmentIds: [],
          },
        },
      } as never);
    }

    useChat.setState((state) => ({
      byKey: {
        ...state.byKey,
        [sessionKey]: { ...state.byKey[sessionKey]!, historyLoading: true },
      },
    }));
    useChat.getState().applyStreamEvent({
      streamId: 'session',
      kind: 'session',
      event: {
        type: 'run_started',
        sessionId: 's-guard',
        run: {
          id: 'run-loading',
          prompt: '加载中到达',
          turnId: 'turn-loading',
          startedAt: 3001,
          attachmentIds: [],
        },
      },
    } as never);

    expect(useChat.getState().byKey[sessionKey]!.messages).toHaveLength(0);
  });

  it('deduplicates a fallback bubble when user_message reconciles the optimistic bubble', () => {
    const base = {
      ...emptyChat('host::room', 'host'),
      messages: [
        {
          kind: 'user' as const,
          id: 'local-u1',
          text: '本端消息',
          commandId: 'cmd-1',
        },
        {
          kind: 'user' as const,
          id: 'turn-u-t1',
          text: '本端消息',
          turnId: 't1',
        },
      ],
    };
    const next = reduceRoomFrames(base, [
      frame('room:s1', null, 1, {
        type: 'user_message',
        messageId: 77,
        turnId: 't1',
        commandId: 'cmd-1',
        text: '本端消息',
        attachmentIds: [],
        createdAt: 1000,
      }),
    ]);

    expect(next.messages).toHaveLength(1);
    expect(next.messages[0]).toMatchObject({
      id: 'local-u1',
      turnId: 't1',
      serverMessageId: 77,
    });
  });

  it('keeps answers in the pending area until their run commits', () => {
    const base = emptyChat('host::room', 'host');
    const streaming = reduceRoomFrames(base, [
      frame('r1', 'a1', 1, { type: 'status', label: 'starting' }),
      frame('r2', 'a2', 1, { type: 'status', label: 'starting' }),
      frame('r1', 'a1', 2, { type: 'text_delta', delta: '审阅说' }),
      frame('r2', 'a2', 2, { type: 'text_delta', delta: '性能说' }),
      frame('r1', 'a1', 3, { type: 'text_delta', delta: '完了' }),
    ]);

    // While both are still running, the timeline must not grow.
    expect(streaming.messages).toHaveLength(0);
    expect(streaming.pendingAnswers.map((answer) => answer.runId)).toEqual(['r1', 'r2']);

    const text = (message: ChatMessage): string =>
      message.kind === 'assistant'
        ? message.blocks.map((block) => (block.kind === 'text' ? block.text : '')).join('')
        : '';
    expect(text(streaming.pendingAnswers[0]!.message)).toBe('审阅说完了');
    expect(text(streaming.pendingAnswers[1]!.message)).toBe('性能说');

    // r2 finishes first: it commits first, even though r1 started first.
    const next = reduceRoomFrames(streaming, [
      frame('r2', 'a2', 3, { type: 'status', label: 'succeeded', terminal: true }),
      frame('r1', 'a1', 4, { type: 'status', label: 'succeeded', terminal: true }),
    ]);
    expect(next.pendingAnswers).toHaveLength(0);
    // Both are complete, but presentation is serialized: they wait in the
    // display queue until the scheduler reveals them one by one.
    expect(next.displayQueue.map((answer) => answer.runId)).toEqual(['r2', 'r1']);
    expect(next.messages.filter((message) => message.kind === 'assistant')).toHaveLength(0);
  });

  it('never repaints the session runtime from a member agent frame', () => {
    const base = { ...emptyChat('host::room', 'host'), runtime: 'claude' };
    const next = reduceRoomFrames(base, [
      frame('r1', 'builtin-member', 1, { type: 'status', label: 'starting', runtime: 'builtin' }),
    ]);

    // The header names the leader; a supplementary agent's backend is local to
    // its own answer.
    expect(next.runtime).toBe('claude');
  });

  it('enqueues permission requests without inventing an answer card', () => {
    const base = emptyChat('host::room', 'host');
    const next = reduceRoomFrames(base, [
      frame('r1', 'a1', 1, {
        type: 'permission_request',
        permissionId: 'p1',
        toolName: 'Bash',
        toolInput: { command: 'ls' },
        status: 'pending',
      }),
    ]);

    expect(next.messages).toHaveLength(0);
    const pending = [next.permissions.active, ...next.permissions.queue].filter(Boolean);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.runId).toBe('r1');
  });
});

describe('room turns', () => {
  const roomKey = 'host::turn';
  beforeEach(() => {
    vi.mocked(connectionApi.streamStart).mockReset();
    vi.mocked(api.sendTurn).mockReset();
    useChat.setState({
      activeKey: roomKey,
      streamKeys: {},
      failedIds: [],
      byKey: { [roomKey]: { ...emptyChat(roomKey, 'host'), sessionId: 's-turn' } },
    });
  });

  it('does not send when the room stream cannot be opened', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({
      ok: false,
      httpCode: 500,
      apiCode: null,
      message: 'boom',
    } as never);

    await useChat.getState().sendTurn('hi', []);

    expect(api.sendTurn).not.toHaveBeenCalled();
    const chat = useChat.getState().byKey[roomKey]!;
    expect(chat.error).toContain('房间流');
    // The optimistic bubble stays visible even though the handshake failed.
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0]).toMatchObject({ kind: 'user', text: 'hi' });
    expect(chat.turnSending).toBe(false);
  });

  it('shows the user bubble before the room stream handshake completes', async () => {
    vi.mocked(api.sessionAgents).mockResolvedValue({
      ok: true,
      status: 200,
      data: { leaderId: 'a1', agents: [] },
    } as never);
    let release!: (value: unknown) => void;
    vi.mocked(connectionApi.streamStart).mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }) as never,
    );

    const sending = useChat.getState().sendTurn('hi', []);
    await vi.waitFor(() => {
      expect(useChat.getState().byKey[roomKey]!.messages).toHaveLength(1);
    });
    expect(useChat.getState().byKey[roomKey]!.turnSending).toBe(true);

    release({ ok: false, httpCode: 500, apiCode: null, message: 'boom' });
    await sending;
    expect(useChat.getState().byKey[roomKey]!.turnSending).toBe(false);
  });

  it('shows acknowledged tasks until their first run frame arrives', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: {
        turnId: 't1',
        tasks: [{ id: 'task-1', agentId: 'a1' }],
      },
    } as never);

    await useChat.getState().sendTurn('hi', []);
    expect(useChat.getState().byKey[roomKey]!.dispatchedTasks).toEqual([
      { taskId: 'task-1', agentId: 'a1' },
    ]);

    useChat.getState().applyStreamEvent({
      streamId: useChat.getState().byKey[roomKey]!.roomStreamId,
      kind: 'frames',
      frames: [{ runId: 'r1', seq: 1, taskId: 'task-1', agentId: 'a1', event: { type: 'status', label: 'starting' } }],
    } as never);
    expect(useChat.getState().byKey[roomKey]!.dispatchedTasks).toHaveLength(0);
  });

  it('skips the queued placeholder when a task frame beats the turn ack', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.sessionAgents).mockResolvedValue({
      ok: true,
      status: 200,
      data: { leaderId: 'a1', agents: [] },
    } as never);
    let release!: (value: unknown) => void;
    vi.mocked(api.sendTurn).mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }) as never,
    );

    const sending = useChat.getState().sendTurn('hi', []);
    await vi.waitFor(() => {
      expect(api.sendTurn).toHaveBeenCalled();
    });
    const streamId = useChat.getState().byKey[roomKey]!.roomStreamId;
    useChat.getState().applyStreamEvent({
      streamId,
      kind: 'frames',
      frames: [
        {
          runId: 'r1',
          seq: 1,
          taskId: 'task-1',
          agentId: 'a1',
          event: { type: 'status', label: 'starting' },
        },
      ],
    } as never);
    expect(useChat.getState().byKey[roomKey]!.pendingAnswers).toHaveLength(1);

    release({
      ok: true,
      status: 202,
      data: {
        turnId: 't1',
        tasks: [
          { id: 'task-1', agentId: 'a1' },
          { id: 'task-2', agentId: 'a2' },
        ],
      },
    });
    await sending;

    expect(useChat.getState().byKey[roomKey]!.dispatchedTasks).toEqual([
      { taskId: 'task-2', agentId: 'a2' },
    ]);
  });

  it('skips the queued placeholder even when a task finishes before the turn ack', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.sessionAgents).mockResolvedValue({
      ok: true,
      status: 200,
      data: { leaderId: 'a1', agents: [] },
    } as never);
    let release!: (value: unknown) => void;
    vi.mocked(api.sendTurn).mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }) as never,
    );

    const sending = useChat.getState().sendTurn('hi', []);
    await vi.waitFor(() => {
      expect(api.sendTurn).toHaveBeenCalled();
    });
    const streamId = useChat.getState().byKey[roomKey]!.roomStreamId;
    // Task-1 completes (terminal) and drains out of `displayQueue` into
    // `messages` before `sendTurn` resolves.
    useChat.getState().applyStreamEvent({
      streamId,
      kind: 'frames',
      frames: [
        {
          runId: 'r1',
          seq: 1,
          taskId: 'task-1',
          agentId: 'a1',
          event: { type: 'text', delta: 'done' },
        },
        {
          runId: 'r1',
          seq: 2,
          taskId: 'task-1',
          agentId: 'a1',
          event: { type: 'status', label: 'completed', terminal: true },
        },
      ],
    } as never);

    release({
      ok: true,
      status: 202,
      data: {
        turnId: 't1',
        tasks: [
          { id: 'task-1', agentId: 'a1' },
          { id: 'task-2', agentId: 'a2' },
        ],
      },
    });
    await sending;

    expect(useChat.getState().byKey[roomKey]!.dispatchedTasks).toEqual([
      { taskId: 'task-2', agentId: 'a2' },
    ]);
  });

  it('merges dispatchedTasks across concurrent turns without dropping earlier queued tasks', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.sendTurn)
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        data: { turnId: 't1', tasks: [{ id: 'task-1', agentId: 'a1' }] },
      } as never)
      .mockResolvedValueOnce({
        ok: true,
        status: 202,
        data: { turnId: 't2', tasks: [{ id: 'task-2', agentId: 'a2' }] },
      } as never);

    await useChat.getState().sendTurn('first', []);
    await useChat.getState().sendTurn('@a2 second', ['a2']);

    expect(useChat.getState().byKey[roomKey]!.dispatchedTasks).toEqual([
      { taskId: 'task-1', agentId: 'a1' },
      { taskId: 'task-2', agentId: 'a2' },
    ]);
  });

  it('preserves a failed room run error when status: failed follows terminal error', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: { turnId: 't1', tasks: [{ id: 'task-1', agentId: 'reviewer' }] },
    } as never);

    await useChat.getState().sendTurn('@审阅 check', ['reviewer']);
    const streamId = useChat.getState().byKey[roomKey]!.roomStreamId;

    useChat.getState().applyStreamEvent({
      streamId,
      kind: 'frames',
      frames: [
        { runId: 'r-fail', seq: 1, taskId: 'task-1', agentId: 'reviewer', event: { type: 'status', label: 'starting' } },
        { runId: 'r-fail', seq: 2, taskId: 'task-1', agentId: 'reviewer', event: { type: 'error', code: 'run_failed', message: 'provider auth failed', terminal: true } },
        { runId: 'r-fail', seq: 3, taskId: 'task-1', agentId: 'reviewer', event: { type: 'status', label: 'failed', terminal: true } },
      ],
    } as never);

    const state = useChat.getState().byKey[roomKey]!;
    const card =
      state.messages.find((m) => m.kind === 'assistant' && m.runId === 'r-fail') ??
      state.displayQueue.find((a) => a.runId === 'r-fail')?.message;
    expect(card?.kind).toBe('assistant');
    if (card?.kind === 'assistant') {
      expect(card.error).toBe('provider auth failed');
      expect(card.done).toBe(true);
    }
  });

  it('stamps the turn onto the question so hints cannot duplicate it', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: { turnId: 't1', tasks: [] },
    } as never);

    await useChat.getState().sendTurn('hi', []);

    expect(api.sendTurn).toHaveBeenCalledTimes(1);
    const chat = useChat.getState().byKey[roomKey]!;
    expect(chat.messages).toHaveLength(1);
    expect(chat.messages[0]).toMatchObject({ kind: 'user', text: 'hi', turnId: 't1' });
    expect(chat.roomStreamId).toBeTruthy();
  });

  it('sends attachments with an @ mention and keeps them on the question', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: { turnId: 't1', tasks: [] },
    } as never);

    await useChat.getState().sendTurn('看这张图', ['a1'], ['img-1']);

    expect(api.sendTurn).toHaveBeenCalledWith(
      's-turn',
      '看这张图',
      ['a1'],
      expect.any(String),
      ['img-1'],
      null,
      'host',
    );
    expect(useChat.getState().byKey[roomKey]!.messages[0]).toMatchObject({
      kind: 'user',
      text: '看这张图',
      attachmentIds: ['img-1'],
    });
  });

  it('lets an image-only room send reuse the single-chat fallback prompt', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);
    vi.mocked(api.sendTurn).mockResolvedValue({
      ok: true,
      status: 202,
      data: { turnId: 't1', tasks: [] },
    } as never);

    await useChat.getState().sendTurn('', [], ['img-1']);

    expect(api.sendTurn).toHaveBeenCalledWith(
      's-turn',
      '请查看这些图片。',
      [],
      expect.any(String),
      ['img-1'],
      null,
      'host',
    );
  });
});

describe('stopping a room', () => {
  it('cancels every run on the daemon and finalizes what is on screen', async () => {
    const roomKey = 'host::stop-room';
    vi.mocked(api.cancelSessionRuns).mockResolvedValue({ ok: true, cancelled: 2 } as never);
    useChat.setState({
      activeKey: roomKey,
      streamKeys: { room: roomKey },
      failedIds: [],
      byKey: {
        [roomKey]: {
          ...emptyChat(roomKey, 'host'),
          sessionId: 's-stop',
          roomStreamId: 'room',
          leaderAgentId: 'a1',
          messages: [
            { kind: 'user', id: 'u1', text: 'hi' },
            {
              kind: 'assistant',
              id: 'a1msg',
              runId: 'r1',
              agentId: 'a1',
              done: false,
              error: null,
              usage: null,
              blocks: [{ kind: 'text', text: '主答中' }],
            },
          ],
          pendingAnswers: [
            {
              runId: 'r2',
              agentId: 'a2',
              message: {
                kind: 'assistant',
                id: 'a2msg',
                runId: 'r2',
                agentId: 'a2',
                done: false,
                error: null,
                usage: null,
                blocks: [{ kind: 'text', text: '补充中' }],
              },
            },
          ],
        },
      },
    });

    useChat.getState().stop();
    await vi.waitFor(() => expect(api.cancelSessionRuns).toHaveBeenCalledWith('s-stop'));

    const chat = useChat.getState().byKey[roomKey]!;
    expect(chat.roomStreamId).toBe('room');
    expect(chat.pendingAnswers).toHaveLength(0);
    expect(chat.messages.filter((message) => message.kind === 'assistant').every((message) =>
      message.kind === 'assistant' ? message.done : true,
    )).toBe(true);
    // The in-flight answer keeps its streamed content: it lands in the
    // transcript finalized, instead of vanishing until the terminal frame
    // replaces it with an empty card.
    const assistants = chat.messages.filter((message) => message.kind === 'assistant');
    expect(assistants.map((message) => (message.kind === 'assistant' ? message.runId : null))).toEqual([
      'r1',
      'r2',
    ]);
    expect(assistants[1]).toMatchObject({ done: true, blocks: [{ kind: 'text', text: '补充中' }] });
  });
});

describe('double submit', () => {
  const roomKey = 'host::double';
  beforeEach(() => {
    vi.mocked(connectionApi.streamStart).mockReset();
    vi.mocked(api.sendTurn).mockReset();
    useChat.setState({
      activeKey: roomKey,
      streamKeys: {},
      failedIds: [],
      byKey: { [roomKey]: { ...emptyChat(roomKey, 'host'), sessionId: 's-double' } },
    });
  });

  it('ignores a second send while the first turn request is in flight', async () => {
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);
    let release!: (value: unknown) => void;
    vi.mocked(api.sendTurn).mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }) as never,
    );

    const first = useChat.getState().sendTurn('hi', []);
    await vi.waitFor(() => expect(api.sendTurn).toHaveBeenCalledTimes(1));
    await useChat.getState().sendTurn('hi', []);
    expect(api.sendTurn).toHaveBeenCalledTimes(1);

    release({ ok: true, status: 202, data: { turnId: 't1', tasks: [] } });
    await first;
    expect(useChat.getState().byKey[roomKey]!.messages).toHaveLength(1);
  });
});

describe('leader streaming', () => {
  const frame = (runId: string, agentId: string | null, seq: number, event: unknown) =>
    ({ runId, seq, agentId, event }) as never;

  it('keeps every streaming agent in the live area until it commits', () => {
    const base = { ...emptyChat('host::leader', 'host'), leaderAgentId: 'a1' };
    const streaming = reduceRoomFrames(base, [
      frame('r1', 'a1', 1, { type: 'status', label: 'starting' }),
      frame('r2', 'a2', 1, { type: 'status', label: 'starting' }),
      frame('r1', 'a1', 2, { type: 'text_delta', delta: '主答' }),
      frame('r2', 'a2', 2, { type: 'text_delta', delta: '补充' }),
    ]);

    expect(streaming.messages.filter((message) => message.kind === 'assistant')).toHaveLength(0);
    expect(streaming.pendingAnswers.map((answer) => answer.runId)).toEqual(['r1', 'r2']);

    const next = reduceRoomFrames(streaming, [
      frame('r1', 'a1', 3, { type: 'status', label: 'succeeded', terminal: true }),
      frame('r2', 'a2', 3, { type: 'status', label: 'succeeded', terminal: true }),
    ]);
    expect(next.pendingAnswers).toHaveLength(0);
    expect(next.messages.filter((message) => message.kind === 'assistant')).toHaveLength(0);
    expect(next.displayQueue.map((answer) => answer.runId)).toEqual(['r1', 'r2']);
  });

  it('hydrates a partial history card instead of duplicating a non-leader answer', () => {
    const base = {
      ...emptyChat('host::hydrate', 'host'),
      leaderAgentId: 'a1',
      messages: [
        { kind: 'user' as const, id: 'u1', text: '看图' },
        {
          kind: 'assistant' as const,
          id: 'a2msg',
          runId: 'r2',
          agentId: 'a2',
          done: false,
          error: null,
          usage: null,
          blocks: [{ kind: 'text' as const, text: '前缀' }],
        },
      ],
    };
    const streaming = reduceRoomFrames(base, [
      frame('r2', 'a2', 2, { type: 'text_delta', delta: '补充' }),
    ]);
    expect(streaming.messages.filter((message) => message.kind === 'assistant')).toHaveLength(0);
    expect(streaming.pendingAnswers).toHaveLength(1);
    expect(streaming.pendingAnswers[0]!.message.blocks).toEqual([
      { kind: 'text', text: '前缀补充' },
    ]);

    const done = reduceRoomFrames(streaming, [
      frame('r2', 'a2', 3, { type: 'status', label: 'succeeded', terminal: true }),
    ]);
    expect(done.messages.filter((message) => message.kind === 'assistant')).toHaveLength(0);
    expect(done.displayQueue).toHaveLength(1);
    expect(done.displayQueue[0]!.message).toMatchObject({ runId: 'r2', done: true });
  });

  it('reveals completed answers one at a time after the live speaker stops', () => {
    vi.useFakeTimers();
    try {
      const key = 'host::display-queue';
      const base = {
        ...emptyChat(key, 'host'),
        sessionId: 's-display',
        roomStreamId: 'room-display',
        leaderAgentId: 'a1',
        displayQueue: [
          {
            runId: 'r2',
            agentId: 'a2',
            message: {
              kind: 'assistant' as const,
              id: 'a2m',
              blocks: [{ kind: 'text' as const, text: 'B' }],
              usage: null,
              error: null,
              done: true,
              runId: 'r2',
              agentId: 'a2',
            },
          },
          {
            runId: 'r3',
            agentId: 'a3',
            message: {
              kind: 'assistant' as const,
              id: 'a3m',
              blocks: [{ kind: 'text' as const, text: 'C' }],
              usage: null,
              error: null,
              done: true,
              runId: 'r3',
              agentId: 'a3',
            },
          },
        ],
      };
      useChat.setState({
        activeKey: key,
        streamKeys: { 'room-display': key },
        failedIds: [],
        byKey: { [key]: base },
      });

      useChat.getState().applyStreamEvent({
        streamId: 'room-display',
        kind: 'frames',
        frames: [],
      } as never);
      let chat = useChat.getState().byKey[key]!;
      expect(
        chat.messages
          .filter((message) => message.kind === 'assistant')
          .map((message) => (message.kind === 'assistant' ? message.runId : null)),
      ).toEqual(['r2']);
      expect(chat.displayQueue.map((answer) => answer.runId)).toEqual(['r3']);

      vi.advanceTimersByTime(300);
      chat = useChat.getState().byKey[key]!;
      expect(
        chat.messages
          .filter((message) => message.kind === 'assistant')
          .map((message) => (message.kind === 'assistant' ? message.runId : null)),
      ).toEqual(['r2', 'r3']);
      expect(chat.displayQueue).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds a completed non-leader until the live leader finishes, then shows it', () => {
    const key = 'host::wait-leader';
    const leaderMessage = {
      kind: 'assistant' as const,
      id: 'leader-msg',
      runId: 'r1',
      agentId: 'a1',
      done: false,
      error: null,
      usage: null,
      blocks: [{ kind: 'text' as const, text: '主答中' }],
    };
    const pendingMessage = {
      kind: 'assistant' as const,
      id: 'member-msg',
      runId: 'r2',
      agentId: 'a2',
      done: false,
      error: null,
      usage: null,
      blocks: [{ kind: 'text' as const, text: '补充完成' }],
    };
    useChat.setState({
      activeKey: key,
      streamKeys: { room: key },
      failedIds: [],
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's-wait',
          roomStreamId: 'room',
          leaderAgentId: 'a1',
          messages: [{ kind: 'user', id: 'u1', text: '开始' }, leaderMessage],
          pendingAnswers: [{ runId: 'r2', agentId: 'a2', message: pendingMessage }],
        },
      },
    });

    useChat.getState().applyStreamEvent({
      streamId: 'room',
      kind: 'frames',
      frames: [
        frame('r2', 'a2', 3, { type: 'status', label: 'succeeded', terminal: true }),
      ],
    } as never);
    let chat = useChat.getState().byKey[key]!;
    expect(chat.displayQueue.map((answer) => answer.runId)).toEqual(['r2']);
    expect(chat.messages.some((message) => message.kind === 'assistant' && message.runId === 'r2')).toBe(false);

    useChat.getState().applyStreamEvent({
      streamId: 'room',
      kind: 'frames',
      frames: [
        frame('r1', 'a1', 4, { type: 'status', label: 'succeeded', terminal: true }),
      ],
    } as never);
    chat = useChat.getState().byKey[key]!;
    expect(
      chat.messages
        .filter((message) => message.kind === 'assistant')
        .map((message) => (message.kind === 'assistant' ? message.runId : null)),
    ).toEqual(['r2']);
    expect(chat.displayQueue.map((answer) => answer.runId)).toEqual(['r1']);
  });

  it('does not let a live assistant-tab answer hold a completed answer back', () => {
    const key = 'host::decoupled';
    const liveMessage = {
      kind: 'assistant' as const,
      id: 'live-msg',
      runId: 'r1',
      agentId: 'a1',
      done: false,
      error: null,
      usage: null,
      blocks: [{ kind: 'text' as const, text: '还在说' }],
    };
    useChat.setState({
      activeKey: key,
      streamKeys: { room: key },
      failedIds: [],
      byKey: {
        [key]: {
          ...emptyChat(key, 'host'),
          sessionId: 's-decoupled',
          roomStreamId: 'room',
          leaderAgentId: 'a1',
          messages: [{ kind: 'user', id: 'u1', text: '开始' }],
          // A room answer is live, but only in the assistant tab — the
          // transcript is not writing anything.
          pendingAnswers: [{ runId: 'r1', agentId: 'a1', message: liveMessage }],
        },
      },
    });

    useChat.getState().applyStreamEvent({
      streamId: 'room',
      kind: 'frames',
      frames: [frame('r2', 'a2', 3, { type: 'status', label: 'succeeded', terminal: true })],
    } as never);

    const chat = useChat.getState().byKey[key]!;
    expect(
      chat.messages
        .filter((message) => message.kind === 'assistant')
        .map((message) => (message.kind === 'assistant' ? message.runId : null)),
    ).toEqual(['r2']);
    expect(chat.pendingAnswers.map((answer) => answer.runId)).toEqual(['r1']);
  });

  it('does not move a live answer into the transcript when the roster arrives', () => {
    const key = 'host::late';
    const base = emptyChat(key, 'host');
    const streaming = reduceRoomFrames(base, [
      frame('r1', 'a1', 1, { type: 'status', label: 'starting' }),
      frame('r1', 'a1', 2, { type: 'text_delta', delta: '主答' }),
    ]);
    expect(streaming.messages).toHaveLength(0);
    expect(streaming.pendingAnswers).toHaveLength(1);

    useChat.setState({ activeKey: key, byKey: { [key]: streaming } });
    useChat.getState().setLeaderAgentId('a1');

    const chat = useChat.getState().byKey[key]!;
    expect(chat.leaderAgentId).toBe('a1');
    expect(chat.pendingAnswers).toHaveLength(1);
    expect(chat.messages).toHaveLength(0);
  });
});

describe('room stream teardown', () => {
  const roomKey = 'host::teardown';
  beforeEach(() => {
    vi.mocked(connectionApi.streamStart).mockReset();
    useChat.setState({
      activeKey: roomKey,
      streamKeys: { room: roomKey },
      failedIds: [],
      byKey: {
        [roomKey]: {
          ...emptyChat(roomKey, 'host'),
          sessionId: 's-teardown',
          leaderAgentId: 'a1',
          roomStreamId: 'room',
          messages: [
            { kind: 'user', id: 'u1', text: 'hi' },
            {
              kind: 'assistant',
              id: 'a1msg',
              blocks: [{ kind: 'text', text: '主答中' }],
              usage: null,
              error: null,
              done: false,
              runId: 'r1',
              agentId: 'a1',
            },
          ],
          pendingAnswers: [
            {
              runId: 'r2',
              agentId: 'a2',
              message: {
                kind: 'assistant',
                id: 'a2msg',
                blocks: [{ kind: 'text', text: '补充中' }],
                usage: null,
                error: null,
                done: false,
                runId: 'r2',
                agentId: 'a2',
              },
            },
          ],
        },
      },
    });
  });

  it('finalizes the leader card and flushes pending when the room stream dies', () => {
    useChat.getState().applyStreamEvent({
      streamId: 'room',
      kind: 'done',
      outcome: 'giveup',
      httpCode: 401,
      apiCode: 'unauthorized',
      message: 'nope',
    } as never);

    const chat = useChat.getState().byKey[roomKey]!;
    expect(chat.roomStreamId).toBeNull();
    expect(chat.pendingAnswers).toHaveLength(0);
    expect(chat.messages.filter((message) => message.kind === 'assistant').every((message) =>
      message.kind === 'assistant' ? message.done : true,
    )).toBe(true);
  });
});

describe('leader discovery', () => {
  const roomKey = 'host::discover';
  beforeEach(() => {
    vi.mocked(connectionApi.streamStart).mockReset();
    vi.mocked(api.sessionAgents).mockReset();
    useChat.setState({
      activeKey: roomKey,
      streamKeys: {},
      failedIds: [],
      byKey: {
        [roomKey]: {
          ...emptyChat(roomKey, 'host'),
          sessionId: 's-discover',
          pendingAnswers: [
            {
              runId: 'r1',
              agentId: 'a1',
              message: {
                kind: 'assistant',
                id: 'm1',
                blocks: [{ kind: 'text', text: '主答' }],
                usage: null,
                error: null,
                done: false,
                runId: 'r1',
                agentId: 'a1',
              },
            },
          ],
        },
      },
    });
  });

  it('learns the leader before opening the stream and promotes its pending card', async () => {
    vi.mocked(api.sessionAgents).mockResolvedValue({
      ok: true,
      status: 200,
      data: { leaderId: 'a1', agents: [] },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await expect(useChat.getState().ensureRoomStream()).resolves.toBe(true);

    const chat = useChat.getState().byKey[roomKey]!;
    expect(chat.leaderAgentId).toBe('a1');
    expect(chat.pendingAnswers).toHaveLength(1);
    expect(chat.messages.filter((message) => message.kind === 'assistant')).toHaveLength(0);
  });
});

describe('re-opening a session with a pending approval', () => {
  it('keeps a committed user message that has no run in the history snapshot yet', async () => {
    const oldRun = {
      id: 'run-old',
      status: 'succeeded',
      prompt: '旧问题',
      startedAt: 10,
      endedAt: 20,
      turnId: 'turn-old',
      taskId: 'task-old',
      agentId: 'a1',
      attachmentIds: [],
      answerCommittedSeq: 2,
    } as unknown as RunDto;
    vi.mocked(api.session).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        session: {
          id: 's-race',
          title: '切换中的会话',
          runtime: 'codex',
          cwd: '/w',
          permissionMode: 'auto' as const,
          running: false,
          runningRunId: null,
        },
        runs: [oldRun],
        messages: [
          {
            id: 10,
            role: 'user',
            content: '旧问题',
            created_at: 10,
            committed_seq: 1,
            turn_id: 'turn-old',
          },
          {
            id: 11,
            role: 'assistant',
            content: '旧回答',
            created_at: 20,
            committed_seq: 2,
            turn_id: 'turn-old',
            task_id: 'task-old',
            agent_id: 'a1',
          },
          {
            id: 12,
            role: 'user',
            content: '刚发但 run 还没进入快照',
            created_at: 30,
            committed_seq: 3,
            turn_id: null,
          },
        ],
      },
    } as never);
    vi.mocked(api.runEvents).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        runId: 'run-old',
        events: [
          { runId: 'run-old', seq: 1, event: { type: 'text_delta', delta: '旧回答' } },
          {
            runId: 'run-old',
            seq: 2,
            event: { type: 'status', label: 'succeeded', terminal: true },
          },
        ],
      },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's-race');

    const messages = useChat.getState().byKey['host::s-race']!.messages;
    expect(
      messages
        .filter((message) => message.kind === 'user')
        .map((message) => (message.kind === 'user' ? message.text : '')),
    ).toEqual(['旧问题', '刚发但 run 还没进入快照']);
    expect(messages.filter((message) => message.kind === 'assistant')).toHaveLength(1);
  });

  it('restores user bubbles for non-turn /api/chat runs and legacy rows', async () => {
    const chatRun = {
      id: 'run-chat-1',
      status: 'succeeded',
      prompt: '手机端发出的问题',
      startedAt: 100,
      endedAt: 120,
      turnId: null,
      taskId: null,
      agentId: 'a1',
      attachmentIds: [],
      answerCommittedSeq: null,
    } as unknown as RunDto;
    vi.mocked(api.session).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        session: {
          id: 's-chat',
          title: '移动端会话',
          runtime: 'codex',
          cwd: '/w',
          permissionMode: 'auto' as const,
          running: false,
          runningRunId: null,
        },
        runs: [chatRun],
        messages: [
          { id: 1, role: 'user', content: '手机端发出的问题', created_at: 100, committed_seq: null },
          { id: 2, role: 'assistant', content: '手机端回答', created_at: 120, committed_seq: null },
        ],
      },
    } as never);
    vi.mocked(api.runEvents).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        runId: 'run-chat-1',
        events: [
          { runId: 'run-chat-1', seq: 1, event: { type: 'text_delta', delta: '手机端回答' } },
          { runId: 'run-chat-1', seq: 2, event: { type: 'status', label: 'succeeded', terminal: true } },
        ],
      },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's-chat');

    const messages = useChat.getState().byKey['host::s-chat']!.messages;
    expect(messages.map((message) => message.kind)).toEqual(['user', 'assistant']);
    expect(messages[0]).toMatchObject({ kind: 'user', text: '手机端发出的问题', runId: 'run-chat-1' });
  });

  it('keeps a failed room run attached to its own turn instead of moving it to the bottom', async () => {
    const failedRun = {
      id: 'run-fail',
      status: 'failed',
      prompt: '第一轮问题',
      startedAt: 10,
      endedAt: 15,
      turnId: 'turn-1',
      taskId: 'task-1',
      agentId: 'a1',
      attachmentIds: [],
      answerCommittedSeq: null,
    } as unknown as RunDto;
    const okRun = {
      id: 'run-ok',
      status: 'succeeded',
      prompt: '第二轮问题',
      startedAt: 20,
      endedAt: 30,
      turnId: 'turn-2',
      taskId: 'task-2',
      agentId: 'a1',
      attachmentIds: [],
      answerCommittedSeq: 3,
    } as unknown as RunDto;
    vi.mocked(api.session).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        session: {
          id: 's-order',
          title: '顺序测试',
          runtime: 'codex',
          cwd: '/w',
          permissionMode: 'auto' as const,
          running: false,
          runningRunId: null,
        },
        runs: [failedRun, okRun],
        messages: [
          { id: 1, role: 'user', content: '第一轮问题', created_at: 10, committed_seq: 1, turn_id: 'turn-1' },
          { id: 2, role: 'user', content: '第二轮问题', created_at: 20, committed_seq: 2, turn_id: 'turn-2' },
          {
            id: 3,
            role: 'assistant',
            content: '第二轮回答',
            created_at: 30,
            committed_seq: 3,
            turn_id: 'turn-2',
            task_id: 'task-2',
            agent_id: 'a1',
          },
        ],
      },
    } as never);
    vi.mocked(api.runEvents).mockImplementation(async (runId) => ({
      ok: true,
      status: 200,
      data: {
        runId,
        events:
          runId === 'run-fail'
            ? [{ runId, seq: 1, event: { type: 'error', message: 'boom', terminal: true } }]
            : [
                { runId, seq: 1, event: { type: 'text_delta', delta: '第二轮回答' } },
                { runId, seq: 2, event: { type: 'status', label: 'succeeded', terminal: true } },
              ],
      },
    }) as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's-order');

    const messages = useChat.getState().byKey['host::s-order']!.messages;
    expect(
      messages.map((message) =>
        message.kind === 'user'
          ? `u:${message.text}`
          : message.kind === 'divider'
            ? `d:${message.label}`
            : `a:${message.runId}`,
      ),
    ).toEqual(['u:第一轮问题', 'a:run-fail', 'u:第二轮问题', 'a:run-ok']);
  });

  it('does not duplicate a historical assistant reply when run.taskId is null', async () => {
    const legacyRoomRun = {
      id: 'run-legacy-room',
      status: 'succeeded',
      prompt: '提交代码',
      startedAt: 100,
      endedAt: 120,
      turnId: 'turn-dec7',
      taskId: null,
      agentId: 'a1',
      attachmentIds: [],
      answerCommittedSeq: null,
    } as unknown as RunDto;
    vi.mocked(api.session).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        session: {
          id: 's-dec7',
          title: '历史会话',
          runtime: 'claude',
          cwd: '/w',
          permissionMode: 'auto' as const,
          running: false,
          runningRunId: null,
        },
        runs: [legacyRoomRun],
        messages: [
          { id: 1, role: 'user', content: '提交代码', created_at: 100, committed_seq: 1, turn_id: 'turn-dec7' },
          {
            id: 2,
            role: 'assistant',
            content: '已提交，分两条',
            created_at: 120,
            committed_seq: 2,
            turn_id: 'turn-dec7',
            task_id: 'task-dec7',
            agent_id: 'a1',
          },
        ],
      },
    } as never);
    vi.mocked(api.runEvents).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        runId: 'run-legacy-room',
        events: [
          { runId: 'run-legacy-room', seq: 1, event: { type: 'text_delta', delta: '已提交，分两条' } },
          { runId: 'run-legacy-room', seq: 2, event: { type: 'status', label: 'succeeded', terminal: true } },
        ],
      },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's-dec7');

    const messages = useChat.getState().byKey['host::s-dec7']!.messages;
    expect(messages.map((message) => message.kind)).toEqual(['user', 'assistant']);
    expect(messages[1]).toMatchObject({ kind: 'assistant', runId: 'run-legacy-room' });
  });

  it('restores the request the run is still blocked on', async () => {
    // A turn run (room-owned): opening a session does not attach a per-run
    // stream, so the room cursor skips the approval the run is waiting on.
    const running = {
      id: 'run-1',
      status: 'running',
      prompt: '整理方案',
      startedAt: 1,
      turnId: 'turn-1',
      agentId: 'a1',
      attachmentIds: [],
      answerCommittedSeq: null,
    } as unknown as RunDto;
    vi.mocked(api.session).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        session: {
          id: 's',
          title: '审阅远程代理方案',
          runtime: 'codex',
          cwd: '/w',
          permissionMode: 'auto' as const,
          running: true,
          runningRunId: 'run-1',
        },
        messages: [],
        runs: [running],
      },
    } as never);
    vi.mocked(api.runEvents).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        runId: 'run-1',
        events: [
          {
            runId: 'run-1',
            seq: 1,
            roomSeq: 10,
            event: { type: 'tool_use', id: 'c1', name: 'Edit', input: { changes: [] } },
          },
          {
            runId: 'run-1',
            seq: 2,
            roomSeq: 11,
            event: {
              type: 'permission_request',
              permissionId: 'p1',
              toolName: 'Edit',
              toolInput: { changes: [] },
              status: 'pending',
            },
          },
        ],
      },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's');

    const chat = useChat.getState().byKey['host::s']!;
    expect(chat.permissions.active).toMatchObject({
      permissionId: 'p1',
      runId: 'run-1',
      toolName: 'Edit',
      status: 'pending',
    });
  });

  it('ignores a stale pending row left by a run that already ended', async () => {
    const ended = {
      id: 'run-1',
      status: 'succeeded',
      prompt: '整理方案',
      startedAt: 1,
      turnId: 'turn-1',
      agentId: 'a1',
      attachmentIds: [],
      answerCommittedSeq: 2,
    } as unknown as RunDto;
    vi.mocked(api.session).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        session: {
          id: 's',
          title: 't',
          runtime: 'codex',
          cwd: '/w',
          permissionMode: 'auto' as const,
          running: false,
          runningRunId: null,
        },
        messages: [],
        runs: [ended],
      },
    } as never);
    vi.mocked(api.runEvents).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        runId: 'run-1',
        events: [
          {
            runId: 'run-1',
            seq: 1,
            roomSeq: 10,
            event: {
              type: 'permission_request',
              permissionId: 'p1',
              toolName: 'Edit',
              toolInput: {},
              status: 'pending',
            },
          },
        ],
      },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's');

    expect(useChat.getState().byKey['host::s']!.permissions.active).toBeNull();
  });

  it('renders a lone legacy context_reset row as a divider instead of an assistant bubble', async () => {
    vi.mocked(api.session).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        session: {
          id: 's-reset-only',
          title: '审阅',
          runtime: 'claude',
          cwd: '/w',
          permissionMode: 'auto' as const,
          running: false,
          runningRunId: null,
          directAgentId: 'bot-1',
          directAgentName: '审阅',
        },
        runs: [],
        messages: [
          {
            id: 9,
            role: 'system',
            content: 'context_reset',
            created_at: 1000,
            committed_seq: null,
          },
        ],
      },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's-reset-only');

    const messages = useChat.getState().byKey['host::s-reset-only']!.messages;
    expect(messages).toEqual([
      expect.objectContaining({ kind: 'divider', label: '上下文已清空' }),
    ]);
  });

  it('preserves partial output for uncommitted cancelled runs outside the 25-run window', async () => {
    const cancelledOld = {
      id: 'run-cancelled-old',
      status: 'cancelled',
      prompt: 'old cancelled prompt',
      startedAt: 1,
      endedAt: 2,
      turnId: 'turn-cancelled-old',
      agentId: 'a1',
      attachmentIds: [],
      answerCommittedSeq: null,
    } as unknown as RunDto;
    const recentRuns = Array.from({ length: 26 }, (_, i) => ({
      id: `run-ok-${i}`,
      status: 'completed',
      prompt: `q-${i}`,
      startedAt: 100 + i * 10,
      endedAt: 105 + i * 10,
      turnId: `turn-${i}`,
      agentId: 'a1',
      attachmentIds: [],
      answerCommittedSeq: i * 2 + 2,
    })) as unknown as RunDto[];
    const committedRows = [
      { id: 1, role: 'user', content: 'old cancelled prompt', created_at: 1, committed_seq: 1, turn_id: 'turn-cancelled-old' },
      ...recentRuns.flatMap((run, i) => [
        { id: 10 + i * 2, role: 'user', content: run.prompt, created_at: run.startedAt, committed_seq: i * 2 + 10, turn_id: run.turnId },
        { id: 11 + i * 2, role: 'assistant', content: `a-${i}`, created_at: run.endedAt, committed_seq: i * 2 + 11, turn_id: run.turnId, agent_id: 'a1' },
      ]),
    ];

    vi.mocked(api.session).mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        session: {
          id: 's-long',
          title: '长会话',
          runtime: 'claude',
          cwd: '/w',
          permissionMode: 'auto' as const,
          running: false,
          runningRunId: null,
        },
        runs: [cancelledOld, ...recentRuns],
        messages: committedRows,
      },
    } as never);
    vi.mocked(api.runEvents).mockImplementation(async (runId) => ({
      ok: true,
      status: 200,
      data: {
        runId,
        events:
          runId === 'run-cancelled-old'
            ? [{ runId, seq: 1, event: { type: 'text_delta', delta: '取消前的半截输出' } }]
            : [{ runId, seq: 1, event: { type: 'text_delta', delta: 'ok' } }],
      },
    }) as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's-long');

    const messages = useChat.getState().byKey['host::s-long']!.messages;
    const oldAssistant = messages.find(
      (m) => m.kind === 'assistant' && m.runId === 'run-cancelled-old',
    );
    expect(oldAssistant).toBeDefined();
    expect(oldAssistant?.kind === 'assistant' ? oldAssistant.blocks : []).toEqual([
      expect.objectContaining({ kind: 'text', text: '取消前的半截输出' }),
    ]);
  });
});

describe('chat history pagination & batch run events', () => {
  it('loads the initial 20-message page via runEventsBatch and prepends older pages without duplicating runs', async () => {
    vi.mocked(api.session).mockResolvedValue({
      ok: true,
      data: {
        session: {
          id: 's-page',
          runtime: 'builtin',
          workspaceId: 'ws-1',
          permissionMode: 'auto' as const,
          model: null,
          modelParameters: null,
          cwd: '/tmp',
          title: 'paged',
          createdAt: 1,
          lastActiveAt: 2,
          running: false,
          runningRunId: null,
        },
        roomSeq: 50,
        hasMore: true,
        nextBeforeSeq: 11,
        messages: [
          { id: 11, role: 'user', content: 'q2', created_at: 20, committed_seq: 11, turn_id: 't2', task_id: null, agent_id: null },
          { id: 12, role: 'assistant', content: 'a2', created_at: 21, committed_seq: 12, turn_id: 't2', task_id: 'task-2', agent_id: 'bot-1' },
        ],
        runs: [
          {
            id: 'run-2',
            sessionId: 's-page',
            workspaceId: 'ws-1',
            runtime: 'builtin',
            model: null,
            modelParameters: null,
            status: 'completed',
            prompt: 'q2',
            attachmentIds: [],
            startedAt: 20,
            endedAt: 21,
            exitCode: 0,
            error: null,
            taskId: 'task-2',
            turnId: 't2',
            agentId: 'bot-1',
            answerCommittedSeq: 12,
          },
        ],
      },
    } as never);
    vi.mocked(api.runEventsBatch).mockResolvedValueOnce({
      ok: true,
      data: {
        eventsByRunId: {
          'run-2': [
            { runId: 'run-2', seq: 1, roomSeq: 50, event: { type: 'text_delta', text: 'a2 rich' } },
          ],
        },
      },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's-page');
    const chatAfterOpen = useChat.getState().byKey['host::s-page']!;
    expect(api.session).toHaveBeenCalledWith('s-page', { limit: 20 });
    expect(api.runEventsBatch).toHaveBeenCalledWith(['run-2']);
    expect(chatAfterOpen.hasMoreHistory).toBe(true);
    expect(chatAfterOpen.nextBeforeSeq).toBe(11);
    expect(chatAfterOpen.messages).toHaveLength(2);

    vi.mocked(api.sessionMessages).mockResolvedValueOnce({
      ok: true,
      data: {
        hasMore: false,
        nextBeforeSeq: null,
        messages: [
          { id: 1, role: 'user', content: 'q1', created_at: 10, committed_seq: 1, turn_id: 't1', task_id: null, agent_id: null },
          { id: 2, role: 'assistant', content: 'a1', created_at: 11, committed_seq: 2, turn_id: 't1', task_id: 'task-1', agent_id: 'bot-1' },
        ],
        runs: [
          {
            id: 'run-1',
            sessionId: 's-page',
            workspaceId: 'ws-1',
            runtime: 'builtin',
            model: null,
            modelParameters: null,
            status: 'completed',
            prompt: 'q1',
            attachmentIds: [],
            startedAt: 10,
            endedAt: 11,
            exitCode: 0,
            error: null,
            taskId: 'task-1',
            turnId: 't1',
            agentId: 'bot-1',
            answerCommittedSeq: 2,
          },
        ],
      },
    } as never);
    vi.mocked(api.runEventsBatch).mockResolvedValueOnce({
      ok: true,
      data: {
        eventsByRunId: {
          'run-1': [
            { runId: 'run-1', seq: 1, roomSeq: 10, event: { type: 'text_delta', text: 'a1 rich' } },
          ],
        },
      },
    } as never);

    await useChat.getState().loadMoreHistory('host::s-page');
    const chatAfterPage = useChat.getState().byKey['host::s-page']!;
    expect(api.sessionMessages).toHaveBeenCalledWith('s-page', { beforeSeq: 11, limit: 20 });
    expect(chatAfterPage.hasMoreHistory).toBe(false);
    expect(chatAfterPage.nextBeforeSeq).toBeNull();
    expect(chatAfterPage.prependNonce).toBe(1);
    expect(
      chatAfterPage.messages.map((m) =>
        m.kind === 'user' ? m.text : m.kind === 'assistant' ? m.runId : m.label,
      ),
    ).toEqual([
      'q1',
      'run-1',
      'q2',
      'run-2',
    ]);
    expect(chatAfterPage.runs.map((r) => r.id)).toEqual(['run-1', 'run-2']);
  });

  it('does not fabricate a duplicate user bubble for a cross-page active run and preserves loaded older pages on sync', async () => {
    const baseSession = {
      id: 's-cross',
      runtime: 'builtin',
      workspaceId: 'ws-1',
      permissionMode: 'auto' as const,
      model: null,
      modelParameters: null,
      cwd: '/tmp',
      title: 'cross-page',
      createdAt: 1,
      lastActiveAt: 2,
      running: false,
      runningRunId: null,
    };
    // Page 1 has turn-2 + a still-running run from older turn-1 (whose user message lives on Page 2).
    vi.mocked(api.session).mockResolvedValueOnce({
      ok: true,
      data: {
        session: baseSession,
        roomSeq: 30,
        hasMore: true,
        nextBeforeSeq: 10,
        messages: [
          { id: 10, role: 'user', content: 'q2', created_at: 20, committed_seq: 10, turn_id: 't2', task_id: null, agent_id: null },
          { id: 11, role: 'assistant', content: 'a2', created_at: 21, committed_seq: 11, turn_id: 't2', task_id: 'task-2', agent_id: 'bot-a' },
        ],
        runs: [
          {
            id: 'run-1-slow',
            sessionId: 's-cross',
            workspaceId: 'ws-1',
            runtime: 'builtin',
            model: null,
            modelParameters: null,
            status: 'running',
            prompt: 'q1',
            attachmentIds: [],
            startedAt: 10,
            endedAt: null,
            exitCode: null,
            error: null,
            taskId: 'task-1-slow',
            turnId: 't1',
            agentId: 'bot-b',
            answerCommittedSeq: null,
          },
          {
            id: 'run-2',
            sessionId: 's-cross',
            workspaceId: 'ws-1',
            runtime: 'builtin',
            model: null,
            modelParameters: null,
            status: 'completed',
            prompt: 'q2',
            attachmentIds: [],
            startedAt: 20,
            endedAt: 21,
            exitCode: 0,
            error: null,
            taskId: 'task-2',
            turnId: 't2',
            agentId: 'bot-a',
            answerCommittedSeq: 11,
          },
        ],
      },
    } as never);
    vi.mocked(api.runEventsBatch).mockResolvedValueOnce({
      ok: true,
      data: {
        eventsByRunId: {
          'run-1-slow': [{ runId: 'run-1-slow', seq: 1, roomSeq: 30, event: { type: 'text_delta', text: 'working...' } }],
          'run-2': [{ runId: 'run-2', seq: 1, roomSeq: 25, event: { type: 'text_delta', text: 'a2' } }],
        },
      },
    } as never);
    vi.mocked(connectionApi.streamStart).mockResolvedValue({ ok: true } as never);

    await useChat.getState().openSession('host', 's-cross');
    const afterOpen = useChat.getState().byKey['host::s-cross']!;
    // Must NOT have fabricated a synthetic user message for `t1`.
    expect(afterOpen.messages.filter((m) => m.kind === 'user').map((m) => m.text)).toEqual(['q2']);
    expect(afterOpen.pendingAnswers.map((p) => p.runId)).toEqual(['run-1-slow']);

    // Load Page 2 containing the real `q1` user message.
    vi.mocked(api.sessionMessages).mockResolvedValueOnce({
      ok: true,
      data: {
        hasMore: true,
        nextBeforeSeq: 1,
        messages: [
          { id: 1, role: 'user', content: 'q1', created_at: 10, committed_seq: 1, turn_id: 't1', task_id: null, agent_id: null },
        ],
        runs: [],
      },
    } as never);
    await useChat.getState().loadMoreHistory('host::s-cross');
    const afterLoadMore = useChat.getState().byKey['host::s-cross']!;
    expect(afterLoadMore.messages.filter((m) => m.kind === 'user').map((m) => m.text)).toEqual(['q1', 'q2']);
    expect(afterLoadMore.loadedOlderPages).toBe(true);
    expect(afterLoadMore.nextBeforeSeq).toBe(1);

    // Trigger session sync via session watch `run_finished` (with a new turn-3 in the latest page).
    const sessionStreamId = afterLoadMore.sessionStreamId!;
    vi.mocked(api.session).mockResolvedValueOnce({
      ok: true,
      data: {
        session: { ...baseSession, lastActiveAt: 40 },
        roomSeq: 40,
        hasMore: true,
        nextBeforeSeq: 10,
        messages: [
          { id: 10, role: 'user', content: 'q2', created_at: 20, committed_seq: 10, turn_id: 't2', task_id: null, agent_id: null },
          { id: 11, role: 'assistant', content: 'a2', created_at: 21, committed_seq: 11, turn_id: 't2', task_id: 'task-2', agent_id: 'bot-a' },
          { id: 12, role: 'user', content: 'q3', created_at: 35, committed_seq: 12, turn_id: 't3', task_id: null, agent_id: null },
          { id: 13, role: 'assistant', content: 'a3', created_at: 36, committed_seq: 13, turn_id: 't3', task_id: 'task-3', agent_id: 'bot-a' },
        ],
        runs: [
          {
            id: 'run-2',
            sessionId: 's-cross',
            workspaceId: 'ws-1',
            runtime: 'builtin',
            model: null,
            modelParameters: null,
            status: 'completed',
            prompt: 'q2',
            attachmentIds: [],
            startedAt: 20,
            endedAt: 21,
            exitCode: 0,
            error: null,
            taskId: 'task-2',
            turnId: 't2',
            agentId: 'bot-a',
            answerCommittedSeq: 11,
          },
          {
            id: 'run-3',
            sessionId: 's-cross',
            workspaceId: 'ws-1',
            runtime: 'builtin',
            model: null,
            modelParameters: null,
            status: 'completed',
            prompt: 'q3',
            attachmentIds: [],
            startedAt: 35,
            endedAt: 36,
            exitCode: 0,
            error: null,
            taskId: 'task-3',
            turnId: 't3',
            agentId: 'bot-a',
            answerCommittedSeq: 13,
          },
        ],
      },
    } as never);
    vi.mocked(api.runEventsBatch).mockResolvedValueOnce({
      ok: true,
      data: {
        eventsByRunId: {
          'run-2': [{ runId: 'run-2', seq: 1, roomSeq: 25, event: { type: 'text_delta', text: 'a2' } }],
          'run-3': [{ runId: 'run-3', seq: 1, roomSeq: 40, event: { type: 'text_delta', text: 'a3' } }],
        },
      },
    } as never);

    useChat.getState().applyStreamEvent({
      streamId: sessionStreamId,
      kind: 'session',
      event: {
        type: 'state',
        session: { ...baseSession, lastActiveAt: 40 },
      },
    });

    await vi.waitFor(() => {
      const synced = useChat.getState().byKey['host::s-cross']!;
      expect(synced.messages.filter((m) => m.kind === 'user').map((m) => m.text)).toEqual([
        'q1',
        'q2',
        'q3',
      ]);
    });
    const synced = useChat.getState().byKey['host::s-cross']!;
    // Must preserve the older cursor (`1`), NOT reset it to `10`!
    expect(synced.hasMoreHistory).toBe(true);
    expect(synced.nextBeforeSeq).toBe(1);
    expect(synced.loadedOlderPages).toBe(true);
  });
});
