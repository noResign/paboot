import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db, type SessionRow, type WorkspaceRow } from '../src/db/db';
import { filterCaptureText, isPrivate } from '../src/memory/capture-filter';
import { captureRunMessages } from '../src/memory/ingest';
import { resolveRunMemoryScope, shouldCaptureSession } from '../src/memory/scope-resolver';
import { hashContent, MemoryStore } from '../src/memory/store/index';

const dbs: Db[] = [];
const stores: MemoryStore[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const db of dbs.splice(0)) db.close();
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tmpDir(name = 'root'): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `paboot-${name}-`));
  tmpDirs.push(root);
  return root;
}

function setup(): {
  db: Db;
  store: MemoryStore;
  workspace: WorkspaceRow;
} {
  const db = new Db(':memory:');
  dbs.push(db);
  const store = new MemoryStore(tmpDir('memory'));
  stores.push(store);
  const { workspace } = db.workspaces.ensureLifeWorkspace(tmpDir('life'));
  db.workspaces.putMemorySettings(workspace.id, { enabled: true, injectionEnabled: true, providerOverride: null });
  return { db, store, workspace };
}

function lifeSession(db: Db, workspace: WorkspaceRow, id = 's-life'): SessionRow {
  return db.sessions.createSession({
    id,
    runtime: 'claude',
    workspaceId: workspace.id,
    permissionMode: 'ask',
    cwd: workspace.path,
  });
}

function capture(
  store: MemoryStore,
  db: Db,
  session: SessionRow,
  workspace: WorkspaceRow,
  runId = 'r-1',
): number {
  return captureRunMessages({
    store,
    session,
    workspace,
    messages: db.messages.listMessages(session.id),
    runId,
    settings: db.workspaces.getMemorySettings(workspace.id),
  });
}

describe('capture filter', () => {
  it('removes private and no-memory spans', () => {
    expect(filterCaptureText('<private>密码是 123</private>我搬到上海')).toBe('我搬到上海');
    expect(filterCaptureText('前<no-memory>临时笔记</no-memory>后')).toBe('前后');
  });

  it('removes the injected memory context block', () => {
    const raw = '<paboot-memory-context>\n## 关于你\n- 住在上海\n</paboot-memory-context>今天去看牙';
    expect(filterCaptureText(raw)).toBe('今天去看牙');
  });

  it('returns an empty string when the whole message is excluded', () => {
    expect(filterCaptureText('<private>整条都是私密</private>')).toBe('');
    expect(filterCaptureText('   ')).toBe('');
  });

  it('detects private tags without leaking state across calls', () => {
    expect(isPrivate('a <private>b</private>')).toBe(true);
    expect(isPrivate('normal text')).toBe(false);
    expect(isPrivate('another <private>b</private>')).toBe(true);
  });
});

describe('memory scope resolver', () => {
  it('writes life chats to the life workspace scope when enabled', () => {
    const { db, workspace } = setup();
    const session = lifeSession(db, workspace);
    const scope = resolveRunMemoryScope(session, workspace, 'run-1', db.workspaces.getMemorySettings(workspace.id));

    expect(scope).toMatchObject({
      scope: `workspace:${workspace.id}`,
      workspaceId: workspace.id,
      endId: null,
      sessionId: session.id,
      runId: 'run-1',
    });
  });

  it('does not capture dev workspaces in M0', () => {
    const db = new Db(':memory:');
    dbs.push(db);
    const dev = db.workspaces.seedDefaultWorkspace(tmpDir('repo'), 'ask');
    if (!dev) throw new Error('expected dev workspace');
    const session = db.sessions.createSession({
      id: 's-dev',
      runtime: 'claude',
      workspaceId: dev.id,
      permissionMode: 'ask',
      cwd: dev.path,
    });
    expect(resolveRunMemoryScope(session, dev)).toBeNull();
  });

  it('skips command and task-config sessions, and off-mode chats', () => {
    const { db, workspace } = setup();
    const command = db.sessions.createSession({
      id: 's-command',
      runtime: 'command',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
      kind: 'command',
    });
    const authoring = db.sessions.createSession({
      id: 's-authoring',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
      purpose: 'task_config',
    });
    const cabinet = db.sessions.createSession({
      id: 's-cabinet',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
      purpose: 'cabinet',
    });
    const off = lifeSession(db, workspace, 's-off');
    db.sessions.setSessionMemoryMode(off.id, 'off');

    expect(shouldCaptureSession(command)).toBe(false);
    expect(shouldCaptureSession(authoring)).toBe(false);
    expect(shouldCaptureSession(cabinet)).toBe(false);
    expect(shouldCaptureSession(db.sessions.getSession(off.id) as SessionRow)).toBe(false);
  });

  it('skips hidden peer sessions and peer-authored messages', () => {
    const { db, workspace } = setup();
    const peer = db.sessions.createSession({
      id: 's-peer',
      runtime: 'claude',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
      purpose: 'peer',
    });
    expect(shouldCaptureSession(peer)).toBe(false);
  });

  it('still captures a session set to no_injection', () => {
    const { db, workspace } = setup();
    const session = lifeSession(db, workspace);
    db.sessions.setSessionMemoryMode(session.id, 'no_injection');
    expect(resolveRunMemoryScope(session, workspace, null, db.workspaces.getMemorySettings(workspace.id))).not.toBeNull();
  });
});

describe('run ingest', () => {
  it('captures user and assistant messages idempotently', () => {
    const { db, store, workspace } = setup();
    const session = lifeSession(db, workspace);
    db.messages.addMessage(session.id, 'user', '我上个月搬到上海了');
    db.messages.addMessage(session.id, 'assistant', '好的，记下了。');

    expect(capture(store, db, session, workspace)).toBe(2);
    const sources = store.sources.listSources(`workspace:${workspace.id}`);
    expect(sources).toHaveLength(2);
    expect(sources[0]?.kind).toBe('message');
    expect(sources[0]?.sourceTable).toBe('messages');
    expect(sources[0]?.sessionId).toBe(session.id);
    expect(sources[0]?.runId).toBe('r-1');

    expect(capture(store, db, session, workspace, 'r-2')).toBe(0);
    expect(store.sources.listSources(`workspace:${workspace.id}`)).toHaveLength(2);
  });

  it('never captures messages returned by another daemon', () => {
    const { db, store, workspace } = setup();
    const session = lifeSession(db, workspace);
    db.messages.addMessage(session.id, 'user', '帮我问一下远端');
    db.messages.addMessage(session.id, 'assistant', '远端说：一切正常。', { source: 'peer' });

    expect(capture(store, db, session, workspace)).toBe(1);
    const sources = store.sources.listSources(`workspace:${workspace.id}`);
    expect(sources).toHaveLength(1);
    expect(sources[0]?.content).toBe('帮我问一下远端');
  });

  it('stores filtered text without private spans or injected context', () => {
    const { db, store, workspace } = setup();
    const session = lifeSession(db, workspace);
    db.messages.addMessage(session.id, 'user', '<private>密码</private>我搬到上海');
    db.messages.addMessage(
      session.id,
      'assistant',
      '<paboot-memory-context>注入块</paboot-memory-context>新会话已经记住了。',
    );
    db.messages.addMessage(session.id, 'user', '<private>整条私密</private>');

    expect(capture(store, db, session, workspace)).toBe(2);
    const contents = store
      .sources.listSources(`workspace:${workspace.id}`)
      .map((source) => source.content);
    expect(contents).toEqual(['我搬到上海', '新会话已经记住了。']);
  });

  it('does not re-capture content that has a tombstone', () => {
    const { db, store, workspace } = setup();
    const session = lifeSession(db, workspace);
    db.messages.addMessage(session.id, 'user', '我不吃香菜');
    expect(capture(store, db, session, workspace)).toBe(1);

    store.sources.addTombstone({
      scope: `workspace:${workspace.id}`,
      endId: null,
      contentHash: hashContent('我不吃香菜'),
      reason: 'forget',
    });

    db.messages.addMessage(session.id, 'user', '我不吃香菜');
    expect(capture(store, db, session, workspace)).toBe(0);
  });

  it('ignores non-chat sessions before touching the store', () => {
    const { db, store, workspace } = setup();
    const session = db.sessions.createSession({
      id: 's-command',
      runtime: 'command',
      workspaceId: workspace.id,
      permissionMode: 'ask',
      cwd: workspace.path,
      kind: 'command',
    });
    db.messages.addMessage(session.id, 'user', 'echo hi');
    expect(capture(store, db, session, workspace)).toBe(0);
    expect(store.sources.countSources('pending')).toBe(0);
  });
});
