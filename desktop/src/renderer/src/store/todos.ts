import { create } from 'zustand';
import { api } from '../ipc/client';
import type {
  CreateTodoRequest,
  TodoDto,
  UpdateTodoRequest,
} from '../../../shared/contract';

interface TodoScope {
  todos: TodoDto[];
  loading: boolean;
  error: string | null;
}

const EMPTY_SCOPE: TodoScope = { todos: [], loading: false, error: null };

export type TodoMutation = { ok: true; todo: TodoDto } | { ok: false; error: string };

function messageOf(data: unknown): string {
  if (data && typeof data === 'object') {
    const record = data as { error?: unknown; message?: unknown };
    if (typeof record.error === 'string' && record.error) return record.error;
    if (typeof record.message === 'string' && record.message) return record.message;
  }
  return '请求失败';
}

/** Replace (or remove) one todo in the cached list without re-fetching. */
function upsert(todos: TodoDto[], todo: TodoDto): TodoDto[] {
  return todos.some((item) => item.id === todo.id)
    ? todos.map((item) => (item.id === todo.id ? todo : item))
    : [todo, ...todos];
}

interface TodosState {
  byConnection: Record<string, TodoScope>;
  /** Session-only filter choice; resets to `'all'` on next app launch. */
  statusFilter: 'all' | 'open' | 'done';
  tagFilter: string | null;
  setStatusFilter(filter: 'all' | 'open' | 'done'): void;
  setTagFilter(tag: string | null): void;
  load(connectionId: string, options?: { silent?: boolean }): Promise<void>;
  create(connectionId: string, body: CreateTodoRequest): Promise<TodoMutation>;
  update(connectionId: string, id: string, patch: UpdateTodoRequest): Promise<TodoMutation>;
  remove(connectionId: string, id: string): Promise<{ ok: true } | { ok: false; error: string }>;
  addSubtask(connectionId: string, id: string, title: string): Promise<TodoMutation>;
  toggleSubtask(connectionId: string, id: string, subtaskId: string, done: boolean): Promise<TodoMutation>;
  deleteSubtask(connectionId: string, id: string, subtaskId: string): Promise<TodoMutation>;
}

export const useTodos = create<TodosState>((set) => ({
  byConnection: {},
  statusFilter: 'all',
  tagFilter: null,
  setStatusFilter(statusFilter) {
    set({ statusFilter });
  },
  setTagFilter(tagFilter) {
    set({ tagFilter });
  },

  async load(connectionId, options) {
    if (!options?.silent) {
      set((state) => ({
        byConnection: {
          ...state.byConnection,
          [connectionId]: { ...(state.byConnection[connectionId] ?? EMPTY_SCOPE), loading: true, error: null },
        },
      }));
    }
    const response = await api.todos({ status: 'all' });
    set((state) => {
      const current = state.byConnection[connectionId] ?? EMPTY_SCOPE;
      if (!response.ok) {
        return {
          byConnection: {
            ...state.byConnection,
            [connectionId]: { ...current, loading: false, error: messageOf(response.data) },
          },
        };
      }
      return {
        byConnection: {
          ...state.byConnection,
          [connectionId]: {
            ...current,
            loading: false,
            error: null,
            todos: (response.data as { todos: TodoDto[] }).todos,
          },
        },
      };
    });
  },

  async create(connectionId, body) {
    const response = await api.createTodo(body);
    if (!response.ok) return { ok: false, error: messageOf(response.data) };
    const todo = (response.data as { todo: TodoDto }).todo;
    set((state) => {
      const current = state.byConnection[connectionId] ?? EMPTY_SCOPE;
      return {
        byConnection: {
          ...state.byConnection,
          [connectionId]: { ...current, todos: upsert(current.todos, todo) },
        },
      };
    });
    return { ok: true, todo };
  },

  async update(connectionId, id, patch) {
    const response = await api.updateTodo(id, patch);
    if (!response.ok) return { ok: false, error: messageOf(response.data) };
    const todo = (response.data as { todo: TodoDto }).todo;
    set((state) => {
      const current = state.byConnection[connectionId] ?? EMPTY_SCOPE;
      return {
        byConnection: {
          ...state.byConnection,
          [connectionId]: { ...current, todos: upsert(current.todos, todo) },
        },
      };
    });
    return { ok: true, todo };
  },

  async remove(connectionId, id) {
    const response = await api.deleteTodo(id);
    if (!response.ok) return { ok: false, error: messageOf(response.data) };
    set((state) => {
      const current = state.byConnection[connectionId] ?? EMPTY_SCOPE;
      return {
        byConnection: {
          ...state.byConnection,
          [connectionId]: { ...current, todos: current.todos.filter((item) => item.id !== id) },
        },
      };
    });
    return { ok: true };
  },

  async addSubtask(connectionId, id, title) {
    const response = await api.addTodoSubtask(id, { title });
    if (!response.ok) return { ok: false, error: messageOf(response.data) };
    const todo = (response.data as { todo: TodoDto }).todo;
    set((state) => {
      const current = state.byConnection[connectionId] ?? EMPTY_SCOPE;
      return {
        byConnection: {
          ...state.byConnection,
          [connectionId]: { ...current, todos: upsert(current.todos, todo) },
        },
      };
    });
    return { ok: true, todo };
  },

  async toggleSubtask(connectionId, id, subtaskId, done) {
    const response = await api.updateTodoSubtask(id, subtaskId, { done });
    if (!response.ok) return { ok: false, error: messageOf(response.data) };
    const todo = (response.data as { todo: TodoDto }).todo;
    set((state) => {
      const current = state.byConnection[connectionId] ?? EMPTY_SCOPE;
      return {
        byConnection: {
          ...state.byConnection,
          [connectionId]: { ...current, todos: upsert(current.todos, todo) },
        },
      };
    });
    return { ok: true, todo };
  },

  async deleteSubtask(connectionId, id, subtaskId) {
    const response = await api.deleteTodoSubtask(id, subtaskId);
    if (!response.ok) return { ok: false, error: messageOf(response.data) };
    const todo = (response.data as { todo: TodoDto }).todo;
    set((state) => {
      const current = state.byConnection[connectionId] ?? EMPTY_SCOPE;
      return {
        byConnection: {
          ...state.byConnection,
          [connectionId]: { ...current, todos: upsert(current.todos, todo) },
        },
      };
    });
    return { ok: true, todo };
  },
}));
