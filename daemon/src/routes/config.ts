import type { Express } from 'express';
import type { AppContext } from '../app/context.js';
import {
  getDefaultPermissionMode,
  parseInboundPermissionMode,
  SETTING_DEFAULT_PERMISSION_MODE,
  type ProductPermissionMode,
} from '../permissions/permission-mode.js';
import {
  isBypassAllowed,
  resolveEffectivePermissionMode,
} from '../permissions/security-profile.js';
import {
  configuredDefaultModel,
  configuredMemoryModel,
  SETTING_DEFAULT_MODEL,
  validateModelSelection,
  writeMemoryModelSetting,
} from '../llm/model-selection.js';
import {
  configuredReplyStyleCustom,
  configuredReplyStyleMode,
  isReplyStyleMode,
  MAX_REPLY_STYLE_CUSTOM_LENGTH,
  SETTING_REPLY_STYLE,
  SETTING_REPLY_STYLE_CUSTOM,
  type ReplyStyleMode,
} from '../context/reply-style.js';
import { log } from '../platform/log.js';

function configDto(ctx: AppContext) {
  const workspaces = ctx.db.workspaces.listVisibleWorkspaces();
  const defaultWorkspace = workspaces.find((w) => w.is_default === 1) ?? workspaces[0] ?? null;
  return {
    defaultPermissionMode: resolveEffectivePermissionMode(
      getDefaultPermissionMode(ctx.db, ctx.config),
      ctx.builtinConfig,
    ),
    securityProfile: ctx.builtinConfig?.securityProfile ?? 'local',
    bypassAllowed: isBypassAllowed(ctx.builtinConfig),
    defaultWorkspaceId: defaultWorkspace?.id ?? null,
    workspaces: workspaces.map((w) => ({
      id: w.id,
      name: w.name,
      path: w.path,
      isDefault: w.is_default === 1,
      enabled: w.enabled === 1,
    })),
    server: {
      host: ctx.config.host,
      port: ctx.config.port,
      // Read-only: the data root is fixed at `~/.paboot` and no longer settable,
      // so it is reported for diagnostics only, never as a restart-required knob.
      dataDir: ctx.config.dataDir,
      tls: ctx.config.tls !== null,
      restartRequired: ['host', 'port', 'tls'],
    },
    /** Settings-table choice for the global default builtin model. */
    defaultModel: configuredDefaultModel((key) => ctx.db.misc.getSetting(key)),
    /** Settings-table choice, falling back to PABOOT_MEMORY_MODEL. */
    memoryModel: configuredMemoryModel((key) => ctx.db.misc.getSetting(key), ctx.config.memoryModel),
    /** Platform-wide agent reply style (settings table only). */
    replyStyle: {
      mode: configuredReplyStyleMode((key) => ctx.db.misc.getSetting(key)),
      custom: configuredReplyStyleCustom((key) => ctx.db.misc.getSetting(key)),
    },
  };
}

async function validateProviderModel(ctx: AppContext, value: string): Promise<string | null> {
  return validateModelSelection(value, await ctx.providers.list());
}

export function registerConfigRoutes(app: Express, ctx: AppContext): void {
  app.get('/api/config', (_req, res) => {
    res.json(configDto(ctx));
  });

  app.patch('/api/config', async (req, res) => {
    try {
      const body = (req.body ?? {}) as {
        defaultPermissionMode?: unknown;
        defaultWorkspaceId?: unknown;
        defaultModel?: unknown;
        memoryModel?: unknown;
        replyStyle?: unknown;
      };

      // Validate every field before writing any of them. A 400 must not leave
      // a half-applied config patch behind.
      let permissionModeToSet: ProductPermissionMode | undefined;
      let workspaceIdToSet: string | undefined;
      let defaultModelToSet: string | null | undefined;
      let memoryModelToSet: string | null | undefined;
      let replyStyleModeToSet: ReplyStyleMode | undefined;
      let replyStyleCustomToSet: string | null | undefined;

      if (body.defaultPermissionMode !== undefined) {
        const parsedMode = parseInboundPermissionMode(body.defaultPermissionMode);
        if (!parsedMode) {
          res.status(400).json({ error: 'defaultPermissionMode must be readOnly, auto or bypass', code: 'bad_request' });
          return;
        }
        permissionModeToSet = resolveEffectivePermissionMode(
          parsedMode,
          ctx.builtinConfig,
        );
      }

      if (body.defaultWorkspaceId !== undefined) {
        if (typeof body.defaultWorkspaceId !== 'string') {
          res.status(400).json({ error: 'defaultWorkspaceId must be a string or null', code: 'bad_request' });
          return;
        }
        if (body.defaultWorkspaceId === '') {
          res.status(400).json({ error: 'defaultWorkspaceId cannot be empty', code: 'bad_request' });
          return;
        }
        const ws = ctx.db.workspaces.getWorkspace(body.defaultWorkspaceId);
        if (!ws || ws.enabled !== 1) {
          res.status(404).json({ error: 'workspace not found or disabled', code: 'workspace_not_found' });
          return;
        }
        workspaceIdToSet = ws.id;
      }

      if (body.defaultModel !== undefined) {
        if (body.defaultModel === null || body.defaultModel === '') {
          defaultModelToSet = null;
        } else if (typeof body.defaultModel !== 'string') {
          res.status(400).json({ error: 'defaultModel must be a provider:model string or null', code: 'bad_request' });
          return;
        } else {
          const requested = body.defaultModel.trim();
          if (requested === '') {
            defaultModelToSet = null;
          } else {
            const model = await validateProviderModel(ctx, requested);
            if (!model) {
              res.status(400).json({
                error: 'defaultModel must be an enabled model with a configured API key',
                code: 'invalid_default_model',
              });
              return;
            }
            defaultModelToSet = model;
          }
        }
      }

      if (body.memoryModel !== undefined) {
        if (body.memoryModel === null || body.memoryModel === '') {
          memoryModelToSet = null;
        } else if (typeof body.memoryModel !== 'string') {
          res.status(400).json({ error: 'memoryModel must be a provider:model string or null', code: 'bad_request' });
          return;
        } else {
          const requested = body.memoryModel.trim();
          if (requested === '') {
            memoryModelToSet = null;
          } else {
            const model = await validateProviderModel(ctx, requested);
            if (!model) {
              res.status(400).json({
                error: 'memoryModel must be an enabled model with a configured API key',
                code: 'invalid_memory_model',
              });
              return;
            }
            memoryModelToSet = model;
          }
        }
      }

      if (body.replyStyle !== undefined) {
        if (typeof body.replyStyle !== 'object' || body.replyStyle === null) {
          res.status(400).json({ error: 'replyStyle must be an object', code: 'bad_request' });
          return;
        }
        const patch = body.replyStyle as { mode?: unknown; custom?: unknown };
        if (patch.mode !== undefined) {
          if (!isReplyStyleMode(patch.mode)) {
            res.status(400).json({
              error: 'replyStyle.mode must be off, brief, detailed or custom',
              code: 'bad_request',
            });
            return;
          }
          replyStyleModeToSet = patch.mode;
        }
        if (patch.custom !== undefined) {
          if (patch.custom !== null && typeof patch.custom !== 'string') {
            res.status(400).json({ error: 'replyStyle.custom must be a string or null', code: 'bad_request' });
            return;
          }
          const custom = typeof patch.custom === 'string' ? patch.custom.trim() : '';
          if (custom.length > MAX_REPLY_STYLE_CUSTOM_LENGTH) {
            res.status(400).json({
              error: `replyStyle.custom must be at most ${MAX_REPLY_STYLE_CUSTOM_LENGTH} characters`,
              code: 'bad_request',
            });
            return;
          }
          replyStyleCustomToSet = custom === '' ? null : custom;
        }
      }

      // All validation passed; commit the patch.
      if (permissionModeToSet !== undefined) {
        ctx.db.misc.setSetting(SETTING_DEFAULT_PERMISSION_MODE, permissionModeToSet);
      }
      if (workspaceIdToSet !== undefined) {
        ctx.db.workspaces.setDefaultWorkspace(workspaceIdToSet);
      }
      if (defaultModelToSet !== undefined) {
        if (defaultModelToSet === null) ctx.db.misc.deleteSetting(SETTING_DEFAULT_MODEL);
        else ctx.db.misc.setSetting(SETTING_DEFAULT_MODEL, defaultModelToSet);
        ctx.registry?.invalidate('builtin');
      }
      if (memoryModelToSet !== undefined) {
        writeMemoryModelSetting(ctx.db.misc, memoryModelToSet, ctx.config.memoryModel);
      }
      if (replyStyleModeToSet !== undefined) {
        ctx.db.misc.setSetting(SETTING_REPLY_STYLE, replyStyleModeToSet);
      }
      if (replyStyleCustomToSet !== undefined) {
        if (replyStyleCustomToSet === null) ctx.db.misc.deleteSetting(SETTING_REPLY_STYLE_CUSTOM);
        else ctx.db.misc.setSetting(SETTING_REPLY_STYLE_CUSTOM, replyStyleCustomToSet);
      }

      ctx.db.misc.audit('update_config', JSON.stringify({
        defaultPermissionMode: body.defaultPermissionMode ?? null,
        defaultWorkspaceId: body.defaultWorkspaceId ?? null,
        defaultModel: body.defaultModel ?? null,
        memoryModel: body.memoryModel ?? null,
        replyStyle: body.replyStyle ?? null,
      }));
      res.json({ ok: true, config: configDto(ctx) });
    } catch (err) {
      log.warn('update config failed', err);
      if (!res.headersSent) {
        res.status(500).json({ error: 'failed to update config', code: 'internal_error' });
      }
    }
  });
}
