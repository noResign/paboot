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
import { createSpaceWriteTools } from './write-tools.js';

export class SpaceAdminToolProvider implements ToolProvider {
  readonly id = 'space-admin';
  private readonly byName: Map<string, ToolImplementation>;

  constructor(
    ctx: AppContext,
    workspaceId: string,
    currentSessionId: string,
    currentRunId: string,
    options: { readOnly?: boolean; parentPermissionMode?: ProductPermissionMode } = {},
  ) {
    this.byName = new Map();
    const tools = [
      ...createSpaceReadTools(ctx, workspaceId, currentSessionId),
      ...(options.readOnly
        ? []
        : createSpaceWriteTools(
            ctx,
            workspaceId,
            currentSessionId,
            currentRunId,
            options.parentPermissionMode,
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
