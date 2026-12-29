import type { ToolDescriptor } from '../types.js';
import type { ToolCallContext, ToolImplementation, ToolResult } from '../tools/types.js';
import { ToolError } from '../tools/types.js';
import type { RuntimeHomes } from '../../../skills/apply.js';
import { applySkill } from '../../../skills/apply.js';
import { SKILL_ID_PATTERN } from '../../../skills/registry.js';
import type { SkillScope } from '../../../skills/roots.js';
import { SkillError, upsertSkill, type SkillWriteInput } from '../../../skills/service.js';

export interface SaveSkillToolOptions {
  workspacePath: string;
  dataDir: string;
  runtimeHomes: RuntimeHomes;
  /** Read-only template skill roots so workspace overrides can replace managed template copies/links. */
  extraManagedRoots?: readonly string[];
  /** Shared user scope writes to the daemon data dir; disabled for strict/peer runs. */
  allowUserScope?: boolean;
}

interface SaveSkillArgs {
  id: string;
  scope: 'workspace' | 'user';
  input: SkillWriteInput;
}

/**
 * Installs a skill into paboot's canonical directory and links it into the
 * runtime mirrors. It intentionally bypasses the workspace path policy: the
 * user scope lives under the daemon data dir, which ordinary writes cannot
 * reach, while the tool still goes through the normal write approval.
 */
export function createSaveSkillTool(options: SaveSkillToolOptions): ToolImplementation {
  const descriptor: ToolDescriptor = {
    name: 'save_skill',
    title: 'Save Skill',
    description:
      'Create or update a skill in paboot\'s canonical skill directory (`<workspace>/.paboot/skills/<id>/SKILL.md`, ' +
      'or the shared user scope under the paboot data dir). SKILL.md is generated from the arguments, and paboot ' +
      'links the skill into Claude/Codex/DSH/Antigravity automatically. Use this when the user asks to install or create a skill; ' +
      'do not hand-write `.claude/`, `.codex/`, `.dsh/`, or `.agents/` skill folders — paboot owns those mirrors. ' +
      'Default scope is `workspace`; use `user` only for a skill meant to be shared across projects.',
    inputSchema: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Skill id matching ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$; also the directory name.',
        },
        description: { type: 'string', description: 'One-line description shown in the skill catalog.' },
        body: { type: 'string', description: 'Markdown instructions in SKILL.md after the frontmatter.' },
        name: { type: 'string', description: 'Display name; defaults to the id.' },
        whenToUse: { type: 'string', description: 'Optional hint for when the skill applies.' },
        allowedTools: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional advisory tool allowlist.',
        },
        files: {
          type: 'array',
          description: 'Optional supporting files under references/ or scripts/.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              content: { type: 'string' },
            },
            required: ['path', 'content'],
            additionalProperties: false,
          },
        },
        scope: {
          type: 'string',
          enum: ['workspace', 'user'],
          description: '`workspace` (default) or `user`.',
        },
      },
      required: ['id', 'description', 'body'],
      additionalProperties: false,
    },
    source: { kind: 'native', id: 'builtin' },
    sideEffect: 'write',
    concurrencySafe: false,
    timeoutMs: 30_000,
  };

  return {
    descriptor,
    call(input: unknown, _context: ToolCallContext): ToolResult {
      const args = parseArgs(input, options);
      const scope: SkillScope =
        args.scope === 'user'
          ? { kind: 'user', dataDir: options.dataDir }
          : { kind: 'workspace', workspacePath: options.workspacePath };
      try {
        const saved = upsertSkill(scope, args.id, args.input);
        const applied = applySkill(scope, args.id, options.runtimeHomes, options.extraManagedRoots);
        const runtimes = applied.applied.length > 0 ? applied.applied.join(', ') : 'none';
        return {
          content:
            `Saved skill ${saved.id} (${args.scope}) at ${saved.path}\n` +
            `Linked into: ${runtimes}` +
            (applied.warnings.length > 0 ? `\nWarnings: ${applied.warnings.join('; ')}` : ''),
          isError: false,
          meta: { skillId: saved.id, scope: args.scope, path: saved.path, runtimes: applied.applied },
        };
      } catch (err) {
        if (err instanceof SkillError) throw new ToolError(err.message, err.code);
        throw err;
      }
    },
  };
}

function parseArgs(input: unknown, options: SaveSkillToolOptions): SaveSkillArgs {
  if (!isRecord(input)) throw new ToolError('save_skill input must be an object', 'skill_invalid_input');
  const id = typeof input['id'] === 'string' ? input['id'].trim() : '';
  if (!SKILL_ID_PATTERN.test(id)) {
    throw new ToolError('id must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$', 'invalid_skill_id');
  }
  const description = typeof input['description'] === 'string' ? input['description'] : '';
  if (!description.trim()) throw new ToolError('description is required', 'invalid_skill');
  const body = typeof input['body'] === 'string' ? input['body'] : '';
  if (!body.trim()) throw new ToolError('body is required', 'invalid_skill');
  const scope = input['scope'] === 'user' ? 'user' : 'workspace';
  if (scope === 'user' && options.allowUserScope !== true) {
    throw new ToolError(
      'the shared user skill scope is disabled in this session; use the workspace scope',
      'skill_scope_denied',
    );
  }
  const allowedTools = Array.isArray(input['allowedTools'])
    ? input['allowedTools'].filter((item): item is string => typeof item === 'string')
    : undefined;
  const files = Array.isArray(input['files'])
    ? input['files']
        .filter(isRecord)
        .filter(
          (item) => typeof item['path'] === 'string' && typeof item['content'] === 'string',
        )
        .map((item) => ({ path: item['path'] as string, content: item['content'] as string }))
    : undefined;
  return {
    id,
    scope,
    input: {
      ...(typeof input['name'] === 'string' ? { name: input['name'] } : {}),
      description,
      ...(typeof input['whenToUse'] === 'string' ? { whenToUse: input['whenToUse'] } : {}),
      ...(allowedTools === undefined ? {} : { allowedTools }),
      ...(files === undefined ? {} : { files }),
      body,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
