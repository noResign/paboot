import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../src/app/context';
import { Db } from '../src/db/db';
import { KnowledgeStore } from '../src/knowledge/store';
import { addOp, newOpId } from '../src/panels/ops';
import { runPanel } from '../src/panels/orchestrator';
import { beginPendingPanel, cancelPanel, createPanel } from '../src/panels/service';
import { SessionNotifier } from '../src/runs/session-notifier';
import { PanelError } from '../src/panels/types';
import { dispatchTurn, TurnHttpError } from '../src/rooms/dispatch-turn';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-panels-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-panels-data-'));
  tempDirs.push(dir, dataDir);
  const db = new Db(':memory:');
  const workspace = db.seedDefaultWorkspace(dir, 'ask')!;
  const knowledge = new KnowledgeStore(dataDir);
  const sessionNotifier = new SessionNotifier();
  const ctx = {
    db,
    knowledge,
    sessionNotifier,
    registry: {
      driver: (id: string) =>
        id === 'builtin' || id === 'claude' ? { id, internal: false } : undefined,
    },
  } as unknown as AppContext;
  return { db, workspace, knowledge, sessionNotifier, ctx };
}

const advisors = [
  { name: '产品', summary: '用户价值与场景', instructions: '从产品与用户视角审查方案。' },
  { name: '架构', summary: '模块落点与跨端影响', instructions: '从技术架构与可行性视角审查方案。' },
  { name: '风险', summary: '失败模式与安全边界', instructions: '从风险与反对意见角度审查方案。' },
];

describe('cabinet panels', () => {
  it('creates a cabinet room with a host and advisors', () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '给会话输入框加一个计划选择器',
      advisors,
      maxRounds: 2,
    });

    const session = h.db.getSession(created.sessionId)!;
    expect(session.purpose).toBe('cabinet');
    expect(session.runtime).toBe('builtin');

    const roster = h.db.listSessionAgents(created.sessionId);
    expect(roster).toHaveLength(4);
    const leader = roster.find((row) => row.role === 'leader')!;
    expect(h.db.getAgent(leader.agent_id)?.panel_id).toBe(created.panelId);
    expect(roster.filter((row) => row.role === 'member')).toHaveLength(3);
    for (const row of roster) {
      expect(h.db.getAgent(row.agent_id)?.read_only).toBe(1);
    }

    const messages = h.db.listMessages(created.sessionId);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ role: 'user', content: '给会话输入框加一个计划选择器' });

    const panel = h.db.getPanel(created.panelId)!;
    expect(panel).toMatchObject({
      status: 'scouting',
      phase: 'scout',
      round: 0,
      max_rounds: 2,
    });
    const config = JSON.parse(panel.config_json!) as { hostAgentId: string; advisorIds: string[] };
    expect(config.hostAgentId).toBe(leader.agent_id);
    expect(config.advisorIds).toHaveLength(3);
  });

  it('lets advisors use an explicitly chosen external runtime', () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '混合运行时',
      advisors: [
        { ...advisors[0]!, runtime: 'claude' },
        advisors[1]!,
      ],
      maxRounds: 1,
    });
    const members = h.db.listSessionAgents(created.sessionId).filter((row) => row.role === 'member');
    const external = members
      .map((row) => h.db.getAgent(row.agent_id))
      .find((agent) => agent?.runtime === 'claude');
    expect(external?.kind).toBe('runtime');
    expect(external?.runtime).toBe('claude');
    expect(external?.read_only).toBe(1);
  });

  it('runs scout, diverge, critique and synth through a fake runner', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '实现内阁方案页面',
      advisors,
      maxRounds: 2,
    });
    const turnId = h.db.getPanel(created.panelId)!.turn_id!;

    const runner = async ({
      session,
      task,
    }: {
      session: { id: string };
      task: { id: string; agent_id: string; turn_id: string; panel_phase: string | null; panel_round: number | null };
    }) => {
      const messageId = h.db.addCommittedMessage({
        sessionId: session.id,
        role: 'assistant',
        content: `${task.panel_phase}:${task.panel_round}`,
        agentId: task.agent_id,
        turnId: task.turn_id,
        taskId: task.id,
      });
      h.db.updateTask(task.id, { status: 'done', endedAt: Date.now(), messageId });
      if (task.panel_phase === 'synth') {
        const panel = h.db.getPanelBySession(session.id)!;
        const plan = h.knowledge.createAgentDocument(h.workspace.id, {
          title: 'Implementation Plan',
          body: '# Implementation Plan\n\nDo it.',
          kind: 'plan',
          planMeta: { sourceSessionId: session.id, panelId: panel.id },
        });
        h.db.updatePanel(panel.id, { planDocId: plan.id });
      }
      return {
        taskId: task.id,
        agentId: task.agent_id,
        status: 'done' as const,
        messageId,
        error: null,
      };
    };

    await runPanel(h.ctx, created.panelId, { runTask: runner as never });

    const panel = h.db.getPanel(created.panelId)!;
    expect(panel.status).toBe('done');
    expect(panel.plan_doc_id).toBeTruthy();

    const tasks = h.db.listTasksByTurn(turnId);
    expect(tasks.filter((task) => task.panel_phase === 'scout')).toHaveLength(1);
    expect(tasks.filter((task) => task.panel_phase === 'diverge')).toHaveLength(3);
    expect(tasks.filter((task) => task.panel_phase === 'critique')).toHaveLength(3);
    expect(tasks.filter((task) => task.panel_phase === 'synth')).toHaveLength(1);
    expect(tasks.every((task) => task.panel_id === created.panelId)).toBe(true);
  });

  it('fails the meeting when the scout fails', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '勘察失败',
      advisors,
      maxRounds: 2,
    });
    const turnId = h.db.getPanel(created.panelId)!.turn_id!;
    const runner = async ({ task }: { task: { id: string; agent_id: string } }) => {
      h.db.updateTask(task.id, { status: 'failed', endedAt: Date.now(), error: 'boom' });
      return {
        taskId: task.id,
        agentId: task.agent_id,
        status: 'failed' as const,
        messageId: null,
        error: 'boom',
      };
    };

    await runPanel(h.ctx, created.panelId, { runTask: runner as never });

    expect(h.db.getPanel(created.panelId)?.status).toBe('failed');
    expect(h.db.listTasksByTurn(turnId).filter((task) => task.panel_phase === 'diverge'))
      .toHaveLength(0);
  });

  it('fails the meeting when every advisor fails a round', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '全员失败',
      advisors,
      maxRounds: 2,
    });
    const turnId = h.db.getPanel(created.panelId)!.turn_id!;
    const runner = async ({
      session,
      task,
    }: {
      session: { id: string };
      task: { id: string; agent_id: string; turn_id: string; panel_phase: string | null };
    }) => {
      if (task.panel_phase === 'diverge') {
        h.db.updateTask(task.id, { status: 'failed', endedAt: Date.now(), error: 'no' });
        return {
          taskId: task.id,
          agentId: task.agent_id,
          status: 'failed' as const,
          messageId: null,
          error: 'no',
        };
      }
      const messageId = h.db.addCommittedMessage({
        sessionId: session.id,
        role: 'assistant',
        content: 'ok',
        agentId: task.agent_id,
        turnId: task.turn_id,
        taskId: task.id,
      });
      h.db.updateTask(task.id, { status: 'done', endedAt: Date.now(), messageId });
      return {
        taskId: task.id,
        agentId: task.agent_id,
        status: 'done' as const,
        messageId,
        error: null,
      };
    };

    await runPanel(h.ctx, created.panelId, { runTask: runner as never });

    expect(h.db.getPanel(created.panelId)?.status).toBe('failed');
    expect(h.db.listTasksByTurn(turnId).filter((task) => task.panel_phase === 'synth'))
      .toHaveLength(0);
  });

  it('retries synthesis once when the first attempt fails', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '收敛重试',
      advisors,
      maxRounds: 1,
    });
    const turnId = h.db.getPanel(created.panelId)!.turn_id!;
    let synthAttempts = 0;
    const runner = async ({
      session,
      task,
    }: {
      session: { id: string };
      task: { id: string; agent_id: string; turn_id: string; panel_phase: string | null };
    }) => {
      if (task.panel_phase === 'synth') {
        synthAttempts += 1;
        if (synthAttempts === 1) {
          h.db.updateTask(task.id, { status: 'failed', endedAt: Date.now(), error: 'first' });
          return {
            taskId: task.id,
            agentId: task.agent_id,
            status: 'failed' as const,
            messageId: null,
            error: 'first',
          };
        }
        const panel = h.db.getPanelBySession(session.id)!;
        const plan = h.knowledge.createAgentDocument(h.workspace.id, {
          title: 'Retried Plan',
          body: '# Retried Plan',
          kind: 'plan',
          planMeta: { sourceSessionId: session.id, panelId: panel.id },
        });
        h.db.updatePanel(panel.id, { planDocId: plan.id });
      }
      const messageId = h.db.addCommittedMessage({
        sessionId: session.id,
        role: 'assistant',
        content: 'ok',
        agentId: task.agent_id,
        turnId: task.turn_id,
        taskId: task.id,
      });
      h.db.updateTask(task.id, { status: 'done', endedAt: Date.now(), messageId });
      return {
        taskId: task.id,
        agentId: task.agent_id,
        status: 'done' as const,
        messageId,
        error: null,
      };
    };

    await runPanel(h.ctx, created.panelId, { runTask: runner as never });

    expect(h.db.getPanel(created.panelId)?.status).toBe('done');
    expect(synthAttempts).toBe(2);
    expect(
      h.db.listTasksByTurn(turnId).filter((task) => task.panel_phase === 'synth'),
    ).toHaveLength(2);
  });

  it('does not fail the turn because one panel task failed', () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: 'turn 结算',
      advisors,
      maxRounds: 1,
    });
    const panel = h.db.getPanel(created.panelId)!;
    const hostId = (JSON.parse(panel.config_json!) as { hostAgentId: string }).hostAgentId;
    const taskId = 'task_panel_failed';
    h.db.createTask({
      id: taskId,
      sessionId: panel.session_id,
      turnId: panel.turn_id!,
      agentId: hostId,
      source: 'panel',
      prompt: 'x',
      needsWrite: false,
      snapshotSeq: 0,
      now: Date.now(),
      panelId: panel.id,
      panelPhase: 'diverge',
      panelRound: 1,
    });
    h.db.updateTask(taskId, { status: 'failed', endedAt: Date.now(), error: 'x' });

    expect(h.db.finishTurnIfSettled(panel.turn_id!, Date.now())).toBe(true);
    expect(h.db.getTurn(panel.turn_id!)?.status).toBe('done');
  });

  it('stops before synthesis after cancellation', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '取消测试',
      advisors,
      maxRounds: 2,
    });
    const turnId = h.db.getPanel(created.panelId)!.turn_id!;

    const runner = async ({
      session,
      task,
    }: {
      session: { id: string };
      task: { id: string; agent_id: string; turn_id: string; panel_phase: string | null };
    }) => {
      if (task.panel_phase === 'diverge') cancelPanel(h.ctx, created.panelId);
      const messageId = h.db.addCommittedMessage({
        sessionId: session.id,
        role: 'assistant',
        content: 'position',
        agentId: task.agent_id,
        turnId: task.turn_id,
        taskId: task.id,
      });
      h.db.updateTask(task.id, { status: 'done', endedAt: Date.now(), messageId });
      return {
        taskId: task.id,
        agentId: task.agent_id,
        status: 'done' as const,
        messageId,
        error: null,
      };
    };

    await runPanel(h.ctx, created.panelId, { runTask: runner as never });

    expect(h.db.getPanel(created.panelId)?.status).toBe('cancelled');
    const tasks = h.db.listTasksByTurn(turnId);
    expect(tasks.filter((task) => task.panel_phase === 'synth')).toHaveLength(0);
  });

  it('waits for the first user message when autoStart is off', () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '手动开始',
      advisors,
      maxRounds: 2,
      autoStart: false,
    });

    const pending = h.db.getPanel(created.panelId)!;
    expect(pending.status).toBe('pending');
    expect(pending.turn_id).toBeNull();
    expect(h.db.listTasksByTurn('nope')).toHaveLength(0);
    expect(h.db.listMessages(created.sessionId).filter((m) => m.role === 'user')).toHaveLength(0);

    const { turnId } = beginPendingPanel(h.ctx, created.panelId, '优先桌面端');
    const started = h.db.getPanel(created.panelId)!;
    expect(started.status).toBe('scouting');
    expect(started.turn_id).toBe(turnId);
    expect(started.pending_notes).toContain('优先桌面端');
    expect(h.db.listMessages(created.sessionId).filter((m) => m.role === 'user')).toHaveLength(1);

    // A second first-message cannot start it twice.
    expect(() => beginPendingPanel(h.ctx, created.panelId, '再来')).toThrow(PanelError);
  });

  it('cancels a pending meeting and bumps reserved names', () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '待开始取消',
      advisors: [
        { name: '全体', summary: '', instructions: '视角一。' },
        { name: '架构', summary: '', instructions: '视角二。' },
      ],
      autoStart: false,
    });
    const roster = h.db
      .listSessionAgents(created.sessionId)
      .map((row) => h.db.getAgent(row.agent_id)!);
    // `@全体` is a routing keyword; the generated member is bumped, not rejected.
    expect(roster.some((agent) => agent.name === '全体')).toBe(false);
    expect(roster.some((agent) => agent.name.startsWith('全体'))).toBe(true);

    expect(cancelPanel(h.ctx, created.panelId)).toBe(true);
    expect(h.db.getPanel(created.panelId)?.status).toBe('cancelled');
  });

  it('drops the advisor template source link when the meeting is deleted', () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '模板来源',
      advisors,
      maxRounds: 1,
      autoStart: false,
    });
    const advisorRow = h.db
      .listSessionAgents(created.sessionId)
      .find((row) => row.role !== 'leader')!;
    const advisor = h.db.getAgent(advisorRow.agent_id)!;
    const template = h.db.upsertAdvisorTemplateFromAgent({
      workspaceId: h.workspace.id,
      sourceAgentId: advisor.id,
      name: advisor.name,
      summary: advisor.summary,
      instructions: advisor.instructions,
      model: advisor.model,
      runtime: null,
    });

    h.db.deleteSession(created.sessionId);
    expect(h.db.getAgent(advisor.id)).toBeUndefined();
    expect(h.db.getAdvisorTemplate(template.id)?.source_agent_id).toBeNull();
  });

  it('keeps a finished meeting done when cancelled', () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '结束后停止',
      advisors,
      maxRounds: 1,
    });
    h.db.updatePanel(created.panelId, { status: 'done' });
    expect(cancelPanel(h.ctx, created.panelId)).toBe(true);
    expect(h.db.getPanel(created.panelId)?.status).toBe('done');
  });

  it('rejects ordinary turns while the meeting is running', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '会议进行中',
      advisors,
      maxRounds: 1,
    });
    const session = h.db.getSession(created.sessionId)!;
    const error = await dispatchTurn(h.ctx, {
      session,
      workspace: h.workspace,
      prompt: '插一句话',
      mentionIds: [],
      commandId: null,
      attachmentIds: [],
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(TurnHttpError);
    expect((error as TurnHttpError).code).toBe('panel_running');
  });

  it('validates the idea and advisor count', () => {
    const h = setup();
    expect(() =>
      createPanel(h.ctx, { workspace: h.workspace, idea: '', advisors }),
    ).toThrow(PanelError);
    expect(() =>
      createPanel(h.ctx, {
        workspace: h.workspace,
        idea: 'x',
        advisors: [advisors[0]!],
      }),
    ).toThrow(PanelError);
  });

  it('scopes generated names to each meeting', () => {
    const h = setup();
    const first = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '第一次',
      advisors,
      maxRounds: 1,
    });
    const second = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '第二次',
      advisors,
      maxRounds: 1,
    });
    const firstNames = h.db
      .listSessionAgents(first.sessionId)
      .map((row) => h.db.getAgent(row.agent_id)!.name);
    const secondNames = h.db
      .listSessionAgents(second.sessionId)
      .map((row) => h.db.getAgent(row.agent_id)!.name);
    expect(new Set(firstNames).size).toBe(4);
    expect(new Set(secondNames).size).toBe(4);
    expect([...firstNames].sort()).toEqual([...secondNames].sort());
    expect(firstNames.filter((name) => name === '首辅')).toHaveLength(1);
  });
});

describe('cabinet round visibility and steering', () => {
  function makeRunner(
    h: ReturnType<typeof setup>,
    options: { failFirstFor?: string } = {},
  ) {
    let failed = false;
    return async ({
      session,
      task,
    }: {
      session: { id: string };
      task: {
        id: string;
        agent_id: string;
        turn_id: string;
        prompt: string;
        panel_phase: string | null;
        panel_round: number | null;
      };
    }) => {
      if (
        options.failFirstFor &&
        task.agent_id === options.failFirstFor &&
        task.panel_phase === 'diverge' &&
        !failed
      ) {
        failed = true;
        h.db.updateTask(task.id, { status: 'failed', endedAt: Date.now(), error: 'boom' });
        return {
          taskId: task.id,
          agentId: task.agent_id,
          status: 'failed' as const,
          messageId: null,
          error: 'boom',
        };
      }
      const messageId = h.db.addCommittedMessage({
        sessionId: session.id,
        role: 'assistant',
        content: `${task.panel_phase}:${task.panel_round}:${task.agent_id}`,
        agentId: task.agent_id,
        turnId: task.turn_id,
        taskId: task.id,
      });
      h.db.updateTask(task.id, { status: 'done', endedAt: Date.now(), messageId });
      if (task.panel_phase === 'synth') {
        const panel = h.db.getPanelBySession(session.id)!;
        const plan = h.knowledge.createAgentDocument(h.workspace.id, {
          title: 'Steering Plan',
          body: '# Steering Plan',
          kind: 'plan',
          planMeta: { sourceSessionId: session.id, panelId: panel.id },
        });
        h.db.updatePanel(panel.id, { planDocId: plan.id });
      }
      return {
        taskId: task.id,
        agentId: task.agent_id,
        status: 'done' as const,
        messageId,
        error: null,
      };
    };
  }

  it('creates a digest task per debate round by default', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '每轮摘要',
      advisors,
      maxRounds: 2,
    });
    const turnId = h.db.getPanel(created.panelId)!.turn_id!;
    await runPanel(h.ctx, created.panelId, { runTask: makeRunner(h) as never });
    expect(h.db.listTasksByTurn(turnId).filter((task) => task.panel_phase === 'digest'))
      .toHaveLength(2);
  });

  it('skips digest when the meeting disables it', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '快速档',
      advisors,
      maxRounds: 2,
      digest: false,
    });
    const turnId = h.db.getPanel(created.panelId)!.turn_id!;
    await runPanel(h.ctx, created.panelId, { runTask: makeRunner(h) as never });
    expect(h.db.listTasksByTurn(turnId).filter((task) => task.panel_phase === 'digest'))
      .toHaveLength(0);
  });

  it('converges after the current round when a converge op is queued', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '提前收敛',
      advisors,
      maxRounds: 3,
      digest: false,
    });
    addOp(h.ctx.db, created.panelId, { id: newOpId(), kind: 'converge', createdAt: Date.now() });
    const turnId = h.db.getPanel(created.panelId)!.turn_id!;
    await runPanel(h.ctx, created.panelId, { runTask: makeRunner(h) as never });
    const tasks = h.db.listTasksByTurn(turnId);
    expect(tasks.filter((task) => task.panel_phase === 'critique')).toHaveLength(0);
    expect(tasks.filter((task) => task.panel_phase === 'synth')).toHaveLength(1);
    expect(h.db.getPanel(created.panelId)?.status).toBe('done');
  });

  it('adds one round per queued extend op', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '再议两轮',
      advisors,
      maxRounds: 1,
      digest: false,
    });
    addOp(h.ctx.db, created.panelId, { id: newOpId(), kind: 'extend', createdAt: Date.now() });
    addOp(h.ctx.db, created.panelId, { id: newOpId(), kind: 'extend', createdAt: Date.now() });
    const turnId = h.db.getPanel(created.panelId)!.turn_id!;
    await runPanel(h.ctx, created.panelId, { runTask: makeRunner(h) as never });
    const tasks = h.db.listTasksByTurn(turnId);
    expect(tasks.filter((task) => task.panel_phase === 'diverge')).toHaveLength(3);
    expect(tasks.filter((task) => task.panel_phase === 'critique')).toHaveLength(6);
    expect(h.db.getPanel(created.panelId)?.max_rounds).toBe(3);
  });

  it('reruns a failed advisor before synthesis', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '重跑阁员',
      advisors,
      maxRounds: 1,
      digest: false,
    });
    const panel = h.db.getPanel(created.panelId)!;
    const advisorId = (JSON.parse(panel.config_json!) as { advisorIds: string[] }).advisorIds[0]!;
    addOp(h.ctx.db, created.panelId, {
      id: newOpId(),
      kind: 'rerun',
      agentId: advisorId,
      createdAt: Date.now(),
    });
    const turnId = panel.turn_id!;
    await runPanel(h.ctx, created.panelId, {
      runTask: makeRunner(h, { failFirstFor: advisorId }) as never,
    });
    const diverge = h.db
      .listTasksByTurn(turnId)
      .filter((task) => task.panel_phase === 'diverge' && task.agent_id === advisorId);
    expect(diverge).toHaveLength(2);
    expect(h.db.getPanel(created.panelId)?.status).toBe('done');
  });

  it('seeds the scout brief with the launching conversation', async () => {
    const h = setup();
    const source = h.db.createSession({
      id: 'source_session',
      runtime: 'claude',
      workspaceId: h.workspace.id,
      permissionMode: 'ask',
      cwd: h.workspace.path,
    });
    h.db.addCommittedMessage({
      sessionId: source.id,
      role: 'user',
      content: '我们决定重构认证中间件',
      agentId: null,
      turnId: null,
      taskId: null,
    });
    h.db.addCommittedMessage({
      sessionId: source.id,
      role: 'assistant',
      content: '重点看 token 存储',
      agentId: null,
      turnId: null,
      taskId: null,
    });
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '继续推进认证重构',
      advisors,
      maxRounds: 1,
      digest: false,
      sourceSessionId: source.id,
    });
    const prompts: string[] = [];
    const base = makeRunner(h);
    const runner = async (input: Parameters<typeof base>[0]) => {
      if (input.task.panel_phase === 'scout') prompts.push(input.task.prompt);
      return base(input);
    };
    await runPanel(h.ctx, created.panelId, { runTask: runner as never });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('来源会话');
    expect(prompts[0]).toContain('我们决定重构认证中间件');
    expect(prompts[0]).toContain('重点看 token 存储');
  });

  it('writes a durable meeting minutes note when the plan lands', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '写会议纪要',
      advisors,
      maxRounds: 1,
    });
    await runPanel(h.ctx, created.panelId, { runTask: makeRunner(h) as never });
    const notes = h.knowledge.list(h.workspace.id, { kind: 'note' });
    expect(notes).toHaveLength(1);
    const document = h.knowledge.get(h.workspace.id, notes[0]!.id);
    expect(document.title).toContain('会议纪要');
    expect(document.body).toContain('主持人');
    expect(document.body).toContain('每轮小结');
    expect(document.body).toContain('第 1 轮');
  });

  it('publishes panel state hints at terminal transitions', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '状态事件',
      advisors,
      maxRounds: 1,
      digest: false,
    });
    const events: Array<{ type: string; panel?: { status: string } }> = [];
    h.sessionNotifier.subscribe(created.sessionId, (event) => events.push(event));
    await runPanel(h.ctx, created.panelId, { runTask: makeRunner(h) as never });
    expect(
      events.some((event) => event.type === 'panel_updated' && event.panel?.status === 'done'),
    ).toBe(true);
  });

  it('injects a targeted note only into that advisor prompt', async () => {
    const h = setup();
    const created = createPanel(h.ctx, {
      workspace: h.workspace,
      idea: '定向补充',
      advisors,
      maxRounds: 1,
      digest: false,
    });
    const panel = h.db.getPanel(created.panelId)!;
    const advisorIds = (JSON.parse(panel.config_json!) as { advisorIds: string[] }).advisorIds;
    const target = advisorIds[1]!;
    addOp(h.ctx.db, created.panelId, {
      id: newOpId(),
      kind: 'note',
      text: '只给架构的补充',
      agentId: target,
      createdAt: Date.now(),
    });
    const turnId = panel.turn_id!;
    await runPanel(h.ctx, created.panelId, { runTask: makeRunner(h) as never });
    const diverge = h.db
      .listTasksByTurn(turnId)
      .filter((task) => task.panel_phase === 'diverge');
    for (const task of diverge) {
      expect(task.prompt.includes('只给架构的补充')).toBe(task.agent_id === target);
    }
  });
});
