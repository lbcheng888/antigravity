# `language_server` `2.43.1` — Recovered Protos, Web Assets & Architecture

Offline, read-only extraction and comparison of `/Applications/Antigravity.app/Contents/Resources/bin/language_server` (`232,557,200` B, SHA-256 `fe6d2adcf92165d09ac06f29d162daf8e2155f562f061e4b79e10e82d5aa0669`) against `agy CLI 1.6.4` (`/Users/mac/.local/bin/agy`, SHA-256 `13582618a5470511c1fdecfb77f725757076785defb807e6803a06413e43f926`).

## Directory Layout

- `protos-desktop-only/` — All **225** Desktop-only `.proto` files recovered via `cli/tools/agy-analyzer/agy-analyzer recover-protos` (relative paths preserved).
- `web-assets/` — 6 small first-party web assets extracted from the embedded `agy_hub_web_bundle` ZIP (`366,241` B total, `< 500 KB`):
  - `index.html`, `jetbox.css`, `audio_processor.js`, `diff_worker.js`, `page_agent_bundle.js`, `page_facade_bundle.js`
- `metadata/`
  - [`proto-summary.json`](metadata/proto-summary.json) — Full 646-proto summary (`41` services, `1,202` RPCs, totals, families, boundary kinds, Desktop-only 225 list, CLI-only 2 list, common body diff).
  - [`ls-vs-agy-diff.json`](metadata/ls-vs-agy-diff.json) — Package, function, service, and proto diff comparing `language_server 2.43.1` (`scripts/native-go-inspect`) against `cli/metadata/jetski-packages.json`.
  - [`web-assets-manifest.json`](metadata/web-assets-manifest.json) — SHA-256 and byte-size manifest for `web-assets/`.
  - [`web-bundle-diff.json`](metadata/web-bundle-diff.json) — File-by-file diff of `web-bundle-2.43.1/` (extracted gitignored directory) vs `cli/extracted/web-bundle/` (`agy 1.6.4`).
- `docs/`
  - [`web-ui-architecture-2.43.1.md`](docs/web-ui-architecture-2.43.1.md) — Entry flow, Electron preload IPC, ConnectRPC transport, major UI surfaces (Conversation Navigator/Chapters, Swarm UI/Board, Plan/Execute, Artifacts, Browser Viewer, Computer Viewer, Settings, MCP/Plugins), `page_agent_bundle.js` & `page_facade_bundle.js` internals, and embedded Python 3.13.18 & `tzdata` ZIP inventories.

## Key Metrics

| Artifact / Metric | `language_server 2.43.1` | `agy CLI 1.6.4` | Delta |
| --- | ---: | ---: | ---: |
| Total `.proto` files | `646` | `423` | `+225` Desktop-only / `-2` CLI-only |
| Common `.proto` files | `421` (`350` identical body, `71` changed) | `421` | — |
| gRPC / Connect services | `41` | `20` | `+24` LS-only / `-3` CLI-only |
| Total RPC methods | `1,202` | `741` | `LanguageServerService`: `435` vs `437` (`-GetActivityStats`, `-UpdateCustomMarketplace`) |
| `gopclntab` functions / files | `229,525` / `7,080` | `265,637` / `8,215` | `-36,112` / `-1,135` |
| Normalized `third_party/jetski/` packages | `439` (`71,687` funcs) | `525` (of `555` raw) | `14` LS-only / `100` CLI-only / `99` changed / `326` unchanged |
| Embedded `agy_hub_web_bundle` files | `570` (`579` ZIP entries) | `570` | `0` added / `0` removed / `35` changed (`-1,142,787` B) / `535` identical |

> **CLI Baseline Provenance Note**: On disk right now, [`cli/metadata/jetski-packages.json`](../../cli/metadata/jetski-packages.json) comes from **`agy CLI 1.6.4`** (`header.nfunc=265637`, `header.nfiles=8215`, `package_count=555`, `jetski_func_count=122442`, matching `cli/metadata/diff-1.5.10-to-1.6.4.json` `to_sha256=13582618...`). An earlier report (`docs/desktop-native-binaries-2.43.1.md`) cited older `1.5.10` metrics (`495` packages / `73,099` jetski funcs) prior to the `1.6.4` refresh. Also, `jetski-packages.json` includes non-`third_party/jetski/` packages in its `555` raw count; `ls-vs-agy-diff.json` normalizes both sides to `third_party/jetski/` only for apples-to-apples comparison.

## Re-running Extraction

```bash
# Pure Node.js extractor (zero external deps; CRC-32 + byte size + path traversal checks)
node /Users/mac/antigravity/scripts/extract-web-bundle.js \
  --binary /Applications/Antigravity.app/Contents/Resources/bin/language_server \
  --out /Users/mac/antigravity/web-bundle-2.43.1
```
