/**
 * 空间 UI 唯一入口（放入 `desktop/src/renderer/src/custom-spaces/<space-key>/index.tsx` 自动扫描）。
 *
 * 目录内可以任意拆分多个页面、子组件（components/）、接口封装（api.ts）、状态（store.ts）与样式（styles.css）；
 * 仅本入口文件会被自动扫描注册，可导出单个模块或模块数组（例如自媒体空间同时挂「创作台」「运营数据」两个左侧栏页）。
 */
import type { ShellModuleDescriptor } from '../../features/shell/moduleRegistry';
import { BoardPage } from './BoardPage';

const modules: ShellModuleDescriptor[] = [
  {
    id: 'custom-demo-board', // 与 space.json 中 ui.navItems[].viewKey 一一对应
    label: '看板',
    icon: 'file',
    scope: 'space',
    order: 10,
    render: (ctx) => <BoardPage ctx={ctx} />,
  },
];

export default modules;
