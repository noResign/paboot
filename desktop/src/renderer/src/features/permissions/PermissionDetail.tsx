import type { ReactNode } from 'react';

/**
 * Per-tool rendering of what is actually being approved. Ported from the mobile
 * page: `Bash` gets the command verbatim (never truncated — you are approving
 * exactly this string), edits get a diff, and anything unrecognised falls back
 * to JSON rather than to a friendly summary that might hide the dangerous part.
 */
export function PermissionDetail({ toolName, toolInput }: { toolName: string; toolInput: unknown }) {
  const input = asRecord(toolInput);

  if (toolName === 'Bash' || toolName === 'TerminalInput') {
    const command = stringOf(input?.['command']) ?? stringOf(input?.['input']) ?? '';
    return <pre className="perm-code mono">{command || JSON.stringify(toolInput, null, 2)}</pre>;
  }

  if (toolName === 'Write') {
    return (
      <div className="perm-stack">
        <PathLine path={stringOf(input?.['file_path'])} />
        <pre className="perm-code mono">{stringOf(input?.['content']) ?? ''}</pre>
      </div>
    );
  }

  if (toolName === 'Edit' || toolName === 'MultiEdit') {
    // Codex asks for a whole file-change batch (`changes`), not one old/new
    // pair: `path`, `kind` and a unified `diff` per file. Without this branch
    // the card showed "(未提供路径)" and an empty diff for every Codex edit.
    if (input && 'changes' in input) {
      const changes = Array.isArray(input['changes']) ? (input['changes'] as unknown[]) : null;
      return (
        <div className="perm-stack">
          {stringOf(input['reason']) && <div className="perm-meta">{stringOf(input['reason'])}</div>}
          {changes && changes.length > 0 ? (
            changes.map((raw, index) => {
              const change = asRecord(raw);
              const kind = asRecord(change?.['kind']);
              const movePath = stringOf(kind?.['move_path']) ?? stringOf(kind?.['movePath']);
              return (
                <div className="perm-stack" key={index}>
                  <PathLine path={stringOf(change?.['path'])} />
                  <div className="perm-meta">
                    {stringOf(kind?.['type']) ?? 'update'}
                    {movePath ? ` → ${movePath}` : ''}
                  </div>
                  <pre className="perm-code mono">
                    {stringOf(change?.['diff']) ?? JSON.stringify(change ?? raw, null, 2)}
                  </pre>
                </div>
              );
            })
          ) : (
            // Codex may ask without a preceding fileChange item; show the raw
            // request rather than an empty card.
            <pre className="perm-code mono">{JSON.stringify(toolInput, null, 2)}</pre>
          )}
        </div>
      );
    }
    const edits = Array.isArray(input?.['edits']) ? (input.edits as unknown[]) : null;
    if (edits) {
      return (
        <div className="perm-stack">
          <PathLine path={stringOf(input?.['file_path'])} />
          {edits.map((raw, index) => {
            const edit = asRecord(raw);
            return <Diff key={index} oldText={stringOf(edit?.['old_string']) ?? ''} newText={stringOf(edit?.['new_string']) ?? ''} />;
          })}
        </div>
      );
    }
    return (
      <div className="perm-stack">
        <PathLine path={stringOf(input?.['file_path'])} />
        <Diff oldText={stringOf(input?.['old_string']) ?? ''} newText={stringOf(input?.['new_string']) ?? ''} />
      </div>
    );
  }

  if (toolName === 'Permissions') {
    // Codex asks in terms of grants, not commands.
    const network = asRecord(input?.['network']);
    const special = Array.isArray(input?.['special']) ? (input.special as unknown[]) : [];
    return (
      <div className="perm-stack">
        {stringOf(input?.['path']) && <PathLine path={stringOf(input?.['path'])} />}
        {network && (
          <div className="perm-meta">
            网络：{network['enabled'] === true ? '请求访问' : '不需要'}
            {network['hosts'] ? ` · ${JSON.stringify(network['hosts'])}` : ''}
          </div>
        )}
        {special.length > 0 && (
          <div className="perm-meta">
            特殊权限：{special.map((entry) => CODEX_SPECIAL_LABEL[String(entry)] ?? String(entry)).join('、')}
          </div>
        )}
        {!network && special.length === 0 && <pre className="perm-code mono">{JSON.stringify(toolInput, null, 2)}</pre>}
      </div>
    );
  }

  if (toolName.startsWith('space_')) {
    const summaryLines = summarizeSpaceAdminPermission(toolName, input);
    if (summaryLines.length > 0) {
      return (
        <div className="perm-stack">
          {summaryLines.map((line, index) => (
            <div className="perm-meta" key={index}>
              {line}
            </div>
          ))}
          <pre className="perm-code mono">{JSON.stringify(toolInput, null, 2)}</pre>
        </div>
      );
    }
  }

  return <pre className="perm-code mono">{JSON.stringify(toolInput, null, 2)}</pre>;
}

function summarizeSpaceAdminPermission(
  toolName: string,
  input: Record<string, unknown> | null,
): string[] {
  if (!input) return [];
  switch (toolName) {
    case 'space_delete_bot':
      return [`永久删除空间 Bot：${stringOf(input['bot']) ?? '(未指定)'}`];
    case 'space_delete_doc':
      return [`永久删除知识文档：${stringOf(input['id']) ?? '(未指定)'}`];
    case 'space_delete_skill':
      return [`永久删除工作区技能：${stringOf(input['id']) ?? '(未指定)'}`];
    case 'space_delete_session':
      return [`永久删除会话（含底层 runtime 会话记录）：${stringOf(input['sessionId']) ?? '(未指定)'}`];
    case 'space_apply_template': {
      const lines = [`套用空间模版：${stringOf(input['templateKey']) ?? '(未指定)'}`];
      if (input['overwriteDocs'] === true) lines.push('覆盖已改动的模版文档：是');
      if (input['restoreMissingBots'] === true) lines.push('恢复已删除的预设 Bot：是');
      return lines;
    }
    case 'space_update_workspace_settings': {
      const lines: string[] = [];
      if (stringOf(input['name'])) lines.push(`重命名空间：${stringOf(input['name'])}`);
      if ('defaultRuntime' in input) {
        lines.push(`默认引擎：${stringOf(input['defaultRuntime']) ?? '清空'}`);
      }
      if ('defaultPermissionMode' in input) {
        lines.push(`默认权限：${stringOf(input['defaultPermissionMode']) ?? '跟随全局'}`);
      }
      if (Array.isArray(input['addDirs']) && input['addDirs'].length > 0) {
        lines.push(`附加目录：+${input['addDirs'].length} 项`);
      }
      if (Array.isArray(input['removeDirs']) && input['removeDirs'].length > 0) {
        lines.push(`移除目录：-${input['removeDirs'].length} 项`);
      }
      return lines;
    }
    default:
      return [];
  }
}

function PathLine({ path }: { path: string | null }): ReactNode {
  return <div className="perm-path mono">{path ?? '(未提供路径)'}</div>;
}

function Diff({ oldText, newText }: { oldText: string; newText: string }): ReactNode {
  return (
    <div className="perm-diff mono">
      {oldText.split('\n').map((line, index) => (
        <div key={`o${index}`} className="diff-line removed">
          - {line}
        </div>
      ))}
      {newText.split('\n').map((line, index) => (
        <div key={`n${index}`} className="diff-line added">
          + {line}
        </div>
      ))}
    </div>
  );
}

const CODEX_SPECIAL_LABEL: Record<string, string> = {
  read_outside_workspace: '读取工作区外文件',
  write_outside_workspace: '写入工作区外文件',
  network: '访问网络',
  unsandboxed: '以非沙箱方式运行',
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function stringOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
