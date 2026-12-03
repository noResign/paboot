import type { McpTool } from '../../../types.js';
import { savePlanTool } from './save-plan.js';

export const TOOLS: McpTool[] = [savePlanTool];

export const TOOLS_BY_NAME = new Map(TOOLS.map((tool) => [tool.definition.name, tool]));
