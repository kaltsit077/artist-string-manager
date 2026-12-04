# Architecture

> 仓库现在只有 `app_react/`（Electron 主进程 `electron/` + React 渲染层 `src/`）。旧的原生 JS 版 `app_electron/` 已于 2026-12-05 移除，下文凡是 `app_electron/*.cjs` 的路径都是历史描述与等价实现定位；对应的现行文件见 [`app_react/README.md`](../app_react/README.md) 的对照表。

## Runtime

The application has a main library window and an optional compact prompt palette window. Both renderers are React (TypeScript); Electron owns native dialogs, clipboard access, filesystem operations, and window-level settings. The palette uses a narrow preload bridge for snapshots, clipboard writes, and its own always-on-top setting.

```text
UI event
  -> app_react/src/components/**
  -> window.artistApp API from app_react/electron/preload.ts
  -> validated IPC handler in app_react/electron/main.ts
  -> JSON files / images / operating-system capability
```

The prompt palette reads the same in-memory group snapshot as the main window. Selecting a category browses its tags grouped by topic; text search also matches category titles, topic labels, tag names, and notes. The palette copies the stored tag using the category's weight format and does not write to the library.

The renderer must not access Node APIs directly. Extend the preload API narrowly and validate paths in the main process before file operations. The long tag list is virtualized in the renderer; keep work proportional to visible cards.

## Persistence contract

- The data root is the repository root's `data/` folder for both source runs and packaged builds kept in the repository's release layout. Packaging excludes this folder so upgrades use one external database. Starting a packaged executable outside that project layout is unsupported for shared-data lookup.
- If no legacy user data exists, `migrateLegacyData()` copies the older store and `images/` from the packaged exe folder, `artist_manager/`, or `app_electron/data`.
- `artist_group_tags.json` is the canonical group and tag store.
- `sections.json` is the user-editable sidebar directory list (`[{key,label}]`). `key` is stable; renaming a directory only changes `label`. A group's `section` field points at a directory key; deleting a directory clears that field on its groups (they become independent top-level groups, no data loss). Seeded once from `parser.DEFAULT_SECTIONS`; persisted via `sections:save`.
- `artist_combo_history.json` stores saved output snapshots.
- `prompt_imports.json` stores one record per prompt import: raw text, counts, mode, and category breakdown.
- `dictionary.json` is the optional user-imported Danbooru dictionary (normalized `{schema, source, entries:{key:[中文, 分类]}}`). It is never shipped in the repo or the release package; `dict:import` writes it here after parsing a user-chosen `dso-dictionary.json`, a DanbooruSearchOnline CSV, or a plain JSON map.
- `generate/settings.json`, `generate/history.json` and `generate/images/` belong to the generation module. The API key is stored as plain text in the local profile (no OS keychain integration yet), and `gen:settings` never returns it to the renderer.
- Image paths in tags remain relative to the app data root and point inside `images/`.
- Existing Python data is read in place when present; imported JSON may include an adjacent image path, which is copied into the managed image tree.
- Never replace a corrupt data file with an empty store without first preserving a backup. Category renames run once at load and leave an `artist_group_tags.json.before-<timestamp>.bak` snapshot.

## Groups and categories

- A group is `{ prefix, suffix, sort_mode, dir, tags, category?, layout?, parent?, label?, section? }`.
- Child categories are keyed as `父分类/子分类` and carry `parent`; the child's own `dir` is kept, so moving `2D` under `画师` does not move its images.
- `category: true` marks a prompt-library category. `layout: 'cards'` keeps the image-card view (画师 children, 整合串); `layout: 'compact'` renders dense chips for text-only categories.
- Sidebar directories are **data-driven and user-editable**: `sections.json` holds the directory list, and each top-level group's `section` field names its directory key. `folderRows()` groups roots by `section`, then walks the real `parent` hierarchy. There is no hardcoded name→folder whitelist and no `自定义分组` bucket. `DEFAULT_SECTIONS` in `prompt-parser.cjs` (derived from `CATEGORY_TREE.sectionGroup`) seeds the directory list only on first run. A top-level group with no valid `section` renders as an independent root at the bottom of the sidebar instead of being dumped into 「其他」. On load, `migrateGroupSections()` backfills `section` for legacy groups using the old name mapping, so existing data keeps its appearance. All folders start collapsed, and selecting a parent category shows the aggregated tags of all its descendants.
- Categories are **seeded once**: load() writes data/.initialized, and migrateSchema(true) only creates the default tree when the store is empty and that marker is absent. After that, deleting or renaming any category (including the built-in ones) sticks.\n- Deleting a parent category cascades to its parent/... children; both are trashed and restored together by the undo entry.\n- migrateSchema() in main.cjs is idempotent: it renames old groups (`质量标签`→`画质`, `动作姿势`→`动作与姿势`), merges split ones (`构图`+`镜头`→`构图与镜头`, `外貌和身体`→`人物与角色`), moves `2D`/`油画` under `画师`, and creates any missing default category.

## Prompt import

`prompt-parser.cjs` is a pure module with no filesystem access:

1. `splitTopLevel` splits on top-level separators: `,`, `\n`, `\r`, plus the full-width/small comma variants `，`/`、`/`﹐`/`﹑`, the ideographic full stop `。`, and `;`/`；`; list prefixes (`-`, `*`, `•`, `1.`, `1)`) are stripped. Separators inside `()`, `{}`, `[]`, `<>` and their full-width forms, and inside a `w::…::` block that has a closing `::`, are left intact and preserved verbatim. A `：：` weight block written with an IME colon is normalized to `::`. A blank line is reported as `paraBreak` so a line-scoped section header stops applying.
2. `parseToken` strips leading section markers (`<画风>`, `＜画风与基础风格＞`, `〈光影〉` — half-width and full-width angle brackets), line-scoped headers such as `质量词:`/`画风:`, and one layer of NAI weight syntax (`0.8::text::`, including negative and decimal weights); markers wrapped inside a weight block are stripped after the weight is parsed. A token that is *only* a marker is counted in `stats.markers` and never becomes an entry. It records `sectionScope` (`block` for `<画师>`, `line` for `质量词:`) and flags `artist:` prefixed tokens as artist entries. Weights are stored as numbers, clamped to `-10…10`, and never rewritten.
3. `classify`/`keywordCategory` first honours the section marker (a `block` marker stays in effect until the next marker; a `line` marker only for the current paragraph), then looks the entry up in the user's existing library (`buildLibraryMap`), then scores EN/中文 keyword rules, then recognizes `角色 (作品)` patterns. When a marker and a keyword disagree, the keyword category is attached as `alt` so the review UI can show the conflict and switch it with one click. `Negative prompt:` / 负面提示词 onward never auto-classifies. No rule hit means "unmatched" and the UI requires the user to pick a category. Nothing is auto-discarded.
4. `translateTag` / `translateToEn` provide offline EN↔ZH translation from built-in dictionaries plus compositional phrase translation; `prompt:parse` attaches `zh` (and `enSuggestion` for Chinese entries) to every token. When a user-imported dictionary is present it is consulted first (exact key lookup for `zh`, reverse lookup for `enSuggestion`), then the built-in tables, then phrase composition.
5. `prompt:parse` / `prompt:commit` IPC handlers perform classification and storage; `commit` applies the confirmed (possibly edited) translation and weight, normalizes `artist:` prefixes against the target group, can skip duplicates, and archives the raw prompt into `整合串` only when `saveRaw` is true (default). The review UI already filters out entries that exist in the target group and submits `skipDuplicates: true`, so existing tags never appear as selectable rows. `importEntries: false` or an empty `entries` array means "archive only"; `saveRaw: false` means "import only". `mode` (`merge` / `artist` / `tag`) is recorded in `prompt_imports.json`.

## Paste entries

The paste action is contextual, not a single "paste the merged string" flow (see `pasteModeFor` in `renderer.js`):

- `整合串`, or a group with children: `merge` — split and auto-classify, user resolves unmatched entries.
- An artist group (name starts with `画师`, or its prefix/suffix contains `artist`): `artist` — every token is an artist name; `artist:` prefixes are stripped and entries are pinned to the target artist group, which formats as `权重 + prefix + 名字 + suffix`.
- Any other leaf group: `tag` — every token is a plain tag pinned to the current group, with no auto-classification.

The toolbar has a single paste entry: the `粘贴…` primary button, `Ctrl+Shift+V`, and (for empty clipboards) the same button falling back to the manual panel. It reads the clipboard and opens the **paste matching** dialog (`openPasteMatch`), which parses the text with `prompt:parse` and shows two grouped parts: the parsed tokens as weight+name+Chinese chips, grouped into category blocks, and the library entries that exactly match them as cards (preview image, name, Chinese, source group), grouped by library group. Matched cards are selected by default and can be added to the right-hand combo or copied; `去入库确认…` hands the same raw text to `openPromptImport`. The manual panel is no longer a separate toolbar button: it is reachable from `⋯ → 手动输入 / 从图片…` or `Ctrl+I`, and is the only place where `pasting` and `archiving` are separate decisions (`解析并确认入库` / `保存原文到「整合串」留档`, both honoured by `prompt:commit`).

## Paste matching

`findLibraryMatches(entries)` builds a normalized index over every stored tag (skipping `整合串`, section-marker leftovers, and an `artist:` prefix), looks up each parsed token, prefers an `画师*` group when several entries share the same text, and returns `{ matches, unmatched }`. `openPasteMatch` renders the parsed tokens as category blocks, the match cards grouped by library group (with cached preview images via `firstImageCached`), the unmatched tokens in a collapsed `<details>`, select-all/none buttons, and the actions `加入组合` / `复制匹配` / `去入库确认…`. Adding to the combo reuses the existing `state.items` + `renderCombo()` path, so weights, group headers and drag ordering stay consistent with the rest of the app.

## Unified search and translation maintenance

- The single toolbar search box is a **unified search** across prompt entries (all groups, not just the current one), saved combo records, and the `整合串` raw archive (which is a normal group of entries, so already covered). Results are grouped by source with clickable headings showing the **full path** (`目录 / 父 / 子`, e.g. `画师 / 2D`) so the user can see where a tag lives and click the heading to jump to that group and clear the search. Combo records render as cards that load their text into the combo output box. Matching is still case-insensitive substring over each source's text fields; `state.filtered` (used by bulk selection) deliberately includes only real tag entries, not combo records.
- **Batch note correction** is per-group (`notes:retranslate`): it retranslates every entry in one group with **dictionary-first, Google-fallback**, and **overwrites existing notes** (unlike `translateSelectedNotes`, which skips them). Before overwriting, the main process copies the whole `artist_group_tags.json` to `artist_group_tags.json.notes-<stamp>.bak`. The IPC returns the old notes plus the backup name; `notes:undo` restores only those notes (verified against the backup) so unrelated later edits survive. `state.lastRetranslate` holds the undo token in memory for that session; the ⚙/⋯ menu exposes 「批量修正译名…」 and 「撤回上次译名修正」. 画师 groups and `整合串` are excluded.

## Dictionary

`tag-dictionary.cjs` is a pure module: it parses a dictionary file into a normalized `Map<tag key, {zh, cat}>`, serializes it for `dictionary.json`, decodes UTF-8 / GB18030 buffers, and exposes `createApi()` with `get` / `zh` / `category` / `toEn` / `search`.

- Accepted inputs: NovelAIPromptStudio's `dso-dictionary.json` (`entries[tag] = [中文, 分类码]` plus a `categories` array), DanbooruSearchOnline `tags_enhanced.csv` (header `tag` + `cn_name` + optional category), and plain JSON maps.
- DanbooruSearchOnline's 10 category codes map onto this app's groups (`ArtistEra→画师/2D`, `Identity/Body→人物与角色`, `Clothing→服装`, `Action→动作与姿势`, `Environment→背景`, `Composition→构图与镜头`, `StyleQuality→画质`, `Subject/Unsorted→其他`). The mapping is a suggestion only; the review dialog still asks the user to confirm.
- `keywordCategory` consults the dictionary **after** the keyword rules, so precise style/lighting/colour rules keep winning and the dictionary only fills the gaps.
- `main.cjs` loads `dictionary.json` at startup before `load()`, so `normalize()` can backfill missing Chinese notes; `dict:import` re-runs that backfill for every stored tag.
- When `dictionary.json` is missing, `openDictDrawer` auto-calls `dict:download` once per session. `downloadDictionaryFile` tries four sources (jsDelivr CDN → ghproxy → gitmirror → GitHub raw) and, for each, tries Chromium `net.fetch` (inherits the system proxy) before Node `fetch`; the error message lists each host and the underlying code (`EAI_AGAIN`, `ENOTFOUND`, HTTP status). `dict:urls` returns the mirror list for the `复制地址` button.
- `annotateLibraryFromDictionary` fills empty notes **and replaces old mixed Chinese/English notes** (e.g. `连衣裙ruff` from the pre-dictionary word-by-word fallback) with the dictionary translation; artist groups are skipped.
- `dict:search` is an O(n) substring scan over tag and Chinese translation with the ranking exact → Chinese-exact → prefix → whole word → substring, shortest first. At ~52k entries this stays a few milliseconds and needs no index.
- The main dictionary drawer can turn the **current search results into a new group** (`用搜索结果建组`): the query pre-fills the group name (editable), the user picks the destination directory, and all hits are written as tags with the dictionary Chinese gloss in `note`. `dictResultsToTags()` de-duplicates by tag (case-insensitive) and is a pure function. This option is only enabled in the global drawer, not the block-editor's nested dictionary drawer. The group is created through the same `persist()` path and the view jumps to it.
- Each dictionary row also has a **checkbox for a temporary combo**: checked items accumulate (across searches) in `picked` order and appear in an editable textarea below the list (`tempComboText()` joins tags with the combo separator). The user can reorder or add weights directly in the textarea, then `复制组合` copies it to the clipboard. Nothing is written to the library or the right-hand combo panel; `清空` resets the selection. This is the "I just want to copy a few tags now, not create a group" path.
- Tag colours are derived from the **group the tag lives in** (`catClass()` + `--cat-*` variables in `styles/tokens.css`), not from the dictionary category, so the colour always matches the user's own classification.
- The dictionary UI is a single reusable function, `renderDictPanel(host, { label, onAdd, onClose })`, mounted either in the page-level right **drawer** (`#drawer`, slides over a dim backdrop) or in a drawer inside the block editor (`#be-drawer`, kept inside the dialog so it stays interactive while the modal is open). `renderDictResults` takes an `add` handler, so the same search can add to the current group or to a specific block.

## Danbooru search

`danbooru:search` (main) queries `https://danbooru.donmai.us/posts.json?tags=…` and returns `{id, preview, thumb, file, url, artist, tags}`: `preview` is the 150px Danbooru preview, `thumb`/`file` are the 850px sample (`large_file_url`, falling back to the original or the preview). The renderer opens the shared right drawer with `db-wide` (up to 820px), a search input and an auto-fill thumbnail grid whose cards use the sample image at a fixed 300px height — the 150px preview was too blurry once enlarged. Images are downloaded and cached by the main process (`danbooru:image`, `data/cache/danbooru`) because the CDN rejects `file://` referers. Clicking a card opens an in-drawer detail view (large image, tags by section, add-to-library actions); network failures surface as a toast.

Adding tags never writes immediately: single `＋`, `整组加入` and `按分类加入全部` all go through `reviewDanbooruEntries`, which resolves the default target group per tag, shows a checkbox + target-group select per row (duplicates already in that group start unchecked), and only hands the checked rows to `prompt:commit` after `确认加入`. This is the same commit pipeline as pasted imports.

## Sidebar operations

The sidebar is a real tree with **data-driven directories**: `folderRows()` selects top-level roots by their `section` field and walks `parent` recursively, so a category created under `画师` (for example `画师/3d`) always stays inside 画师. Directories themselves are editable via the ⚙ button in the sidebar header (`openSectionsManager`): add, rename, reorder and delete. Renaming keeps the stable `key`; deleting a directory clears `section` on its groups so they become independent top-level rows (no data loss). Creating a top-level group asks for its 归属目录 via a dropdown (with a 「独立顶级」 option), and subgroups inherit their root's directory. `groupContextMenu` offers 更改归属目录 on top-level groups. Rows can nest to any depth with a `--row-depth` CSS variable.

Group rows are draggable: dropping one group onto another re-parents it (its key becomes `target/label`), dropping on empty list space moves it to the top level, and dropping onto its own descendant is rejected. Every move pushes an undo entry.

`groupContextMenu` adds the file-manager-style right-click menu: on a group row it offers 新建子分组 / 新建同级分组 / 重命名 / 更改归属目录 (top-level only) / 移动到分组 / 删除分组 (plus 移到顶级 for nested groups); on the list background it offers 新建顶级分组. `createGroupUnder(parent)` and `renameGroup(old, new)` (which rewrites descendant keys, `parent`/`label`, combo items and the current selection) back these actions. Dragging a group onto a directory title assigns it to that directory; dragging onto another group re-parents it. The generic `formDialog` cancel button carries `formnovalidate`, so cancelling a required-field dialog closes it instead of triggering the browser's “请填写此字段” validation bubble; the OK button still validates.

## PNG metadata import

`png-metadata.cjs` is a pure module that walks PNG chunks and collects `tEXt` / `zTXt` / `iTXt` text entries:

- NovelAI: the `Comment` chunk holds JSON; `v4_prompt.caption.base_caption` plus every `char_captions[].char_caption` become the prompt, and `v4_negative_prompt` / `uc` become the negative prompt. `prompt` / `uc` cover V3-era files.
- A1111 / WebUI: the `parameters` chunk is split at `Negative prompt:` and `Steps:`.
- Bare `prompt` / `Description` chunks are the last fallback.
- `png:read` (IPC) opens a file dialog (or accepts a path) and returns `{prompt, negative, source, meta, fileName}`; the import dialog fills the textarea and reports the source. The negative prompt is deliberately not imported.

## Generation module (NovelAI)

A second product module, deliberately separate from the prompt library.

- Data: `data/generate/settings.json` (API key, default model, optional endpoint), `data/generate/history.json` (last 200 runs), `data/generate/images/*.png`. None of it touches the library files.
- IPC: `gen:options`, `gen:settings`, `gen:save`, `gen:test`, `gen:run`, `gen:history`, `gen:delete`, `gen:open-folder`, `gen:quote`, `gen:export-zip`, `gen:convert-index`, `gen:save-history`, `image:base64`. The API key never crosses IPC after it is saved: `gen:settings` returns only `hasKey`, account tails and the last four characters. Multiple accounts live in `settings.json#accounts` with an `activeId`; a legacy single `apiKey` is migrated to the first account on load. `gen:test` returns subscription info (Anlas/tier/expiry) and refreshes it on success. Outbound NAI requests use an injected fetcher backed by Electron `net.fetch` so system proxy/VPN is honored; manual proxy modes configure an isolated `session.fromPartition('nai-proxy')`, leaving other network features untouched.
- Generation extras (vibe transfer / precise references / character captions / local Anlas estimate) live in `electron/lib/gen-extras.ts` and are applied after `nai-api.buildPayload`; the baseline payload function is untouched. `electron/lib/zip-writer.ts` provides store-only ZIP writing for history export.
- `nai-api.cjs` builds the request body (V4.5/V4 use `params_version: 3` plus `v4_prompt` / `v4_negative_prompt`; V3 uses the flat body), posts to `/ai/generate-image`, and unpacks the returned ZIP with a minimal central-directory reader (`zlib.inflateRawSync` for deflate entries, stored entries copied as-is).
- Each sample is written as `generate/images/<timestamp>_<n>.png`; the run is appended to history with its full parameter set, and `gen:history` returns records with `file://` URLs for the gallery.
- The renderer has a `generate` view next to `library`, switched from the sidebar segmented control. `state.module` is persisted in localStorage; the combination panel is hidden while genering so the form and gallery get the full width.

## Why Electron (not Tauri)

Tauri was evaluated and rejected for this project:

- The renderer is plain HTML/JS with virtualized card lists and a 52k-entry dictionary held in the main process. Tauri's WebView2 + Rust IPC would mean re-plumbing every `window.artistApp` call and re-checking layout/CSS behaviour on a different engine.
- The Windows packaging path is already solved, including the integrity/ACL reset in `prune-locales.cjs` that makes the exe launchable. A Tauri build would need a new MSI/NSIS pipeline and a Rust toolchain.
- The only real wins are installer size and WebView2 reuse, which do not matter for a local personal tool of this shape (generated images and the dictionary are on disk anyway).
- Revisit only if distributing to non-technical users on many machines becomes a goal.

## Single write path

Every UI action that adds entries goes through `commitImport()` in `renderer.js`, which calls `prompt:commit`. The paste review and the Danbooru tag actions both build `entries` and hand them to the same IPC, so duplicate detection, `artist:` normalization, Chinese note fallback and weight clamping have exactly one implementation. `prompt:commit` only appends to `prompt_imports.json` when `raw` is non-empty, so Danbooru additions do not pollute the import timeline.

## Import translation and organization

- The import textarea accepts pasted text and dropped `.txt` / `.json` / `.csv` / `.prompt` files (limited to 2 MB); dropped PNG files use the same `png:read` metadata extractor as the file picker.
- `translation-service.cjs` owns the Google Cloud Translation v2 request shape and 128-string batch limit. The renderer has one `translateGoogleBatch()` adapter for row and selection actions; imported translations remain editable before they reach the existing `prompt:commit` write path.
- The Google API key is encrypted with Electron `safeStorage` and saved in `translation-settings.json` under the local data directory. Settings IPC returns only configuration status. Online translation is explicit, so local dictionary results stay offline unless the user chooses Google translation.
- Bulk selection adds “create subgroup and move” as a single operation. It reuses the existing image relocation and undo flow in `moveSelected()`.

## Combination output

`getOutput()` groups items by source group (first-appearance order) and emits `<分组>` on its own line followed by that group's tags, so a copied combo reads like a sectioned prompt. `comboPrompt()` is the flat variant used by 「应用到生图」 — it strips the section markers because NAI would otherwise receive them literally.

## Undo and trash

`groups:delete`, `images:trash` and `trash:restore` never destroy image folders directly: the folder is renamed into `data/.trash/<name>-<stamp>`, and `trash:restore` validates and moves it back under `images/`. `pruneTrash()` keeps the 30 newest entries at startup.

The renderer keeps a 10-entry undo stack (`pushUndo` / `runUndo`): group deletion stores a JSON snapshot plus the trash path, bulk moves store each tag's original group and index, bulk deletes store the tag plus its trashed folder. The topbar `↶ 撤回` runs the last entry.

## Modules roadmap

The application now contains two product modules:

- **Prompt library** (groups, tags, merged archive, combination, dictionary) — `groups:*`, `prompt:*`, `dict:*`, `data/*.json`.
- **Generation** (NovelAI connection, parameters, gallery) — `gen:*`, `data/generate/`.

Future additions to generation (img2img, vibe transfer, inpainting, presets) stay inside `gen:*` and `data/generate/`; they must not extend the library store. Shared UI shells (drawer, dialog, `--cat-*` tokens) are reused rather than duplicated.

分层职责与真相源见 [docs/LAYERS.md](LAYERS.md)，`scripts/check-layers.cjs` 负责静态校验。

## Styles

All visual styling lives in `app_electron/styles/`, linked once from `index.html` via `styles/index.css`:

- `tokens.css` — colors, category colors and layout variables; the single source of truth.
- `app.css` — base elements, controls, cards, chips, dialogs, drawer, block editor and module panels.
- `layout.css` — topbar/workspace structure plus the rules that consume dynamic geometry variables; imported last so it can override structure.

Renderer code never assigns visual styles. It only sets CSS custom properties for computed geometry (`--top`, `--row-h`, `--cols`, `--spacer-h`, `--x`, `--y`, `--side-w`, `--combo-w`) and toggles state classes (`combo-collapsed`, `module-generate`, `drag-over`). New UI belongs in these stylesheets, not in DOM methods.

## Layout

The shell is a topbar plus a workspace. `.app-shell` is a flex column; `.topbar` (52px) holds the brand, the module tabs (`词库 / 生图`) and the always-on-top switch; `.workspace` is the five-column grid: `--side-w`, a 6px split handle, the main column, another split handle, and `--combo-w`. `renderer.js` owns `state.layout` (`side`, `combo`, `comboCollapsed`), persists it in `localStorage` under `artist-string-manager.layout.v1`, applies it as CSS variables on `documentElement`, and wires `.split-handle` drags (clamped to 170–360px for the sidebar and 280–760px for the combo panel; persisted on pointer-up only). Collapsing the combo panel adds `.combo-collapsed` to the shell, which zeroes the last column and hides the panel; the toolbar button restores it. The old 1-2-3-4 flow bar was removed — every entry point now lives in the toolbar.

## Block editor

`openBlockEditor(group, tag)` replaces the read-only "查看整串" dialog. It re-parses the archived raw prompt through `prompt:parse`, groups entries by `suggested` category into ordered blocks, and renders each block as draggable tag chips (weight input, Chinese gloss, remove). Drag-and-drop reorders tags within and across blocks and reorders whole blocks; tags dropped on a block's empty body are appended. Each block header also exposes `−10% / +10%` (clamped per tag), a `＋` that opens the dictionary drawer scoped to that block, and a `×` that drops the block from the output. `beText()` regenerates the prompt from block order (`w::tag::` when the weight is not 1, joined by the separator field). A text mode (`Ctrl+E`) round-trips through `prompt:parse`. The editor can copy the result, overwrite the archive record, save it as a new archive record, or send it back through the import review. Cards without images render a category-tinted initial instead of an `<img>`, so no broken-image icon appears.

## Modules

- `main.cjs`: app lifecycle, persistence, schema migration, safe filesystem operations, dialogs, clipboard, external links, always-on-top, dictionary loading/import, and the prompt import IPC handlers.
- `prompt-parser.cjs`: prompt tokenizer, weight/section parsing, and keyword classification rules; accepts an optional dictionary.
- `tag-dictionary.cjs`: dictionary file parsing, normalization, serialization, and the lookup/search API.
- `png-metadata.cjs`: PNG text-chunk reader and NovelAI / WebUI prompt extraction.
- `nai-api.cjs`: NovelAI request payload, HTTP call, and ZIP unpacking.
- `preload.cjs`: minimal renderer capability bridge.
- `renderer.js`: app state, layout persistence and resizers, dialogs, virtualized cards and compact chips, paste modes, block editor, prompt import review, dictionary panel, search, combination composition (with drag reordering), and UI events.
- `index.html`: DOM shell (topbar, workspace, dialogs, drawer).
- `styles/`: tokens, base/components, layout; see the Styles section.
- `artist_manager/`: historical Python implementation kept for fallback and reference.

## Generated files

`node_modules/`, Electron caches, Python environments, build output, user data, and release directories are local artifacts and must stay out of Git.









## React 版（`app_react/`）对应关系

旧版 `app_electron/` 已移除；下表保留它与 React 版的对应关系，只用于定位等价实现。职责边界不变，渲染层从单文件 `renderer.js` 拆成页签 + 领域模块：

| 旧位置 | React 版 |
| --- | --- |
| `renderer.js` 的 DOM/事件 | `src/components/*`（`library/`、`combo/`、`imports/`、`dict/`、`gen/`） |
| 目录树、排序、`format()`、匹配、组合输出、块模型 | `src/lib/domain.ts`（纯函数，无 DOM） |
| 词库状态与写盘顺序 | `src/store/library.tsx`（内存先改 → `groups:save` → snapshot 回填） |
| 缩略图缓存 | `src/lib/thumbs.ts`（模块级 Map，按 `folder\npreferred` 缓存） |
| 输入框右键菜单 | `src/components/ui/InputContextMenu.tsx`（`clipboard:read` 回写，不依赖 `execCommand`） |
| 主进程 / preload / 小窗 | `electron/main.ts`、`preload.ts`、`quick-preload.ts`，与旧版逐通道一致（55/55） |

布局差异（有意为之）：React 版是「五个页签」而非旧版的侧栏 + 组合栏 + 生图模块切换；组合栏改成独立页签，发送到生图通过按钮传递提示词。数据格式、IPC 契约、图片目录与回收站规则完全不变。

## React 版（`app_react/`）对应关系

旧版 `app_electron/` 已移除；下表保留它与 React 版的对应关系，只用于定位等价实现。职责边界不变，渲染层从单文件 `renderer.js` 拆成页签 + 领域模块：

| 旧位置 | React 版 |
| --- | --- |
| `renderer.js` 的 DOM/事件 | `src/components/*`（`library/`、`combo/`、`imports/`、`dict/`、`gen/`） |
| 目录树、排序、`format()`、匹配、组合输出、块模型 | `src/lib/domain.ts`（纯函数，无 DOM） |
| 词库状态与写盘顺序 | `src/store/library.tsx`（内存先改 → `groups:save` → snapshot 回填） |
| 缩略图缓存 | `src/lib/thumbs.ts`（模块级 Map，按 `folder\npreferred` 缓存） |
| 输入框右键菜单 | `src/components/ui/InputContextMenu.tsx`（`clipboard:read` 回写，不依赖 `execCommand`） |
| 主进程 / preload / 小窗 | `electron/main.ts`、`preload.ts`、`quick-preload.ts`，与旧版逐通道一致（55/55） |

布局差异（有意为之）：React 版是「五个页签」而非旧版的侧栏 + 组合栏 + 生图模块切换；组合栏改成独立页签，发送到生图通过按钮传递提示词。数据格式、IPC 契约、图片目录与回收站规则完全不变。
