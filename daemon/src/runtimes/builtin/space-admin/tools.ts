import type { AppContext } from '../../../app/context.js';
import type { ProductPermissionMode } from '../../../permissions/permission-mode.js';
import type { ToolDescriptor } from '../types.js';
import {
  ToolNotFoundError,
  type ToolCallContext,
  type ToolImplementation,
  type ToolProvider,
  type ToolProviderContext,
  type ToolResult,
} from '../tools/types.js';
import { createSpaceReadTools } from './read-tools.js';
import { createSpaceOrchestrationTools, createSpaceWriteTools } from './write-tools.js';

export type SpaceAdminToolMode = 'full' | 'orchestrate_only' | 'read_only';

export class SpaceAdminToolProvider implements ToolProvider {
  readonly id = 'space-admin';
  private readonly byName: Map<string, ToolImplementation>;

  constructor(
    ctx: AppContext,
    workspaceId: string,
    currentSessionId: string,
    currentRunId: string,
    options: {
      readOnly?: boolean;
      mode?: SpaceAdminToolMode;
      parentPermissionMode?: ProductPermissionMode;
      delegationDepth?: number;
      delegationChainId?: string;
    } = {},
  ) {
    this.byName = new Map();
    const mode: SpaceAdminToolMode = options.mode ?? (options.readOnly ? 'read_only' : 'full');
    const delegationOptions = {
      parentPermissionMode: options.parentPermissionMode,
      delegationDepth: options.delegationDepth,
      delegationChainId: options.delegationChainId,
    };
    const tools = [
      ...createSpaceReadTools(ctx, workspaceId, currentSessionId),
      ...(mode === 'read_only'
        ? []
        : mode === 'orchestrate_only'
          ? createSpaceOrchestrationTools(
              ctx,
              workspaceId,
              currentSessionId,
              currentRunId,
              delegationOptions,
            )
          : createSpaceWriteTools(
              ctx,
              workspaceId,
              currentSessionId,
              currentRunId,
              delegationOptions,
            )),
    ];
    for (const tool of tools) {
      this.byName.set(tool.descriptor.name, tool);
    }
  }

  list(_context: ToolProviderContext): ToolDescriptor[] {
    return [...this.byName.values()].map((tool) => tool.descriptor);
  }

  call(context: ToolCallContext, name: string, input: unknown): Promise<ToolResult> | ToolResult {
    const tool = this.byName.get(name);
    if (!tool) throw new ToolNotFoundError(name);
    return tool.call(input, context);
  }
}
