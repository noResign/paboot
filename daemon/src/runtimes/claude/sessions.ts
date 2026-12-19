import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Remove one Claude Code conversation from its config dir.
 *
 * Claude Code has no CLI/SDK call that deletes a single session, so this is
 * file-level, and deliberately narrow: only entries named after the session
 * id, which paboot generated itself (`--session-id <uuid>`). Paths come from
 * a validated UUID, never from user input, so nothing outside these exact
 * names can be matched.
 *
 *   projects/<encoded-cwd>/<id>.jsonl   transcript
 *   projects/<encoded-cwd>/<id>/        subagent transcripts / tool results
 *   file-history/<id>/                  edit checkpoints
 *   session-env/<id>/                   per-session env snapshot
 *   todos/<id>-*.json                   todo lists
 *
 * The project dir is located by scanning instead of re-deriving Claude's
 * cwd encoding, which has changed across versions (long paths get hashed).
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function deleteClaudeSession(claudeHome: string, sessionId: string): Promise<'deleted'> {
  if (!UUID.test(sessionId)) throw new Error(`refusing to delete non-uuid claude session id: ${sessionId}`);
  const projects = path.join(claudeHome, 'projects');
  for (const dir of await listDirs(projects)) {
    await rm(path.join(projects, dir, `${sessionId}.jsonl`));
    await rm(path.join(projects, dir, sessionId));
  }
  await rm(path.join(claudeHome, 'file-history', sessionId));
  await rm(path.join(claudeHome, 'session-env', sessionId));
  const todos = path.join(claudeHome, 'todos');
  for (const name of await listNames(todos)) {
    if (name.startsWith(`${sessionId}-`) && name.endsWith('.json')) await rm(path.join(todos, name));
  }
  return 'deleted';
}

async function listDirs(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

async function listNames(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch {
    return [];
  }
}

async function rm(target: string): Promise<void> {
  await fs.rm(target, { recursive: true, force: true });
}
