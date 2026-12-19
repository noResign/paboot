import { CabinetPage } from '../cabinet/CabinetPage';
import { TasksPage } from '../tasks/TasksPage';
import { TodosPage } from '../todos/TodosPage';
import { shellModules } from './moduleRegistry';

let registered = false;

/**
 * Register the default built-in left-rail modules (`tasks`, `todos`, `cabinet`)
 * through the same pluggable `ShellModuleRegistry` used by space-scoped views.
 * Idempotent: safe to call multiple times across HMR / tests.
 */
export function ensureBuiltinShellModules(): void {
  if (registered) return;
  registered = true;

  shellModules.register({
    id: 'tasks',
    label: '定时任务',
    icon: 'clock',
    scope: 'global',
    order: 10,
    shortcut: 'go-tasks',
    onSelect: (ctx) => ctx.clearTaskFilter(),
    render: (ctx) => (
      <TasksPage
        connectionId={ctx.connectionId}
        currentWorkspaceId={ctx.currentWorkspaceId}
        workspaces={ctx.workspaces}
        taskFilter={ctx.taskFilter}
        onClearTaskFilter={ctx.clearTaskFilter}
        onOpenSession={ctx.openSessionInWorkspace}
      />
    ),
  });

  shellModules.register({
    id: 'todos',
    label: '待办',
    icon: 'sliders',
    scope: 'global',
    order: 20,
    shortcut: 'go-todos',
    render: (ctx) => (
      <TodosPage
        connectionId={ctx.connectionId}
        workspaces={ctx.workspaces}
        currentWorkspaceId={ctx.currentWorkspaceId}
      />
    ),
  });

  shellModules.register({
    id: 'cabinet',
    label: '内阁',
    icon: 'cabinet',
    scope: 'global',
    order: 30,
    shortcut: 'go-cabinet',
    render: (ctx) => (
      <CabinetPage
        connectionId={ctx.connectionId}
        currentWorkspaceId={ctx.currentWorkspaceId}
        workspaces={ctx.visibleWorkspaces}
        onSwitchWorkspace={ctx.switchWorkspace}
        onOpenSession={ctx.openSession}
        onDeleteSession={ctx.deleteSession}
      />
    ),
  });
}
