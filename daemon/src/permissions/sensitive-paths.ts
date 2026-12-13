import path from 'node:path';

/**
 * Credential-bearing files that a remote peer must never read.
 *
 * One definition for every enforcement point (builtin path policy, grep/glob
 * filtering, the peer tool policy used for hook-driven runtimes), so the lists
 * cannot drift apart. It is a deny-list of well-known secret locations, not a
 * proof that everything else is safe.
 */

/** Any path with one of these directories in it is sensitive. */
const SENSITIVE_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.azure']);

/** `<dir>/<file>` pairs that are sensitive although the directory is not. */
const SENSITIVE_DIR_FILES: ReadonlyArray<readonly [string, string]> = [
  ['.docker', 'config.json'],
  ['.git', 'config'],
  ['gcloud', 'credentials.db'],
  ['gcloud', 'application_default_credentials.json'],
];

const SENSITIVE_NAMES = new Set([
  '.env',
  '.npmrc',
  '.netrc',
  '.pgpass',
  '.pypirc',
  '.htpasswd',
  '.git-credentials',
  '.vault-token',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
]);

const SENSITIVE_EXTENSIONS = ['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore'];

/** `.env.example` and friends are templates, not secrets. */
const ENV_TEMPLATE_SUFFIXES = new Set(['example', 'sample', 'template', 'dist']);

export function isSensitivePath(candidate: string): boolean {
  const resolved = path.resolve(candidate);
  const segments = resolved.split(path.sep).filter(Boolean);
  const name = (segments[segments.length - 1] ?? '').toLowerCase();
  const parents = segments.slice(0, -1).map((segment) => segment.toLowerCase());

  if (parents.some((segment) => SENSITIVE_DIRS.has(segment)) || SENSITIVE_DIRS.has(name)) return true;
  const parent = parents[parents.length - 1];
  if (parent && SENSITIVE_DIR_FILES.some(([dir, file]) => dir === parent && file === name)) return true;

  if (SENSITIVE_NAMES.has(name)) return true;
  if (name.startsWith('.env.')) return !ENV_TEMPLATE_SUFFIXES.has(name.slice('.env.'.length));
  return SENSITIVE_EXTENSIONS.some((ext) => name.endsWith(ext));
}
