/**
 * 自动加载的空间能力模块（Daemon 启动时自动扫描 `<spaceDir>/capability.mjs`）。
 *
 * 无需修改或重新编译 daemon 源码：把整个 `custom-demo/` 目录放进
 * `~/.paboot/custom-spaces/custom-demo/`，重启 daemon 即自动注册：
 * 1. 鉴权 HTTP 路由：供 Desktop 左侧栏原生页面读写看板数据；
 * 2. 语义上下文注入：自动将活跃条目指针注入所有 runtime（Builtin / Claude / Codex / DeepSeek）；
 * 3. 与同目录下的 `mcp/board-mcp.mjs` 共用同一份 `<dataDir>/workspaces/<id>/custom-board.json`。
 */
import fs from 'node:fs';
import path from 'node:path';

const VALID_STATUSES = new Set(['open', 'in_progress', 'done']);

const SEED_ITEMS = [
  {
    id: 'ITEM-101',
    title: '本周主题选题与大纲',
    status: 'in_progress',
    tag: '创作',
    summary: '整理核心观点、参考资料与结构大纲，确认最终发布节奏。',
  },
  {
    id: 'ITEM-102',
    title: '复盘数据指标与改进点',
    status: 'open',
    tag: '运营',
    summary: '汇总近期关键转化/互动数据，提炼下阶段优化动作。',
  },
];

function storeFile(dataDir, workspaceId) {
  return path.join(dataDir, 'workspaces', workspaceId, 'custom-board.json');
}

function readItems(dataDir, workspaceId) {
  const file = storeFile(dataDir, workspaceId);
  try {
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch {
    // Fall back to seed items if malformed.
  }
  return SEED_ITEMS.map((item) => ({ ...item }));
}

function writeItems(dataDir, workspaceId, items) {
  const file = storeFile(dataDir, workspaceId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
}

export default {
  id: 'custom-demo-board',
  // 省略 spaceKeys 时也会自动限定在当前空间 key（`custom-demo`）下生效。
  spaceKeys: ['custom-demo'],

  registerRoutes(app, ctx) {
    app.get('/api/spaces/custom-demo/workspaces/:id/items', (req, res) => {
      const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
      if (!workspace) {
        res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
        return;
      }
      res.json({ items: readItems(ctx.config.dataDir, workspace.id) });
    });

    app.post('/api/spaces/custom-demo/workspaces/:id/items', (req, res) => {
      const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
      if (!workspace) {
        res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
        return;
      }
      const body = req.body ?? {};
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      if (!title) {
        res.status(400).json({ error: 'title is required', code: 'bad_request' });
        return;
      }
      const items = readItems(ctx.config.dataDir, workspace.id);
      const next = {
        id: `ITEM-${100 + items.length + 1}`,
        title,
        status: 'open',
        tag: typeof body.tag === 'string' && body.tag.trim() ? body.tag.trim() : '通用',
        summary: typeof body.summary === 'string' ? body.summary.trim() : '',
      };
      items.push(next);
      writeItems(ctx.config.dataDir, workspace.id, items);
      res.status(201).json({ item: next });
    });

    app.patch('/api/spaces/custom-demo/workspaces/:id/items/:itemId', (req, res) => {
      const workspace = ctx.db.workspaces.getWorkspace(req.params.id);
      if (!workspace) {
        res.status(404).json({ error: 'workspace not found', code: 'workspace_not_found' });
        return;
      }
      const body = req.body ?? {};
      const items = readItems(ctx.config.dataDir, workspace.id);
      const target = items.find((item) => item.id === req.params.itemId);
      if (!target) {
        res.status(404).json({ error: 'item not found', code: 'not_found' });
        return;
      }
      if (typeof body.status === 'string' && VALID_STATUSES.has(body.status)) {
        target.status = body.status;
      }
      if (typeof body.title === 'string' && body.title.trim()) target.title = body.title.trim();
      if (typeof body.tag === 'string' && body.tag.trim()) target.tag = body.tag.trim();
      if (typeof body.summary === 'string') target.summary = body.summary.trim();
      writeItems(ctx.config.dataDir, workspace.id, items);
      res.json({ item: target });
    });
  },

  contextBlocks({ ctx, workspace }) {
    const active = readItems(ctx.config.dataDir, workspace.id).filter((item) => item.status !== 'done');
    if (active.length === 0) return [];
    const lines = active.map(
      (item) => `- [${item.id}] ${item.title}（${item.status} · ${item.tag}）${item.summary ? ` — ${item.summary}` : ''}`,
    );
    return [
      {
        source: 'space:custom-demo-board',
        kind: 'requirements',
        scope: 'workspace',
        priority: 12,
        stability: 'dynamic',
        trust: 'workspace',
        content: [
          '## 当前空间活跃条目（完整读写请调用 `custom_board` MCP 工具）',
          ...lines,
        ].join('\n'),
      },
    ];
  },
};
