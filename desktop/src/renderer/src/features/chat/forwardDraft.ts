import type { SessionDto } from '../../../../shared/contract';

/** Candidate sessions a Bot conclusion can be sent to (same workspace, interactive). */
export function forwardTargetCandidates(
  sessions: readonly SessionDto[],
  currentSessionId: string | null,
): SessionDto[] {
  return sessions
    .filter(
      (session) =>
        session.id !== currentSessionId &&
        session.purpose !== 'peer' &&
        session.purpose !== 'task_config',
    )
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
}

/** Combine the user's lead-in note with the forwarded Bot conclusion. */
export function composeForwardPrompt(note: string, body: string): string {
  const trimmedNote = note.trim();
  const trimmedBody = body.trim();
  if (!trimmedBody) return trimmedNote;
  if (!trimmedNote) return trimmedBody;
  return `${trimmedNote}\n\n${trimmedBody}`;
}
