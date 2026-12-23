import type { ToolResult } from '../tools/types.js';

export interface DoomLoopState {
  exactFailureCounts: Map<string, number>;
  consecutiveErrorSteps: number;
}

export function createDoomLoopState(): DoomLoopState {
  return { exactFailureCounts: new Map(), consecutiveErrorSteps: 0 };
}

/**
 * Append a system note when the same failing call repeats or several tool
 * steps fail in a row. Non-error / interrupted results reset the exact-call
 * streak for that key.
 */
export function applyDoomLoopNote(
  toolName: string,
  rawArgs: string,
  result: ToolResult,
  state: DoomLoopState,
): ToolResult {
  const key = `${toolName}:${rawArgs.trim()}`;
  if (!result.isError || result.interrupted) {
    state.exactFailureCounts.delete(key);
    return result;
  }
  const count = (state.exactFailureCounts.get(key) ?? 0) + 1;
  state.exactFailureCounts.set(key, count);
  if (count >= 3) {
    return {
      ...result,
      content:
        `${result.content}\n\n` +
        `[system note: This exact ${toolName} call has failed ${count} times in a row. Stop repeating the same arguments — inspect the error or surrounding files, or try a different approach.]`,
    };
  }
  if (state.consecutiveErrorSteps >= 4) {
    return {
      ...result,
      content:
        `${result.content}\n\n` +
        '[system note: Multiple consecutive tool steps failed. Pause and re-check your assumptions or read the relevant context before retrying.]',
    };
  }
  return result;
}
