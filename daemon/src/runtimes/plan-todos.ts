export interface NormalizedPlanTodo {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

function normalizeStatus(raw: unknown): 'pending' | 'in_progress' | 'completed' {
  if (typeof raw !== 'string') return 'pending';
  switch (raw.trim().toLowerCase()) {
    case 'completed':
    case 'done':
    case 'finished':
      return 'completed';
    case 'in_progress':
    case 'inprogress':
    case 'running':
    case 'active':
      return 'in_progress';
    default:
      return 'pending';
  }
}

/**
 * Normalize runtime-specific plan/step lists (Codex `turn/plan/updated`, ACP
 * `plan` updates, Antigravity `update_steps`) into the `TodoWrite` payload
 * shape `{ todos: [{ content, status }] }` shared by all clients.
 */
export function normalizePlanTodos(raw: unknown): NormalizedPlanTodo[] {
  if (!Array.isArray(raw)) return [];
  const todos: NormalizedPlanTodo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const text =
      (typeof rec['content'] === 'string' && rec['content'].trim()) ||
      (typeof rec['step'] === 'string' && rec['step'].trim()) ||
      (typeof rec['title'] === 'string' && rec['title'].trim()) ||
      '';
    if (!text) continue;
    todos.push({ content: text, status: normalizeStatus(rec['status']) });
  }
  return todos;
}
