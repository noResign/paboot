import type { McpTool } from '../../../types.js';
import { addSubtaskTool } from './add-subtask.js';
import { addTodoTool } from './add-todo.js';
import { completeTodoTool } from './complete-todo.js';
import { deleteSubtaskTool } from './delete-subtask.js';
import { deleteTodoTool } from './delete-todo.js';
import { listTodosTool } from './list-todos.js';
import { toggleSubtaskTool } from './toggle-subtask.js';
import { updateTodoTool } from './update-todo.js';

export const TOOLS: McpTool[] = [
  addTodoTool,
  updateTodoTool,
  completeTodoTool,
  deleteTodoTool,
  listTodosTool,
  addSubtaskTool,
  toggleSubtaskTool,
  deleteSubtaskTool,
];

export const TOOLS_BY_NAME = new Map(TOOLS.map((tool) => [tool.definition.name, tool]));
