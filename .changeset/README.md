# Changesets

This folder is managed by [changesets](https://github.com/changesets/changesets).

- Run `bun run changeset` to record a change (pick the bump type and describe it).
- Run `bun run version` to apply pending changesets (bumps versions, writes changelogs).
- Run `bun run release` to build and publish (`changeset publish`). It builds the packages and the WASM
  engine, so it needs Rust and `wasm-pack`. `liquid-glass` checks itself before it is packed (`prepack`)
  and refuses to publish without its WASM, with a broken one, or with one that draws different maps from
  the TypeScript engine. `bun run check:package` runs the same check by itself.

Only publishable packages are versioned; private packages (`@liquid-glass/design-system`,
`liquid-glass-docs`, `liquid-glass-playground`) are excluded via `privatePackages` in
`config.json`. Currently the only publishable package is `liquid-glass`.
