# Bundled spaces & space templates

Definitions in this directory are product assets. They are shipped with the
daemon package and copied into the desktop app's bundled daemon.

Each immediate subdirectory is one space definition or reusable space template:

```text
<key>/
  space.json           # schemaVersion: 1, mode: "singleton" | "reusable", ui manifest
  content/
    WORKSPACE.md
    conventions/*.md
    knowledge/*.md
  bots/*.json          # optional: preset Bot definitions seeded automatically on apply
  skills/<id>/SKILL.md # optional: read-only template skills mounted dynamically
  bin/                 # optional: commands appended to per-run PATH
```

## Instantiation modes

- **`mode: "singleton"`** (e.g. `life/`): auto-ensured once on daemon startup,
  undeletable (may be disabled), with a fixed writable runtime home below
  `<dataDir>/spaces/<key>/`.
- **`mode: "reusable"`** (e.g. `fullstack/`): never auto-created on startup.
  Users instantiate it across 0..N project workspaces (binding either an
  existing code directory or a daemon-managed multi-repo container directory at
  `<dataDir>/managed/<workspaceId>`), or apply / switch / unbind / reset it on
  existing workspaces. Deleting a managed workspace removes its knowledge root
  (`<dataDir>/workspaces/<workspaceId>`) while leaving `<dataDir>/managed/<workspaceId>`
  intact on disk.

## Asset mounting & upgrade rules

- **Read-only live assets** (`skills/`, `bin/`, `ui`): mounted dynamically by
  the bound `template_key` without copying into user repositories. Skill
  precedence is `workspace (.paboot/skills) > template (spaces/<key>/skills) > user (<dataDir>/skills)`.
  For daemon-owned workspaces (`managedCwd: true` or `builtin_key` singleton
  spaces), read-only template skills are also materialized into
  `<workspace>/.{claude,codex,dsh,agents}/skills/` (symlinks for Claude/Codex/DSH,
  and `.paboot-managed.json`-stamped managed directory copies for Antigravity
  because `agy acp` ignores workspace symlinks resolving outside the workspace) so
  external runtimes discover them natively; for user git repositories, template skills
  stay read-only in Builtin until the user saves a workspace override.
- **Seeded editable assets** (`content/`, `bots/`): materialized once per
  workspace. `.paboot-space.json` tracks seeded file SHA-256 hashes and
  `seededBotKeys`:
  - Untouched documents upgrade smoothly when a template ships newer content;
    user-edited files are never overwritten unless reset explicitly.
  - Preset Bots are created automatically on apply and may be edited or deleted
    freely; deleted preset Bots are never resurrected unless reset explicitly.
  - Reusable templates bound to user code directories never write `CLAUDE.md`
    or `AGENTS.md` into the user's git repository.

## Custom space extensions

Custom vertical spaces (creator / media studio, enterprise engineering,
research, ops, etc.) do not need to live in the open-source repository:

1. **External space directories**: place space definitions under
   `<dataDir>/custom-spaces/<key>/` or point `PABOOT_EXTRA_SPACES_DIRS`
   (separated by `:` on macOS/Linux or `;` on Windows) at one or more folders.
2. **Left-rail native UI (`ui.navItems`)**: declare native navigation entries
   in `space.json` (`{ id, label, icon, order, viewKey }`) and drop the matching
   React view into `desktop/src/renderer/src/custom-spaces/` (gitignored and
   auto-scanned by Vite into `ShellModuleRegistry`, using the exact same
   pluggable interface as the built-in `tasks` / `todos` / `cabinet` modules).
3. **Exposing space capabilities to AI (`mcpServers` & `capability.mjs`)**:
   - Declarative MCP: declare `mcpServers` (`stdio` with `./` scripts inside the
     space dir, or `http` / `sse`) in `space.json`; `perRunToolServers` mounts
     them only for runs in workspaces bound to that space. Space MCP servers
     receive workspace metadata (`PABOOT_DATA_DIR`, `PABOOT_RUN_ID`,
     `PABOOT_WORKSPACE_ID`, `PABOOT_WORKSPACE_PATH`, `PABOOT_SPACE_KEY`) and
     operate on local workspace files or external services with their own
     credentials — they intentionally do **not** receive daemon API tokens or
     call back into daemon HTTP routes.
   - Auto-loaded capability module: place an optional `capability.mjs` inside
     `<spaceDir>/` exporting a `SpaceCapabilityModule` (default export) to
     contribute authenticated Express routes (strictly restricted to `/api/`
     paths so `requireAuth` / `requireRolePolicy` can never be bypassed),
     dynamic MCP servers, and semantic context blocks scoped to that space — no
     daemon source edits or rebuilds needed.

> **Security & trust boundary**: Any user or process with write access to
> `<dataDir>/custom-spaces/` or directories listed in `PABOOT_EXTRA_SPACES_DIRS`
> can execute arbitrary JavaScript inside the daemon process (`capability.mjs`)
> and spawn external MCP servers (`space.json#mcpServers`). Treat these
> directories with the same OS permission hygiene as daemon binaries and
> `~/.paboot/token`.

For a complete runnable drop-in example (`space.json` + stdio MCP server +
`SpaceCapabilityModule` + Desktop `ShellModuleRegistry` native page), see
`daemon/examples/custom-space/` in the source repository
(https://github.com/noResign/paboot/tree/main/daemon/examples/custom-space).
