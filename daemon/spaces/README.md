# Bundled spaces

Definitions in this directory are product assets. They are shipped with the
daemon package and copied into the desktop app's bundled daemon.

Each immediate subdirectory is one built-in space:

```text
<key>/
  space.json
  content/
    WORKSPACE.md
    conventions/*.md
    knowledge/*.md
```

`life/` is the first built-in space (`order: 0`) and is always loaded before
other packaged spaces.

`cwd` in `space.json` is a relative path below the writable runtime home
`<dataDir>/spaces/<key>/`; it is not created inside the installed package.
`content/WORKSPACE.md` is seeded once into the workspace knowledge root and
remains user-editable. The runtime cwd receives `CLAUDE.md` and `AGENTS.md`
containing a relative `@.../WORKSPACE.md` reference. Conventions and knowledge
are also seeded into the workspace knowledge root. Existing files are never
overwritten.
