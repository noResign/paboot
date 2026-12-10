import type { McpTool } from '../../../types.js';

export const updatePlanTaskTool: McpTool = {
  definition: {
    name: 'update_plan_task',
    description:
      'Mark one stage of the plan bound to this implementation session as done (or undone). `index` is the zero-based position among the `- [ ]` / `- [x]` task lines in the plan body. Use it as you finish each stage; do not rewrite the whole plan.',
    inputSchema: {
      type: 'object',
      properties: {
        index: { type: 'number', description: 'Zero-based stage index among the checkbox lines.' },
        done: { type: 'boolean', description: 'True to check the stage, false to uncheck it.' },
      },
      required: ['index', 'done'],
    },
  },
  run(args, ctx) {
    return ctx.callDaemon('POST', '/api/internal/mcp/update-plan-task', {
      runId: ctx.runId,
      index: args.index,
      done: args.done,
    });
  },
};
