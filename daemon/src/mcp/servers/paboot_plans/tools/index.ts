import type { McpTool } from '../../../types.js';
import { savePlanTool } from './save-plan.js';
import { updatePlanTaskTool } from './update-plan-task.js';

export const TOOLS: McpTool[] = [savePlanTool, updatePlanTaskTool];

export const TOOLS_BY_NAME = new Map(TOOLS.map((tool) => [tool.definition.name, tool]));
