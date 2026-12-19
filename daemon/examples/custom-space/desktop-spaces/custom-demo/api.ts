import { daemonRequest } from '../../ipc/client';

export interface CustomBoardItem {
  id: string;
  title: string;
  status: 'open' | 'in_progress' | 'done';
  tag: string;
  summary: string;
}

export function listBoardItems(workspaceId: string, connectionId: string | null) {
  return daemonRequest<{ items: CustomBoardItem[] }>(
    {
      method: 'GET',
      path: `/api/spaces/custom-demo/workspaces/${encodeURIComponent(workspaceId)}/items`,
    },
    connectionId ?? undefined,
  );
}

export function createBoardItem(
  workspaceId: string,
  body: { title: string; summary?: string; tag?: string },
  connectionId: string | null,
) {
  return daemonRequest<{ item: CustomBoardItem }>(
    {
      method: 'POST',
      path: `/api/spaces/custom-demo/workspaces/${encodeURIComponent(workspaceId)}/items`,
      body,
    },
    connectionId ?? undefined,
  );
}

export function updateBoardItem(
  workspaceId: string,
  itemId: string,
  body: Partial<Pick<CustomBoardItem, 'title' | 'status' | 'tag' | 'summary'>>,
  connectionId: string | null,
) {
  return daemonRequest<{ item: CustomBoardItem }>(
    {
      method: 'PATCH',
      path: `/api/spaces/custom-demo/workspaces/${encodeURIComponent(workspaceId)}/items/${encodeURIComponent(itemId)}`,
      body,
    },
    connectionId ?? undefined,
  );
}
