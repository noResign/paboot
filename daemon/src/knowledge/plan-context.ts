import type { KnowledgeDocumentDetail } from './types.js';

/**
 * Render the plan block injected into a run. Only the pointer travels with the
 * prompt: the body stays on disk, so a long plan cannot flood the context or
 * every room member's prompt. The agent opens `path` with Read when it needs it.
 */
export function renderPlanContext(plan: KnowledgeDocumentDetail): string {
  return [
    `<plan id="${plan.id}" status="${plan.planStatus ?? 'draft'}" path="${plan.absolutePath}">`,
    '这是本次会话要实现/继续实现的方案。完整正文在 `path` 指向的文件里，动手前先用 Read 打开它；',
    '严格按阶段执行，不要扩大范围，每完成一个阶段简要汇报。',
    `标题：${plan.title}`,
    '</plan>',
  ].join('\n');
}
