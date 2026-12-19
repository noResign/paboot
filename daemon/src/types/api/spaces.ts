// Transport contract types: space templates.
// Re-exported through `types/api.ts`; keep existing imports on that path.

import type { SpaceInstantiationMode, SpaceUiNavItem, SpaceUiQuickAction } from '../spaces.js';
import type { WorkspaceDto } from './sessions.js';

export type SpaceUiNavItemDto = SpaceUiNavItem;

export interface SpaceUiManifestDto {
  icon?: string;
  accent?: string;
  tagline?: string;
  modules?: string[];
  uiProfile?: string;
  quickActions?: SpaceUiQuickAction[];
  navItems?: SpaceUiNavItemDto[];
}

export interface SpaceTemplateBotPreviewDto {
  key: string;
  name: string;
  summary: string;
  avatar?: string | null;
  readOnly: boolean;
}

export interface SpaceTemplateDto {
  key: string;
  name: string;
  description: string;
  mode: SpaceInstantiationMode;
  family: 'dev' | 'life';
  order: number;
  version: string;
  hasBin: boolean;
  hasSkills: boolean;
  hasMcp?: boolean;
  skillIds: string[];
  bots: SpaceTemplateBotPreviewDto[];
  ui?: SpaceUiManifestDto;
}

/** Compact live metadata attached to a `WorkspaceDto` when `templateKey` is bound. */
export interface WorkspaceTemplateMetaDto {
  key: string;
  name: string;
  description: string;
  mode: SpaceInstantiationMode;
  version: string;
  hasBin: boolean;
  hasSkills: boolean;
  hasMcp?: boolean;
  botCount: number;
  ui?: SpaceUiManifestDto;
}

export interface SpaceTemplatesResponse {
  templates: SpaceTemplateDto[];
}

export interface ApplyWorkspaceTemplateRequest {
  /** Template key to apply/switch to, or `null` to unbind the current template. */
  templateKey: string | null;
}

export interface ApplyWorkspaceTemplateResponse {
  ok: true;
  workspace: WorkspaceDto;
  seededDocs: string[];
  seededBots: string[];
}

export interface ResetWorkspaceTemplateRequest {
  docs?: boolean;
  bots?: boolean;
}

export interface ResetWorkspaceTemplateResponse {
  ok: true;
  workspace: WorkspaceDto;
  restoredDocs: string[];
  restoredBots: string[];
}
