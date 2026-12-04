# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.2.0] - 2026-12-03

### Added

- The inbox window is editable at runtime: `/settings` now has a dedicated
  **Workspace sidebar** tab whose **Recent days** field sets how long a
  finished conversation stays visible (0–90 days, default 7, fractions
  allowed). The tab is deliberate: the host's own side-panel section owns
  the "侧栏" group, and the default page is long enough that a card at its
  bottom is easy to miss. Saving applies on the next paint without restarting the TUI,
  because the field writes the existing `retentionHours` key through the host's
  volatile-config seam; a hand-written value and the form describe the same
  setting. Invalid drafts (negative, above 90, not a number) block the save.
- Enlarging the window brings conversations back. The state file now remembers
  finished rows for up to 90 days (the largest selectable window, still capped
  at 300 rows) while the panel displays only the configured window, so a
  narrower window hides rows instead of deleting them. The unread badge follows
  the visible window, not the stored horizon. Raising the window now recovers
  what it hid; only rows past 90 days stay gone.

### Documentation

- Both READMEs describe the `/settings` tab, the display-window/storage-horizon
  split, and the updated meaning of raising `retentionHours`.
- Both READMEs now call out the `dsh-tui.sidePanel.splitEnabled` prerequisite:
  the inbox is a split-column-only surface with no full-screen form, so it is
  invisible when the host's split layout is off. The dsh-TUI baseline now says
  "0.17.0 or newer" and records that the public panel/scene/shortcut/plugin-host
  declarations are unchanged through 0.20.2. Fixed the Chinese README's stale
  published-version line (0.1.3 → 0.1.8). `npm run check:manifest` guards both.

## [0.1.8] - 2026-11-21

### Fixed

- Conversations in a workspace removed from dsh-TUI's durable workspace ledger
  no longer linger in the inbox. The tracker now scopes rows — and the unread
  badge — to the paths the ledger still registers; the panel reads the ledger at
  startup, on mount and on `r`, so a removed workspace's group disappears on
  the next read. Persisted rows and session logs are retained, and registering
  the directory again brings the rows back while they are inside the retention
  window. The filter is fail-open for hosts without the ledger service
  (lite/non-DSH kernels), leaves empty-cwd rows in the unknown-project bucket,
  keeps a row first observed after the latest ledger read (the host attaches a
  session asynchronously), and keeps a parked question visible so its blocked
  turn can still be answered.
- Regression tests cover the removed-workspace snapshot and badge, the empty
  mounted ledger, the lite host, failed and malformed reads, the new-row grace
  and the parked-question exception.



### Fixed

- A long conversation title on a narrow sidebar no longer squeezes the row's
  status glyph out of existence. The row title used to contribute its full
  intrinsic width as a flex basis, so an overflowing row handed the negative
  free space to every `flexShrink: 1` leaf — including the one-cell spinner,
  unread dot or seen check. Those shrank below a column and the painter drew
  nothing, which made the animation (and every other status glyph) vanish from
  long-title rows. The title now starts at `flexBasis: 0` and grows into the
  columns the fixed chrome leaves, so only the title truncates with `…`.
- A regression test pins the zero-basis title cell at a narrow width; the
  README documents the fixed status-glyph column.

## [0.1.6] - 2026-11-17

### Fixed

- The panel now settles on its **admitted** id `workspace-sidebar:inbox`
  instead of the anonymous, session-scoped `session:actN:inbox`. dsh-TUI binds
  a third-party activation's Component identity a moment after `apply`, so a
  panel registered in the same tick as activation used to be namespaced with a
  throwaway id: `/settings` refused to remember it (it showed up as a
  run-local "temporary panel #N") and no `sidePanel.panels` value could name
  it, which also made the panel impossible to pin first in the tab bar. A
  registration made a moment later gets the durable id, so the plugin now
  re-registers on an escalating ladder (1s / 2s / 4s / 8s) and swaps the
  anonymous registration for the admitted one; the ladder stops as soon as the
  durable id is in use and leaves a single anonymous panel behind on a host
  that never admits it. The badge/`/ws` handle follows the swap, and the
  timers are unref'd so a pending upgrade never keeps the process alive.
- Tests cover the swap, the already-admitted case (no churn) and the
  never-admitted case (exactly one panel survives the whole ladder).

## [0.1.5] - 2026-11-06

### Changed

- Rolled back the transient `createSceneGuard` / deferred-question-release
  change that shipped in 0.1.4: jumping from the inbox stopped working for some
  setups, so 0.1.5 restores the 0.1.3 behaviour byte for byte. The full-screen
  plan-review investigation stays documented in the repository history
  (`b52fca5`); 0.1.4 remains on the registry because a published version cannot
  be withdrawn. Pin `0.1.5` (or `0.1.3`) if you need the pre-0.1.4 behaviour.

## [0.1.3] - 2026-11-04

### Added

- Every project header now carries a `⧉` on its right edge. Clicking it puts
  that workspace's absolute path (normalised exactly like `/new` uses it) on the
  system clipboard and confirms with a three-second "Path copied" toast. The
  write reuses dsh-TUI's own clipboard helper — native tools, the tmux paste
  buffer, then OSC 52 — located at runtime through `DSH_PROFILE_DIR`, and falls
  back to a self-contained native/OSC 52 writer when that module cannot be
  loaded. `+` keeps its place after the status icons; a flexible gap pins the
  copy target to the panel's right edge, and a header without a cwd renders
  neither icon. The confirmation asks the public
  `tuiToast.show(text, { timeoutMs: 3000 })` service for the exact length and
  falls back to the panel toast when it is unavailable.
- Tests for the clipboard writer (lookup order, host reuse and fallback,
  per-platform commands, SSH and failure paths), the header layout and hover
  behaviour, the copy click paths, and the `tuiToast` feature detection.

## [0.1.2] - 2026-11-02

### Fixed

- Workspaces were pinned to the slot where they first appeared inside their
  triage class, so a conversation just run in a new workspace stayed at the
  bottom of its class while its row already said "now". Inside a class the
  workspace whose newest state change is most recent now leads — the key is the
  same anchor rows use (the current turn's start, the finish marker, the parked
  moment), so in-turn activity still never reshuffles anything and a workspace
  moves once per state change. Class priority is unchanged (unread and parked
  questions before running, running before done), and an exact anchor tie falls
  back to the first-seen slot, then to the path.

[Unreleased]: https://github.com/Ding-Kyoma/dsh-tui-workspace-sidebar/compare/v0.1.8...HEAD
[0.1.8]: https://github.com/Ding-Kyoma/dsh-tui-workspace-sidebar/compare/v0.1.7...v0.1.8
[0.1.7]: https://github.com/Ding-Kyoma/dsh-tui-workspace-sidebar/compare/v0.1.6...v0.1.7
[0.1.6]: https://github.com/Ding-Kyoma/dsh-tui-workspace-sidebar/compare/v0.1.5...v0.1.6
[0.1.5]: https://github.com/Ding-Kyoma/dsh-tui-workspace-sidebar/compare/v0.1.3...v0.1.5
[0.1.3]: https://github.com/Ding-Kyoma/dsh-tui-workspace-sidebar/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/Ding-Kyoma/dsh-tui-workspace-sidebar/compare/v0.1.1...v0.1.2

## [0.1.1] - 2026-10-31

### Added

- A full Simplified Chinese README (`README.zh-CN.md`) beside the English
  `README.md`, with language links in both directions and a Chinese quick
  start on the npm page.
- A `Languages` section documenting the English/Chinese UI, the resolution
  order (plugin `lang` config > live host language > `DSH_TUI_LANG` >
  `~/.dsh-tui/lang.json` > OS locale), and the labels that are registered
  when the plugin activates.
- Regression tests for dictionary key/type/`{{placeholder}}` parity, the
  language-resolution precedence, and the panel rendered in English as well
  as Chinese.

### Changed

- `README.zh-CN.md` is included in the npm tarball, and the release guard
  checks that both READMEs ship and link to each other.
- No runtime behaviour changed; the panel has been bilingual since 0.1.0.

[0.1.1]: https://github.com/Ding-Kyoma/dsh-tui-workspace-sidebar/compare/v0.1.0...v0.1.1

## [0.1.0] - 2026-10-31

### Added

- Right-side inbox panel for dsh-TUI, grouped by workspace: running sessions,
  finished-but-unread conversations, parked questions, and recently read rows.
- One-week retention (`retentionHours`, capped at 30 days), a per-project read
  cap that adapts to the panel height, stable triage ordering, and an
  atomic/quarantining JSON state file.
- Click-to-jump and new-session actions through the public scene seam, plus the
  `/ws` command and the configurable `alt+w` shortcut.
- Observation of foreground `ask_user_question` / `exit_plan_mode` requests and
  a fallback answerer for background asks; a parked question is released only
  when its row is opened from the inbox.
- dsh-plugin v0.15 manifest with the `commands.dsh/v1alpha1#Command` contract,
  the `workspace-sidebar.ws` command declaration and its `commands.invoke`
  permission.
- Cordis `Config` schema with the documented defaults, an offline release
  guard, CI on Node 22.19/24, and a tag-driven npm publish workflow.

### Release

- Published to npm as `dsh-tui-workspace-sidebar@0.1.0` on 2026-10-31. This
  first version was bootstrapped with a manual publish; later versions are
  published by the tag-driven workflow using npm trusted publishing.

### Known limitations

- The roster is per TUI process; conversations that only exist on disk are not
  listed until resumed.
- Parked background questions are in-memory only and wait for an explicit inbox
  click.
- The plugin depends on dsh-TUI 0.17.0's `user-questions/request` waterfall and
  public panel/scene/command seams.
- 0.1.0 has no npm provenance attestation because it was bootstrapped with a
  manual publish; later releases use trusted publishing and include provenance.

[0.1.0]: https://github.com/Ding-Kyoma/dsh-tui-workspace-sidebar/releases/tag/v0.1.0
