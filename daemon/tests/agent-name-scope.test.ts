import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentRow } from '../src/db/db';
import { Db } from '../src/db/db';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function legacyDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paboot-agent-scope-'));
  tempDirs.push(dir);
  const file = path.join(dir, 'paboot.sqlite');
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE agents (
      id TEXT PRIMARY KEY,
      workspace_id TEXT NOT NULL,
      name TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      avatar TEXT,
      kind TEXT NOT NULL,
      runtime TEXT,
      peer_id TEXT,
      remote_agent_id TEXT,
      panel_id TEXT,
      model TEXT,
      model_parameters TEXT,
      instructions TEXT NOT NULL DEFAULT '',
      cwd TEXT,
      extra_dirs TEXT,
      read_only INTEGER NOT NULL DEFAULT 0,
      permission_ceiling TEXT NOT NULL DEFAULT 'ask',
      skills TEXT,
      budget_json TEXT,
      heavy INTEGER NOT NULL DEFAULT 0,
      is_implicit INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      version INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (workspace_id, name)
    );
  `);
  const insert = db.prepare(
    `INSERT INTO agents (id, workspace_id, name, kind, panel_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  insert.run('a1', 'ws', '首辅', 'builtin', 'p1', 1, 1);
  insert.run('a2', 'ws', '首辅·2', 'builtin', 'p2', 1, 1);
  db.close();
  return file;
}

function agentRow(id: string, name: string, panelId: string | null): AgentRow {
  return {
    id,
    workspace_id: 'ws',
    name,
    summary: '',
    avatar: null,
    kind: 'builtin',
    runtime: null,
    peer_id: null,
    remote_agent_id: null,
    panel_id: panelId,
    model: null,
    model_parameters: null,
    instructions: '',
    cwd: null,
    extra_dirs: null,
    read_only: 1,
    permission_ceiling: 'ask',
    skills: null,
    budget_json: null,
    heavy: 0,
    is_implicit: 0,
    enabled: 1,
    version: 1,
    created_at: 1,
    updated_at: 1,
  };
}

describe('agent name scope migration', () => {
  it('allows duplicate names across panels and normalizes legacy hosts', () => {
    const db = new Db(legacyDb());
    try {
      const names = db.agents.listAgents('ws').map((agent) => agent.name);
      expect(names.sort()).toEqual(['首辅', '首辅']);

      db.agents.insertAgent(agentRow('a3', '架构', 'p1'));
      db.agents.insertAgent(agentRow('a4', '架构', 'p2'));
      expect(db.agents.agentNameConflict('ws', '架构', null, 'p1')).toBe(true);
      expect(db.agents.agentNameConflict('ws', '架构', null, 'p3')).toBe(false);

      db.agents.insertAgent(agentRow('a5', '架构', null));
      expect(db.agents.agentNameConflict('ws', '架构', null, null)).toBe(true);
      expect(() => db.agents.insertAgent(agentRow('a6', '架构', null))).toThrow();
    } finally {
      db.close();
    }
  });
});
