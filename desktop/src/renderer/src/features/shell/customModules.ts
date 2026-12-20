/// <reference types="vite/client" />
import { shellModules, type ShellModuleDescriptor } from './moduleRegistry';

type CustomModuleExport = ShellModuleDescriptor | readonly ShellModuleDescriptor[];

export interface CustomSpaceModuleFile {
  default?: CustomModuleExport;
  register?: () => void;
  module?: ShellModuleDescriptor;
  modules?: readonly ShellModuleDescriptor[];
}

function isModuleDescriptor(value: unknown): value is ShellModuleDescriptor {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec['id'] === 'string' &&
    rec['id'].trim().length > 0 &&
    rec['scope'] === 'space' &&
    typeof rec['render'] === 'function'
  );
}

/** Register modules exported by scanned space entry files into `registry`. */
export function registerCustomModuleExports(
  files: Readonly<Record<string, CustomSpaceModuleFile>>,
  registry = shellModules,
): string[] {
  const registered: string[] = [];
  const registerOne = (mod: ShellModuleDescriptor): void => {
    if (registry.register(mod)) {
      registered.push(mod.id);
    }
  };

  for (const [filePath, exportsObj] of Object.entries(files)) {
    try {
      const def = exportsObj.default;
      if (Array.isArray(def)) {
        for (const item of def) {
          if (isModuleDescriptor(item)) registerOne(item);
        }
      } else if (isModuleDescriptor(def)) {
        registerOne(def);
      }

      if (typeof exportsObj.register === 'function') {
        exportsObj.register();
      }
      if (isModuleDescriptor(exportsObj.module)) {
        registerOne(exportsObj.module);
      }
      if (Array.isArray(exportsObj.modules)) {
        for (const item of exportsObj.modules) {
          if (isModuleDescriptor(item)) registerOne(item);
        }
      }
    } catch (err) {
      console.error(`[custom-spaces] failed to register module from ${filePath}:`, err);
    }
  }
  return registered;
}

/**
 * Scan only space entry files so each custom space owns a full directory
 * (`custom-spaces/<space-key>/index.{ts,tsx}`) and can split components,
 * hooks, API clients, stores and CSS freely inside its folder without helper
 * files being executed as module entries. Single top-level entry files are
 * also accepted for quick prototypes.
 */
const scannedCustomModules = import.meta.glob<CustomSpaceModuleFile>(
  [
    '../../custom-spaces/*/index.{ts,tsx}',
    '../../custom-spaces/*.{ts,tsx}',
    '!../../custom-spaces/*.test.{ts,tsx}',
    '!../../custom-spaces/*.spec.{ts,tsx}',
    '!../../custom-spaces/*.d.ts',
  ],
  { eager: true },
);

let loaded = false;

/**
 * Auto-discover and register every native space UI entry under
 * `desktop/src/renderer/src/custom-spaces/` (gitignored so private spaces
 * never conflict with upstream).
 */
export function ensureCustomShellModules(): void {
  if (loaded) return;
  loaded = true;
  registerCustomModuleExports(scannedCustomModules);
}
