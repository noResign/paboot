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
  // Direct references to daemon internals or host credential directories
  // (covers ~/, $HOME/, ${HOME}/, %USERPROFILE%\, /Users/<u|*>/.ssh, /home/<u|*>/.ssh, etc.)
  /(?:^|[\s"'`=/\\])(?:\.paboot(?:[/\\]|$)|(?:~|\$\{?HOME\}?|%USERPROFILE%|\/(?:Users|home)\/[^/\s"'`]+)[/\\]\.(?:ssh|aws|gnupg|kube)\b|\/etc\/(?:passwd|shadow|sudoers)\b)/i,
  // Bare credential directory references (e.g. `.ssh/id_rsa`, `.aws/credentials`)
  /(?:^|[\s"'`=/\\])\.(?:ssh|aws|gnupg|kube)[/\\]/i,
];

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

function checkCommand(command: string, depth: number): boolean {
  const cmd = command.trim();
  if (!cmd) return false;
  if (DANGEROUS_FULL_COMMAND_PATTERNS.some((re) => re.test(cmd))) return true;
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
      if (inner && checkCommand(inner, depth + 1)) return true;
    }
  }
  return false;
}

export function isDangerousBash(command: string): boolean {
  return checkCommand(command, 0);
}
