# 空间协同与看板读写规范

1. 在分析或推进工作项前，优先调用 `custom_board` MCP 工具（`list_items` / `get_item`）确认当前看板里的最新条目与状态。
2. 推进条目时，按需调用 `update_item_status` 更新状态；可长期复用的沉淀内容写入工作区知识库 `knowledge/`。
3. 未经用户确认，不要批量修改或清理已完成（`done`）的历史条目。
