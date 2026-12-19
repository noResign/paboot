import type { ReactElement } from 'react';
import { comboLabel } from '../../shortcuts/shortcuts';
import { IS_MAC } from '../../ui/platform';
import { Icon, type IconName } from '../../ui/Icon';
import type { ShellPage } from './moduleRegistry';

export type { ShellPage } from './moduleRegistry';

export interface ActivityNavItem {
  id: ShellPage;
  label: string;
  icon: IconName;
  combo?: string;
  run(): void;
}

interface Props {
  page: ShellPage;
  globalItems: readonly ActivityNavItem[];
  spaceItems: readonly ActivityNavItem[];
  onOpenSearch(): void;
  onGoSettings(): void;
}

/**
 * The far-left app rail: global destinations at the top, an optional divider +
 * space-contributed extension destinations in the middle, and search/settings
 * pinned at the bottom. Stays visible when the session rail collapses (`⌘B`).
 */
export function ActivityBar({
  page,
  globalItems,
  spaceItems,
  onOpenSearch,
  onGoSettings,
}: Props) {
  const settingsItem: ActivityNavItem = {
    id: 'settings',
    label: '设置',
    icon: 'settings',
    combo: 'go-settings',
    run: onGoSettings,
  };

  const render = (item: ActivityNavItem): ReactElement => {
    const active = page === item.id;
    const shortcut = item.combo ? comboLabel(item.combo, IS_MAC) : '';
    const title = shortcut ? `${item.label} ${shortcut}` : item.label;
    return (
      <button
        key={item.id}
        type="button"
        className={`activity-btn${active ? ' active' : ''}`}
        title={title}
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
      {globalItems.map(render)}
      {spaceItems.length > 0 && (
        <>
          <div className="activity-divider" role="separator" aria-hidden="true" />
          {spaceItems.map(render)}
        </>
      )}
      <button
        type="button"
        className="activity-btn activity-btn-bottom"
        title={`命令面板 / 搜索 ${comboLabel('command-palette', IS_MAC)}`}
        aria-label="搜索"
        onClick={onOpenSearch}
      >
        <Icon name="search" size={18} />
      </button>
      {render(settingsItem)}
    </nav>
  );
}
