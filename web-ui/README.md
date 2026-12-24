# Antigravity `2.43.1` Editable Web UI Source Mirror (`web-ui/`)

Clean, strict TypeScript mirror of the Antigravity Desktop `2.43.1` embedded web UI (`web-bundle-2.43.1/`). Zero external runtime dependencies — compiles directly to native ES2022 browser modules via `tsc` and copies `jetbox.css` + `compiled_tailwind.css` from `web-bundle-2.43.1/` at build time.

## Structure

- `index.html` — Mirrors `web-bundle-2.43.1/index.html` boot polyfills and anti-flash `hostTheme` script.
- `build.mjs` — Pure Node build driver (`tsc --noEmit`, emits `dist/`, copies stylesheets).
- `src/config.ts` — `window.__APP_CONFIG__` and Electron preload bridge typings (`electronNative`, `nativeStorage`, `nativeNotifications`, `electronUpdater`, `desktopMic`, `sshRemote`, `agyComputerPreview`, `agyBrowser*`, `agentBrowserNav`, `__ANTIGRAVITY_SIDECAR_CONFIG__`).
- `src/connectClient.ts` — ConnectRPC JSON unary + 5-byte envelope streaming client (`[flags:1][len:4 BE]`) sending `x-codeium-csrf-token`.
- `src/i18n.ts` — Exact `en` / `zh-CN` labels & message IDs from `web-bundle-2.43.1/i18n/`.
- `src/styles/app.css` — Structural styles built on `jetbox.css` / `compiled_tailwind.css` variables.
- `src/components/AppShell.ts` — 12-route router, anti-flash dark/light toggle, sidebar, top bar.
- `src/components/ConversationNavigator.ts` — Left-gutter turn/chapter timeline dots & hover popover (`GetTrajectoryTurns` + `GetChapterTitles`).
- `src/components/ConversationView.ts` — Plan/Execute banner, turn list, `SwarmBoardPill` (`sidecar://swarm/swarm_board`), prompt composer (`SendUserCascadeMessage`).
- `src/components/Views.ts` — `ArtifactPane`, `BrowserViewerPane`, `ComputerViewerPane`, `SettingsView`, `CustomizationsView`.
- `src/main.ts` — Boot entry.

## Commands

```bash
# Typecheck only
node web-ui/build.mjs --typecheck-only

# Production build -> web-ui/dist/
node web-ui/build.mjs

# Run standalone against editable source build
node scripts/run-standalone.js --mode=src

# Run standalone against exact 1:1 extracted bundle
node scripts/run-standalone.js --mode=bundle
```
