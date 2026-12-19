#!/usr/bin/env node
/**
 * 零依赖 stdio MCP Server 示例（空间专属工具：custom_board）。
 *
 * 与同空间的 `capability.mjs` 共用同一份 JSON 文件：
 * `<dataDir>/workspaces/<workspaceId>/custom-board.json`。
 *
 * 约定：stdout 仅输出 JSON-RPC 帧，诊断日志一律写 stderr。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const WORKSPACE_ID = process.env.PABOOT_WORKSPACE_ID || 'default';
const DATA_DIR = process.env.PABOOT_DATA_DIR || path.join(os.homedir(), '.paboot');
const STORE_PATH = path.join(DATA_DIR, 'workspaces', WORKSPACE_ID, 'custom-board.json');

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

function readItems() {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(STORE_PATH, 'utf8'));
      if (Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    process.stderr.write(`[custom_board] read failed: ${String(err)}\n`);
  }
  return [...SEED_ITEMS];
}

function writeItems(items) {
  fs.mkdirSync(path.dirname(STORE_PATH), { recursive: true });
  fs.writeFileSync(STORE_PATH, `${JSON.stringify(items, null, 2)}\n`, 'utf8');
}

const TOOLS = [
  {
    name: 'list_items',
    description: '列出当前工作区看板中的所有条目，可按状态过滤（open / in_progress / done）',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['open', 'in_progress', 'done'] },
      },
    },
  },
  {
    name: 'get_item',
    description: '按编号读取单条看板条目详情',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
    },
  },
  {
    name: 'create_item',
    description: '在当前工作区看板新增一条条目',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        summary: { type: 'string' },
        tag: { type: 'string' },
      },
      required: ['title'],
    },
  },
  {
    name: 'update_item_status',
    description: '更新指定条目的状态',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        status: { type: 'string', enum: ['open', 'in_progress', 'done'] },
      },
      required: ['id', 'status'],
    },
  },
];

function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function replyTool(id, payload, isError = false) {
  send({
    jsonrpc: '2.0',
    id,
    result: {
      ...(isError ? { isError: true } : {}),
      content: [
        {
          type: 'text',
          text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
        },
      ],
    },
  });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let req;
  try {
    req = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = req;
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'custom_board', version: '1.0.0' },
      },
    });
    return;
  }
  if (method === 'notifications/initialized') return;
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    const toolName = params?.name;
    const args = params?.arguments ?? {};
    const items = readItems();

    if (toolName === 'list_items') {
      const filtered = args.status ? items.filter((item) => item.status === args.status) : items;
      replyTool(id, { workspaceId: WORKSPACE_ID, items: filtered });
      return;
    }
    if (toolName === 'get_item') {
      const found = items.find((item) => item.id === args.id);
      if (!found) {
        replyTool(id, `未找到条目：${String(args.id)}`, true);
        return;
      }
      replyTool(id, found);
      return;
    }
    if (toolName === 'create_item') {
      const title = typeof args.title === 'string' ? args.title.trim() : '';
      if (!title) {
        replyTool(id, 'title 不能为空', true);
        return;
      }
      const next = {
        id: `ITEM-${100 + items.length + 1}`,
        title,
        status: 'open',
        tag: typeof args.tag === 'string' && args.tag.trim() ? args.tag.trim() : '通用',
        summary: typeof args.summary === 'string' ? args.summary.trim() : '',
      };
      items.push(next);
      writeItems(items);
      replyTool(id, { ok: true, item: next });
      return;
    }
    if (toolName === 'update_item_status') {
      const target = items.find((item) => item.id === args.id);
      if (!target) {
        replyTool(id, `未找到条目：${String(args.id)}`, true);
        return;
      }
      target.status = args.status;
      writeItems(items);
      replyTool(id, { ok: true, item: target });
      return;
    }
    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `unknown tool: ${String(toolName)}` } });
  }
});
