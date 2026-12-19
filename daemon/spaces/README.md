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
  For managed container workspaces (`managedCwd: true`), read-only template skills
  are also symlinked into `<managedCwd>/.{claude,codex,dsh}/skills/` so external
  runtimes discover them natively; for user git repositories, template skills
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
