/** Parse and toggle markdown task-list stages inside a plan. */

export interface PlanTask {
  /** Zero-based position among checkbox lines, stable for a given body. */
  index: number;
  done: boolean;
  text: string;
}

export interface PlanProgress {
  done: number;
  total: number;
  tasks: PlanTask[];
}

const TASK_RE = /^(\s*[-*]\s+)\[([ xX])\]\s+(.*)$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

interface TaskLine {
  lineIndex: number;
  match: RegExpExecArray;
}

function findTaskLines(lines: string[]): TaskLine[] {
  const tasks: TaskLine[] = [];
  let fence: { marker: '`' | '~'; length: number } | null = null;
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    if (fence) {
      const close = FENCE_RE.exec(line);
      if (
        close &&
        close[1]![0] === fence.marker &&
        close[1]!.length >= fence.length &&
        !close[2]!.trim()
      ) {
        fence = null;
      }
      continue;
    }
    const open = FENCE_RE.exec(line);
    if (open) {
      fence = {
        marker: open[1]![0] as '`' | '~',
        length: open[1]!.length,
      };
      continue;
    }
    const match = TASK_RE.exec(line);
    if (match) tasks.push({ lineIndex, match });
  }
  return tasks;
}

export function parsePlanProgress(body: string): PlanProgress | null {
  const tasks = findTaskLines(body.split('\n')).map(({ match }, index): PlanTask => ({
    index,
    done: match[2]!.toLowerCase() === 'x',
    text: match[3]!.trim(),
  }));
  if (tasks.length === 0) return null;
  return { done: tasks.filter((task) => task.done).length, total: tasks.length, tasks };
}

/** Returns the rewritten body, or null when there is no task at `index`. */
export function togglePlanTask(body: string, index: number, done: boolean): string | null {
  const lines = body.split('\n');
  const task = findTaskLines(lines)[index];
  if (!task) return null;
  lines[task.lineIndex] = lines[task.lineIndex]!.replace(
    /\[[ xX]\]/,
    `[${done ? 'x' : ' '}]`,
  );
  return lines.join('\n');
}
