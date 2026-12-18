import type { ReactElement } from 'react';
import { comboLabel } from '../../shortcuts/shortcuts';
import { IS_MAC } from '../../ui/platform';
import { Icon, type IconName } from '../../ui/Icon';

export type ShellPage = 'chat' | 'settings' | 'tasks' | 'todos' | 'cabinet';

interface Props {
  page: ShellPage;
  onGoChat(): void;
  onGoTasks(): void;
  onGoTodos(): void;
  onGoCabinet(): void;
  onOpenSearch(): void;
  onGoSettings(): void;
}

/**
 * The far-left app rail: global destinations, not workspace content. It stays
 * visible when the session rail is collapsed, so these entries never disappear
 * with ⌘B.
 */
interface Item {
  id: ShellPage;
  label: string;
  icon: IconName;
  combo: string;
  run(): void;
}

export function ActivityBar({
  page,
  onGoChat,
  onGoTasks,
  onGoTodos,
  onGoCabinet,
  onOpenSearch,
  onGoSettings,
}: Props) {
  const top: Item[] = [
    { id: 'chat', label: '会话', icon: 'message', combo: 'go-sessions', run: onGoChat },
    // Todos sit directly under scheduled tasks, as separate global destinations.
    { id: 'tasks', label: '定时任务', icon: 'clock', combo: 'go-tasks', run: onGoTasks },
    { id: 'todos', label: '待办', icon: 'sliders', combo: 'go-todos', run: onGoTodos },
    { id: 'cabinet', label: '内阁', icon: 'cabinet', combo: 'go-cabinet', run: onGoCabinet },
  ];
  // Settings is an occasional destination: pinned to the bottom-left corner.
  const bottom: Item = {
    id: 'settings',
    label: '设置',
    icon: 'settings',
    combo: 'go-settings',
    run: onGoSettings,
  };

  const render = (item: Item): ReactElement => {
    const active = page === item.id;
    return (
      <button
        key={item.id}
        className={`activity-btn${active ? ' active' : ''}`}
        title={`${item.label} ${comboLabel(item.combo, IS_MAC)}`}
        aria-label={item.label}
        aria-current={active ? 'page' : undefined}
        onClick={item.run}
      >
        <Icon name={item.icon} size={18} />
      </button>
    );
  };

  return (
    <nav className="activity-bar" aria-label="主导航">
      {top.map(render)}
      <button
        type="button"
        className="activity-btn activity-btn-bottom"
        title={`命令面板 / 搜索 ${comboLabel('command-palette', IS_MAC)}`}
        aria-label="搜索"
        onClick={onOpenSearch}
      >
        <Icon name="search" size={18} />
      </button>
      {render(bottom)}
    </nav>
  );
}
