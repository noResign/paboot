import { SessionRepo } from './repos/sessions.js';
import { AttachmentRepo } from './repos/attachments.js';
import { MessageRepo } from './repos/messages.js';
import { WorkspaceRepo } from './repos/workspaces.js';
import { AgentRepo } from './repos/agents.js';
import { McpRepo } from './repos/mcp.js';
import { PeerRepo } from './repos/peers.js';
import { TurnRepo } from './repos/turns.js';
import { RunRepo } from './repos/runs.js';
import { ScheduledTaskRepo } from './repos/scheduled-tasks.js';
import { TodoRepo } from './repos/todos.js';
import { QuickPromptRepo } from './repos/quick-prompts.js';
import { SessionOverviewRepo } from './repos/session-overview.js';
import { MiscRepo } from './repos/misc.js';
import { DatabaseSync } from 'node:sqlite';
import { applySchema } from './schema/apply.js';

export * from './rows/index.js';
export * from './shared.js';

/**
 * SQLite-backed persistence. Uses Node's built-in `node:sqlite`
 * (`DatabaseSync`) so there are zero native build dependencies: `pnpm install`
 * on macOS/Linux needs no node-gyp. All daemon-owned data lives under the
 * configured data dir; the caller passes the resolved file path.
 */
export class Db {
  readonly sessions: SessionRepo;
  readonly attachments: AttachmentRepo;
  readonly messages: MessageRepo;
  readonly workspaces: WorkspaceRepo;
  readonly agents: AgentRepo;
  readonly mcp: McpRepo;
  readonly peers: PeerRepo;
  readonly turns: TurnRepo;
  readonly runs: RunRepo;
  readonly scheduledTasks: ScheduledTaskRepo;
  readonly todos: TodoRepo;
  readonly quickPrompts: QuickPromptRepo;
  readonly sessionOverview: SessionOverviewRepo;
  readonly misc: MiscRepo;
  private db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    try {
      applySchema(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
    this.sessions = new SessionRepo(this, this.db);
    this.attachments = new AttachmentRepo(this, this.db);
    this.messages = new MessageRepo(this, this.db);
    this.workspaces = new WorkspaceRepo(this, this.db);
    this.agents = new AgentRepo(this, this.db);
    this.mcp = new McpRepo(this, this.db);
    this.peers = new PeerRepo(this, this.db);
    this.turns = new TurnRepo(this, this.db);
    this.runs = new RunRepo(this, this.db);
    this.scheduledTasks = new ScheduledTaskRepo(this, this.db);
    this.todos = new TodoRepo(this, this.db);
    this.quickPrompts = new QuickPromptRepo(this, this.db);
    this.sessionOverview = new SessionOverviewRepo(this.db);
    this.misc = new MiscRepo(this, this.db);
  }

  close(): void {
    this.db.close();
  }

  /**
   * Run a synchronous unit of work atomically. A call made while a transaction
   * is already open joins it (the outermost caller owns COMMIT/ROLLBACK), so a
   * repo method can be atomic on its own and still compose into a bigger unit.
   */
  transaction<T>(work: () => T): T {
    if (this.db.isTransaction) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
