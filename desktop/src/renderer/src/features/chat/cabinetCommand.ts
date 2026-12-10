/**
 * `/cabinet` starts a meeting from the current conversation. The idea may span
 * multiple lines; an empty idea lets the dialog suggest one from the transcript.
 */
export function parseCabinetCommand(text: string): { idea: string } | null {
  const match = /^\/cabinet(?:\s+([\s\S]*))?$/.exec(text.trim());
  if (!match) return null;
  return { idea: (match[1] ?? '').trim() };
}
