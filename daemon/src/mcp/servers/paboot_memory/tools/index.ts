import type { McpTool } from '../../../types.js';
import { memoryForgetTool } from './memory-forget.js';
import { memorySaveTool } from './memory-save.js';
import { memorySourceTool } from './memory-source.js';
import { memoryTimelineTool } from './memory-timeline.js';
import { searchMemoryTool } from './search-memory.js';

export const TOOLS: McpTool[] = [
  searchMemoryTool,
  memoryTimelineTool,
  memorySourceTool,
  memorySaveTool,
  memoryForgetTool,
];
