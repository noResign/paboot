import path from 'node:path';

/**
 * Hard denies for every profile. Grants normally exclude these paths, but an
 * overlapping workspace (for example `~/.paboot` itself) must not expose the
 * daemon's credentials, database, attachment store, other workspaces' knowledge
 * or the memory database. Reads are otherwise ungated under `local`, so these
 * roots are the only barrier.
 */
export function hardDenyRoots(dataDir: string, extraRoots: readonly string[] = []): string[] {
  const roots = [
    path.join(dataDir, 'token'),
    path.join(dataDir, 'paboot.sqlite'),
    path.join(dataDir, 'paboot.sqlite-wal'),
    path.join(dataDir, 'paboot.sqlite-shm'),
    path.join(dataDir, 'providers.json'),
    path.join(dataDir, 'builtin.json'),
    path.join(dataDir, 'paboot.lock'),
    path.join(dataDir, 'attachments'),
    path.join(dataDir, 'workspaces'),
    path.join(dataDir, 'memory'),
    path.join(dataDir, 'custom-spaces'),
  ];
  for (const extra of extraRoots) {
    if (extra && !roots.includes(extra)) roots.push(extra);
  }
  return roots;
}
