// Transport contract types: todos.
// Re-exported through `types/api.ts`; keep existing imports on that path.

/** ---- global todos ---- */

export type TodoStatus = 'open' | 'done';

export type TodoPriority = 'none' | 'low' | 'medium' | 'high';

/** Who created the item. Immutable; AI edits of a user todo keep `user`. */
export type TodoSource = 'user' | 'ai';

export interface TodoSubtaskDto {
  id: string;
  title: string;
  done: boolean;
}

/**
 * A global todo. Unlike a scheduled task it belongs to no workspace: the
 * `workspaceId` is only where it came from, and a deleted workspace leaves it
 * intact. `tags` and `subtasks` are embedded so clients render in one pass.
 */
export interface TodoDto {
  id: string;
  title: string;
  dueAt: number | null;
  priority: TodoPriority;
  status: TodoStatus;
  source: TodoSource;
  /** Origin workspace; `null` for an untagged (personal) todo. */
  workspaceId: string | null;
  /** The session an AI-created todo came from, when known. */
  sourceSessionId: string | null;
  tags: string[];
  subtasks: TodoSubtaskDto[];
  completedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface TodosResponse {
  todos: TodoDto[];
}

export interface TodoTagsResponse {
  tags: string[];
}

export interface CreateTodoRequest {
  title: string;
  /** Epoch ms; ISO strings are also accepted by the daemon. */
  dueAt?: number | string | null;
  priority?: TodoPriority;
  /** Defaults to untagged/personal for user-created todos. */
  workspaceId?: string | null;
  tags?: string[];
  subtasks?: string[];
}

export interface UpdateTodoRequest {
  title?: string;
  dueAt?: number | string | null;
  priority?: TodoPriority;
  status?: TodoStatus;
  workspaceId?: string | null;
  /** Replaces the whole tag list when present. */
  tags?: string[];
}

export interface CreateTodoSubtaskRequest {
  title: string;
}

export interface UpdateTodoSubtaskRequest {
  title?: string;
  done?: boolean;
}
