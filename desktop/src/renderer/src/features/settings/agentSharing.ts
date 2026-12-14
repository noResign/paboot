import type { PeerExposedAgentDto } from '../../../../shared/contract';

export function sharingStatusLabel(exposure: PeerExposedAgentDto): string {
  if (!exposure.enabled) return '共享暂停';
  return `已共享 · ${exposure.contract.access === 'read' ? '只读' : '可读写'}`;
}

export function sharingButtonLabel(
  open: boolean,
  exposure: PeerExposedAgentDto | null | undefined,
): string {
  if (open) return '收起共享';
  return exposure ? '管理共享' : '共享';
}
