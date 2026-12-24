import os from 'node:os';

/**
 * Bash 只读命令判定。审批策略：明确只读的命令自动放行，其余（写入/删除/网络/
 * 未知）一律询问。
 *
 * 这是「白名单 + 纯净度」双保险：
 *  1. 命令含 shell 元字符（管道、重定向、`&&`、`;`、`$()`、反引号等）→ 不算只读，
 *     因为可能组合出副作用；
 *  2. 纯净命令的首词（或其版本查询/只读子命令形式）命中白名单 → 只读。
 */
const SHELL_META = /[|><;&`$]/;

export interface BashSafetyOptions {
  /**
   * Workspace-scoped `.paboot` subdirectories that the current local session is
   * allowed to reference in non-destructive Bash commands under `auto` mode
   * (e.g. its own `<dataDir>/workspaces/<workspaceId>`, built-in space /
   * managed cwd, or `<workspace>/.paboot/skills`).
   *
   * Entries without a subpath below `.paboot/` (such as `~/.paboot` itself) are
   * ignored fail-closed.
   */
  allowedPabootRoots?: readonly string[];
  /** Override home directory when expanding `~`, `$HOME`, `${HOME}`, `%USERPROFILE%`. */
  homeDir?: string;
  /**
   * The run's cwd lives inside the daemon data dir (built-in space / managed
   * container), so any relative `..` could reach daemon internals without ever
   * spelling `.paboot`; treat every `..` word as dangerous.
   */
  blockParentTraversal?: boolean;
}

const READ_ONLY_PATTERNS: RegExp[] = [
  // 文件查看 / 搜索
  /^(?:ls|ll|cat|less|more|head|tail|grep|rg|tree|wc)(?:\s|$)/,
  // 系统 / 进程信息
  /^(?:pwd|echo|printf|du|df|free|uname|date|whoami|id|hostname|env|printenv|ps|top|htop|netstat|ss|lsof|which|whereis)(?:\s|$)/,
  // 版本查询
  /^node\s+(?:--version|-v)(?:\s|$)/,
  /^(?:python|python3)\s+(?:--version|-V)(?:\s|$)/,
  /^java\s+(?:-version|--version)(?:\s|$)/,
  // 只读 git 子命令
  /^git\s+(?:status|log|diff|branch|show|remote|rev-parse|ls-files)(?:\s|$)/,
];

export function isReadOnlyBash(command: string): boolean {
  const cmd = command.trim();
  if (!cmd || SHELL_META.test(cmd)) return false;
  return READ_ONLY_PATTERNS.some((re) => re.test(cmd));
}

/**
 * Dangerous or irreversible shell patterns that MUST still require explicit
 * operator approval under `auto` mode.
 *
 * Checked against both the full command string and every segment separated by
 * shell operators (`&&`, `||`, `;`, `|`, newlines) so chained commands like
 * `cd foo && rm -rf /` or `curl ... | bash` are always caught.
 */
const DANGEROUS_FULL_COMMAND_PATTERNS: RegExp[] = [
  // Remote download piped straight into a shell/interpreter
  /\b(?:curl|wget)\b[^|\n]*\|\s*(?:sudo\s+)?(?:(?:\/[^\s/]+)+\/)?(?:sh|bash|zsh|dash|fish|ksh|python|python3|node|perl|ruby|pwsh|powershell)\b/i,
  // Direct references to host credential directories or sensitive system files
  // (covers ~/, $HOME/, ${HOME}/, %USERPROFILE%\, /Users/<u|*>/.ssh, /home/<u|*>/.ssh, etc.)
  // `.paboot` references are checked separately by `referencesDisallowedPabootPath`
  // so local sessions can reference their own workspace knowledge/space/skills dirs.
  /(?:^|[\s"'`=/\\])(?:(?:~|\$\{?HOME\}?|%USERPROFILE%|\/(?:Users|home)\/[^/\s"'`]+)[/\\]\.(?:ssh|aws|gnupg|kube)\b|\/etc\/(?:passwd|shadow|sudoers)\b)/i,
  // Bare credential directory references (e.g. `.ssh/id_rsa`, `.aws/credentials`)
  /(?:^|[\s"'`=/\\])\.(?:ssh|aws|gnupg|kube)[/\\]/i,
];

const PABOOT_MENTION_RE = /(?:^|[\s"'`=/\\;|&<>(){},])\.paboot(?:[/\\]|$|[\s"'`;|&<>(){},])/i;
const PROTECTED_KNOWLEDGE_RELATIVE = new Set(['.paboot-space.json', 'knowledge/.meta.json']);
const FORBIDDEN_PATH_CHARS = /[$`{}\r\n\0;|&<>]/;
const FLAG_OR_ASSIGN_PREFIX = /^[A-Za-z0-9_.-]+=(.+)$/;

interface NormalizedMatchPath {
  path: string;
  isWindowsDrive: boolean;
}

function normalizeMatchPath(raw: string): NormalizedMatchPath | null {
  const slash = raw.replace(/\\/g, '/');
  const isWindowsDrive = /^[A-Za-z]:\//.test(slash) || /^[A-Za-z]:$/.test(slash);
  const isPosixAbs = slash.startsWith('/');
  if (!isWindowsDrive && !isPosixAbs) return null;

  const rawSegments = slash.split('/');
  const out: string[] = [];
  for (let i = 0; i < rawSegments.length; i += 1) {
    const seg = rawSegments[i]!;
    if (i === 0 && isWindowsDrive) {
      out.push(seg.toLowerCase());
      continue;
    }
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    out.push(isWindowsDrive ? seg.toLowerCase() : seg);
  }
  const normalized = isWindowsDrive ? out.join('/') : `/${out.join('/')}`;
  return { path: normalized, isWindowsDrive };
}

function normalizeAllowedPabootRoot(raw: string): NormalizedMatchPath | null {
  const norm = normalizeMatchPath(raw);
  if (!norm) return null;
  const segments = norm.path.split('/').filter(Boolean);
  const pabootIdx = segments.findIndex((seg) => seg.toLowerCase() === '.paboot');
  // Require at least one subpath segment beneath `.paboot/` so `~/.paboot` itself can never be exempted.
  if (pabootIdx < 0 || pabootIdx >= segments.length - 1) return null;
  return norm;
}

/**
 * Split a shell command into words on unquoted whitespace and shell operators
 * while preserving quoted content (including spaces) and concatenating adjacent
 * quoted/unquoted fragments (matching POSIX shell word splitting). Returns
 * `null` on unterminated quotes so callers fail closed.
 */
function tokenizeShellWords(cmd: string): string[] | null {
  const tokens: string[] = [];
  let current = '';
  let hasToken = false;
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < cmd.length; i += 1) {
    const ch = cmd[i]!;
    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && cmd[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/[\s;|&<>()]/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quote !== null) return null;
  if (hasToken) tokens.push(current);
  return tokens;
}

function isAllowedPabootToken(
  token: string,
  allowedRoots: readonly NormalizedMatchPath[],
  homeDir: string,
): boolean {
  let candidate = token;
  const assign = FLAG_OR_ASSIGN_PREFIX.exec(candidate);
  if (assign && !candidate.slice(0, candidate.indexOf('=')).toLowerCase().includes('.paboot')) {
    candidate = assign[1]!;
  }

  const homeNorm = homeDir.replace(/[\\/]+$/, '');
  if (homeNorm) {
    if (/^~[\\/]/.test(candidate)) {
      candidate = `${homeNorm}${candidate.slice(1)}`;
    } else if (/^\$(?:HOME|\{HOME\})[\\/]/.test(candidate)) {
      candidate = `${homeNorm}${candidate.replace(/^\$(?:HOME|\{HOME\})/, '')}`;
    } else if (/^%USERPROFILE%[\\/]/i.test(candidate)) {
      candidate = `${homeNorm}${candidate.slice('%USERPROFILE%'.length)}`;
    }
  }

  if (FORBIDDEN_PATH_CHARS.test(candidate)) return false;
  // POSIX shells treat an unquoted `\` as an escape (`\.\.` → `..`), so a
  // backslash can never be trusted as a path separator outside Windows drive
  // paths, and anything that unescapes into `..` is rejected everywhere (Git
  // Bash on Windows escapes too).
  if (unescapesToDotDot(candidate)) return false;

  const norm = normalizeMatchPath(candidate);
  if (!norm) return false;
  if (!norm.isWindowsDrive && candidate.includes('\\')) return false;

  for (const root of allowedRoots) {
    if (norm.isWindowsDrive !== root.isWindowsDrive) continue;
    const isExact = norm.path === root.path;
    const isChild = !isExact && norm.path.startsWith(`${root.path}/`);
    if (!isExact && !isChild) continue;

    const rel = isExact ? '' : norm.path.slice(root.path.length + 1);
    const relLower = rel.toLowerCase();
    if (PROTECTED_KNOWLEDGE_RELATIVE.has(relLower)) return false;
    if (rel.split('/').some((seg) => seg.startsWith('.') && /[*?[\]]/.test(seg))) return false;
    if (relLower.split('/').includes('.paboot')) return false;
    return true;
  }
  return false;
}

/** True when shell backslash-unescaping (`\.\.`, `.\.`, `\..`) yields a `..`. */
function unescapesToDotDot(word: string): boolean {
  return word.replace(/\\(.)/g, '$1').includes('..');
}

function hasParentTraversal(tokens: readonly string[]): boolean {
  return tokens.some((tok) => tok.includes('..') || unescapesToDotDot(tok));
}

/**
 * `.paboot` mention after shell word assembly, so quote splitting
 * (`.pab""oot`, `'.pab'oot`) and backslash escapes (`.pab\oot`) are caught too.
 */
function mentionsPaboot(word: string): boolean {
  return PABOOT_MENTION_RE.test(word) || PABOOT_MENTION_RE.test(word.replace(/\\(.)/g, '$1'));
}

function referencesDisallowedPabootPath(cmd: string, options?: BashSafetyOptions): boolean {
  const tokens = tokenizeShellWords(cmd);
  const mentioned = PABOOT_MENTION_RE.test(cmd) || (tokens?.some(mentionsPaboot) ?? false);
  if (!mentioned) return false;
  const rawRoots = options?.allowedPabootRoots;
  if (!rawRoots || rawRoots.length === 0) return true;

  const allowedRoots = rawRoots
    .map((root) => normalizeAllowedPabootRoot(root))
    .filter((root): root is NormalizedMatchPath => root !== null);
  if (allowedRoots.length === 0) return true;

  if (!tokens) return true;

  // Fail closed once a `.paboot` root is referenced: any `..` or escaped dot in
  // ANY word could walk back out into daemon internals via a changed working
  // directory (`cd X && cat ../../token`, `tar -C X ../../token`,
  // `git -C X show HEAD:../../token`, `make -C`, `env --chdir`, `find -execdir`).
  if (hasParentTraversal(tokens)) return true;

  const homeDir = options?.homeDir ?? os.homedir();
  let matchedAnyToken = false;
  for (const token of tokens) {
    if (!mentionsPaboot(token)) continue;
    matchedAnyToken = true;
    if (!isAllowedPabootToken(token, allowedRoots, homeDir)) return true;
  }
  return !matchedAnyToken;
}

const DANGEROUS_SEGMENT_PATTERNS: RegExp[] = [
  // Recursive or forced file deletion (POSIX & Windows)
  /^(?:sudo\s+)?rm\s+(?:.*\s)?-(?:[a-zA-Z]*[rRf][a-zA-Z]*|-(?:recursive|force))\b/,
  /^(?:sudo\s+)?find\b.*\s(?:-delete\b|-exec(?:dir)?\s+(?:(?:\/[^\s/]+)+\/)?rm\b)/i,
  /^(?:sudo\s+)?(?:shred|wipefs|mkfs(?:\.\w+)?|fdisk|parted|dd)\b/i,
  /^(?:del|erase)\s+(?:.*\s)?\/[sfq]\b/i,
  /^(?:rd|rmdir)\s+(?:.*\s)?\/s\b/i,
  /^remove-item\b.*\s-(?:recurse|force)\b/i,
  /^format(?:\.com)?\s+[a-z]:/i,
  // Irreversible git operations / remote push (handling quoted `-C "a b"`, `-c k=v`, and `--opt`)
  /^(?:sudo\s+)?git\s+(?:-[cC]\s+(?:"[^"]*"|'[^']*'|\S+)\s+|-\S+\s+)*(?:push|reset\s+--hard|clean\b.*-[a-zA-Z]*f[a-zA-Z]*|branch\s+-D|tag\s+-d|checkout\s+--\s+\.|restore\s+(?:--staged\s+)?\.)(?:\s|$)/,
  // Privilege escalation & permission/ownership mutations
  /^(?:sudo|su|doas|pkexec|runas|chmod|chown|chgrp|icacls|takeown|mount|umount)\b/i,
  // System power & forceful process termination
  /^(?:sudo\s+)?(?:shutdown|reboot|halt|poweroff|killall|pkill)\b/i,
  /^(?:sudo\s+)?kill\s+(?:-9|-KILL|-SIGKILL)\b/,
  // Package publishing & production infra mutation
  /^(?:npm|pnpm|yarn|cargo)\s+publish\b/i,
  /^(?:twine\s+upload|docker\s+push|kubectl\s+(?:delete|apply|replace|patch)|terraform\s+(?:apply|destroy)|helm\s+(?:uninstall|delete))\b/i,
];

const ENV_ASSIGN_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]*)\s+/;
const WRAPPER_PREFIX = /^(?:env(?:\s+-[^\s]+|\s+[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]*))*|command(?:\s+-[pvV])*|nohup|nice(?:\s+-n\s+\S+|\s+-\d+)?|time|exec|builtin)\s+/i;
const XARGS_PREFIX =
  /^xargs(?:\s+(?:-(?:[IJLnPEadRS]|-max-args|-max-procs|-max-lines|-max-chars|-replace|-eof|-delimiter|-arg-file)(?:=\S+|\s+(?:"[^"]*"|'[^']*'|\S+))|-[a-zA-Z0-9-]+))*\s+/;
const SUBSHELL_EXEC = /^(?:(?:\/[^\s/]+)+\/)?(?:sh|bash|zsh|dash|ksh)\s+(?:-[a-zA-Z]*c[a-zA-Z]*)\s+(?:"([\s\S]+)"|'([\s\S]+)'|(.+))$/i;

function normalizeSegment(raw: string): string {
  let seg = raw.trim();
  // Strip leading subshell/grouping punctuation
  seg = seg.replace(/^[({!\s]+/, '').trim();
  // Iteratively strip leading VAR=val assignments, wrapper binaries, and absolute paths
  for (let i = 0; i < 10; i += 1) {
    const before = seg;
    seg = seg.replace(ENV_ASSIGN_PREFIX, '').trim();
    seg = seg.replace(WRAPPER_PREFIX, '').trim();
    // Strip absolute POSIX or Windows path prefix on the first token (e.g. /bin/rm -> rm)
    seg = seg.replace(/^(?:(?:\/[^\s/]+)+|[A-Za-z]:\\(?:[^\s\\]+\\)+)\/([^/\s]+)(?=\s|$)/, '$1');
    seg = seg.replace(/^(?:\/[^\s/]+)+\/([^/\s]+)(?=\s|$)/, '$1');
    seg = seg.replace(/^[A-Za-z]:\\(?:[^\s\\]+\\)+([^\\\s]+)(?=\s|$)/, '$1');
    if (seg === before) break;
  }
  return seg;
}

function checkCommand(command: string, depth: number, options?: BashSafetyOptions): boolean {
  const cmd = command.trim();
  if (!cmd) return false;
  if (DANGEROUS_FULL_COMMAND_PATTERNS.some((re) => re.test(cmd))) return true;
  if (referencesDisallowedPabootPath(cmd, options)) return true;
  if (options?.blockParentTraversal) {
    const words = tokenizeShellWords(cmd);
    if (!words || hasParentTraversal(words)) return true;
  }
  const rawSegments = cmd
    .split(/(?:&&|\|\||[;&|\r\n()]+|\$\(|`)/)
    .map((part) => part.trim())
    .filter(Boolean);
  for (const rawSeg of rawSegments) {
    const seg = normalizeSegment(rawSeg);
    if (!seg) continue;
    if (DANGEROUS_SEGMENT_PATTERNS.some((re) => re.test(seg))) return true;
    // Unwrap `xargs [flags] <cmd ...>`
    if (/^xargs\b/i.test(seg)) {
      const unwrapped = seg.replace(XARGS_PREFIX, '').trim();
      if (unwrapped && unwrapped !== seg) {
        const inner = normalizeSegment(unwrapped);
        if (DANGEROUS_SEGMENT_PATTERNS.some((re) => re.test(inner))) return true;
      }
    }
    // Unwrap `bash -c "..."` / `sh -lc '...'` (bounded recursion)
    if (depth < 2) {
      const sub = SUBSHELL_EXEC.exec(seg);
      const inner = sub?.[1] ?? sub?.[2] ?? sub?.[3];
      if (inner && checkCommand(inner, depth + 1, options)) return true;
    }
  }
  return false;
}

export function isDangerousBash(command: string, options?: BashSafetyOptions): boolean {
  return checkCommand(command, 0, options);
}
