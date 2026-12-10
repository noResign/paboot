/** Parse the `- [ ]` / `- [x]` stages of a plan body (mirrors the daemon). */

export interface PlanStage {
  index: number;
  done: boolean;
  text: string;
}

const TASK_RE = /^(\s*[-*]\s+)\[([ xX])\]\s+(.*)$/;
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;

function taskMatches(body: string): RegExpExecArray[] {
  const matches: RegExpExecArray[] = [];
  let fence: { marker: '`' | '~'; length: number } | null = null;
  for (const line of body.split('\n')) {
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
    if (match) matches.push(match);
  }
  return matches;
}

export function parsePlanTasks(body: string): PlanStage[] {
  return taskMatches(body).map((match, index) => ({
    index,
    done: match[2]!.toLowerCase() === 'x',
    text: match[3]!.trim(),
  }));
}
