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
- `generate/settings.json`, `generate/history.json` and `generate/images/` belong to the generation module. The API key is stored as plain text in the local profile (no OS keychain integration yet), and `gen:settings` never returns it to the renderer (only `hasKey` / `tail`). `gen:account-key(id)` returns one account's saved Token on demand when the account panel's 「显示 / 复制」 is clicked; the plaintext lives only in panel-local state and disappears when the panel closes.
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

## 原数据读取与回填（PNG / JPG / WebP，2026-12-25）

`electron/lib/png-metadata.ts` 是主进程唯一的图片元数据解析器（纯解析，渲染层不出网、不碰文件）：

- 容器与编码：PNG 读 `tEXt` / `zTXt` / `iTXt`（含压缩标志）+ `eXIf`，并按列读取透明通道 LSB 隐写（`stealth_pnginfo` 原文 / `stealth_pngcomp` 解压）；JPEG 读 APP1 Exif（`UserComment`、`XPComment`、`ImageDescription`）；WebP 读 `EXIF` chunk（把 `Software` 当 Source、`ImageDescription` 当 Description）。图片像素解压用 `pngjs`，单图上限 64MB / 16M 像素。
- 来源识别：NovelAI `Comment`（同时保留 `prompt` / `uc` 的 V3 口径与 `char_captions` 的 centers 坐标）、A1111 / Forge `parameters`（`Negative prompt:` + `Steps:` 分拆，采样器/调度器别名映射到本应用 `k_euler_ancestral` 等）、ComfyUI `prompt` / `workflow`（沿上游节点找正负提示词与采样器/步数/CFG/种子/尺寸）、裸文本 `prompt` / `Description` 兜底。
- 结构化报告 `ImageMetaReport`：`prompt / negative / source / kind / software / imported / characters / entries / raw / rawText / warnings`。`imported` 是本应用能回填的全部参数：模型（`modelToApp` 推断 `5-full|5-curated|4-5-full|…|-medium`，无 Full/Curated 区分时按 Full 推断并告警）、`effort`、`width/height`、`steps`、`scale`、`sampler`、`samplerRaw`、`noiseSchedule`、`seed`、`seedMode`、`cfgRescale`、`sm`、`smDyn`、`variety`、`ucPreset`、`qualityToggle`、`transparentBackground`、`charCaptions`（名称/正负词/坐标 x,y/`useCoords`）、`metaReplay`。`entries` 是分组（生成参数 / 模型与来源 / 图像 / 其他）的原始字段清单，供界面完整展示与复制。
- 原采样标记 `metaReplay`：白名单复刻参考项目 `metadata-replay.ts`，只收布尔开关（`straight_alpha`、`quality_boost`、`legacy_v3_extend`、`dynamic_thresholding`、`deliberate_euler_ancestral_bug`、`prefer_brownian`、`explike_fine_detail`、`minimize_sigma_inf`、`uncond_per_vibe`、`wonky_vibe_correlation`）、数值范围（`uncond_scale [0,10]`、`skip_cfg_below_sigma [0,1000]`、`dynamic_thresholding_percentile [0,1]`、`dynamic_thresholding_mimic_scale [0,100]`）与 `cfg_sched_eligibility` 三枚举，并记录正负 `use_order` / `legacy_uc`。只在 `replay.model === 当前模型` 且当前不是 Medium 时，由 `gen-extras.ts#applyMetaReplay` 叠加到 `payload.parameters` 与 `v4_prompt` / `v4_negative_prompt`，保证同一组采样开关能复现原图。
- 协议修正：`variety` 不是 NAI 协议字段，`variety: true` 改为 `skip_cfg_above_sigma = 58`；`sm_dyn` 仅在 `sm === true && smDyn === true` 时发送；`nai-api.ts#SAMPLERS` 补 `ddim_v3`，新增 `NOISE_SCHEDULES = ['native','karras','exponential','polyexponential']`；`cfg_rescale`、`ucPreset`、`qualityToggle` 进请求体，普通生图默认值与原行为一致。`gen:run` 的 `params` 落盘新增 `variety / ucPreset / qualityToggle / noiseSchedule / cfgRescale / sm / smDyn / metaReplay`，版本线再次加载可还原同一组参数。
- 回填唯一口径：渲染层 `src/lib/image-meta.ts` 提供 `metaParamPatch`（模型/尺寸/步数/CFG/采样器/种子/噪声调度/参考项/原采样标记/角色，一次给出并清空旧的 `vibeImages` / `preciseReferences` 与当前角色）、`metaSummaryRows`（「将回填」摘要行，历史页、拖入浮层、原数据页共用）、`metaSourceLabel`、`metaCanApply`、`metaImageMime`。回填时正面/负面整段替换（保留原文标点，不再 `normalizePromptPunctuation`），并清空 `refImage` / 参考图；原图没有参考图本体，Vibe / 精准参考计数会转为告警。
- `png:read`（IPC，方法名/通道不变）接受可选路径，无参时弹出对话框（png / jpg / jpeg / webp），返回 `ImageMetaReport & {fileName}`。
- 界面：「原数据」页签（`App.tsx` 的 `metadata` 页签，位于「历史」右侧，`MetadataRecoveryView.tsx` + `styles/metadata.css`）。支持拖入图片、选择文件、从历史图片选择；左侧显示图片与来源，右侧依次为「将回填的生成参数」、正面/负面提示词（可复制）、角色提示词（坐标或自动排布）、原采样标记、可折叠的「完整原始字段」（按组展示、逐项/整组复制）；底部固定「应用到生图」直接回填并跳到生图页。拖入图片的元数据浮层、历史页图片解析（`HistoryView`）与「原数据」页签共用同一份报告与回填逻辑。

## Generation module (NovelAI)

A second product module, deliberately separate from the prompt library.

- Data: `data/generate/settings.json` (API key, default model, optional endpoint), `data/generate/history.json` (last 200 runs), `data/generate/images/YYYY-MM-DD/*.png`. None of it touches the library files.
- IPC: `gen:options`, `gen:settings`, `gen:save`, `gen:test`, `gen:run`, `gen:history`, `gen:delete`, `gen:open-folder`, `gen:quote`, `gen:export-zip`, `gen:convert-index`, `gen:save-history`, `image:base64`. The API key never crosses IPC after it is saved: `gen:settings` returns only `hasKey`, account tails and the last four characters. Multiple accounts live in `settings.json#accounts` with an `activeId`; a legacy single `apiKey` is migrated to the first account on load. `gen:test` returns subscription info (Anlas/tier/expiry) and refreshes it on success. Outbound NAI requests use an injected fetcher backed by Electron `net.fetch` so system proxy/VPN is honored; manual proxy modes configure an isolated `session.fromPartition('nai-proxy')`, leaving other network features untouched. While `gen:run` is in flight the main process pushes `gen:progress` to the requesting renderer; preload exposes `onGenProgress` with an unsubscribe callback. Generation always uses the stable single-request path: `nai-api.ts#generateBuilt` posts to `/ai/generate-image` and unpacks the returned ZIP (no streaming, no fallback). The stream endpoint `/ai/generate-image-stream` kept dropping mid-request and forced a second full generation, leaving the UI stuck on「流式中断，重画中」, so it was removed from `gen:run` (2026-12-17). `gen:progress` only pushes `stage: 'start'` (a batch begins) and `stage: 'image'` (one sample saved, carrying its `file://` URL); the preview window shows a waiting bar until images land. `electron/lib/nai-stream.ts#detectImageExt` still decides the on-disk extension from the image header (PNG or JPEG).
- Generation extras (vibe transfer / precise references / character captions / local Anlas estimate) live in `electron/lib/gen-extras.ts` and are applied after `nai-api.buildPayload`; the baseline payload function is untouched. Vibe Transfer and Precise Reference are two separate canvas modules (`vibe` / `precise`, both rendered by `src/components/gen/ReferencePanel.tsx`); the old `reference` module id is migrated to `vibe` by `lib/canvas-layout.ts#normalizeCanvas`. Reference rules, capability checks (`supportsVibe`, `supportsPrecise`), precise type mapping, V4.5 recommended sizes and the `.naiv4vibe` / `.naiv4vibebundle` codec live in `src/lib/reference.ts`; the local reference library is an IndexedDB store (`artist-reference-library`, `src/lib/reference-library.ts`) kept in the renderer. Vibe refs are sent as `reference_image_multiple` / `reference_information_extracted_multiple` / `reference_strength_multiple` (model-matched encodings preferred, original image as fallback). Precise refs are sent as `director_reference_descriptions` (base caption folded to `character` / `style` / `character&style` on V4.5; V5 keeps `costume` variants), `director_reference_strength_values` (0–1 on V4.5, 0–5 on V5), `director_reference_secondary_strength_values` (`0` on V5, `1 − fidelity` on V4.5), `director_reference_information_extracted` (all 1), `director_reference_images_cached` (`sha256` hex cache key mapped to part name `director_ref_N`) and `normalize_reference_strength_multiple: true`. When precise refs are present, `nai-api.ts#buildMultipartBody` sends the request as `multipart/form-data`: binary `director_ref_N` parts for each reference image, plus `image` / `mask` parts when present, with the JSON request as the `request` part and without `director_reference_images`. `gen:run` calls `validateGenerateExtras` before billing so unsupported model / effort combinations fail fast. Reference images are not persisted in `history.json` (records only carry `vibe` / `precise` booleans), so loading params does not restore them. V5 (Full and Curated) also supports Precise Reference since 2026-11-24: Strength 0–5, no Fidelity slider, types `character` / `style` / `character&style` / `costume` plus `character_mainoutfit` / `character&style_anyoutfit` for the V5 'Prefer same outfit' toggle (on by default for Character & Style); V5 inpainting and Medium effort are excluded. Before upload `electron/main.ts#preparePreciseReferences` (using Electron `nativeImage` + `pngjs`) fits each precise reference into its target canvas (`gen-extras.ts#preciseReferenceTarget`: V4.5 three official sizes, V5 64px grid ≤1MP), centers it on white, flattens alpha onto white and runs once per batch. `validateGenerateExtras` also rejects requests that mix Vibe Transfer with Precise Reference, matching official documentation; the renderer shows the same conflict in the reference module policy bar. `gen:quote` also returns `remainingCount` (cached Anlas divided by the average per-image cost under the current parameters, including batch count and reference surcharges) and `free` (Opus subscription discount conditions met); the UI shows either "还够约 N 张" or "订阅条件内免费" instead of a bare balance. V5 free-quota images follow the reference project `novelai-image-desktop/src/anlas.ts#estimateOpusImages`: `floor(17.3 × usage.percent × 26 / paidPriceOfCurrentParams)`, where 26 is the paid price of V5 Full · 1MP · 23 steps · High; Medium bills as 14 steps; >1MP or >28 steps yields 0; non-V5 models get no V5 allowance. Opus free eligibility no longer requires a single-image batch; V5 additionally requires usage not negative and `percent > 0`. `electron/lib/zip-writer.ts` provides store-only ZIP writing for history export.
- Billing and measured-cost rules (2026-12-25, LES-0007): what the UI shows must follow the real request, never a stale tier state. The toolbar resolution label (`GenView#resolutionLabel`) is computed from `width × height / 1048576`, and manual width/height edits in `GenView#updateParams` re-derive `sizeKey` / `aspect` via `format.ts#sizeKeysFromPixels`. Before a run, `GenView#generate` asks `gen:quote` again with the real payload; `GenView#needsChargeConfirm` opens a confirmation modal (real size in px/MP, steps, batch count, reference counts, fee breakdown, estimate and balance) when the click would generate multiple images, carries reference surcharges, exceeds 1MP, or is estimated at ≥50 Anlas. `main.ts#gen:run` pins the account it started with (`refreshSubscription(runAccount)` for both before/after reads so switching accounts mid-run cannot subtract two different balances), recomputes `plannedEstimate` from the actual options and stores `cost: { anlas, before, after, anomaly, estimate, accountKind }`. A balance difference is trusted as measured cost (`cost.anlas`) only when it does not exceed the theoretical ceiling (`140 × batch + precise/vibe surcharges`, with margin); larger jumps are stored in `cost.anomaly` instead. Relay `/user/subscription` balances can shift when the relay's upstream account pool switches (a single 1MP/16-step image was once recorded as 7103 Anlas; two hours later the same kind of jump reverted), so relay balance/free-quota figures are advisory only. All history UI (history cards in `GenResult`, preview footer in `ImagePreview`) renders cost through `src/lib/gen-cost.ts#historyCost`: `measured` →「实测 −N」, `anomaly` →「余额异动 −N（非本次扣费）」; legacy records with impossible values (7103, 8826 for a single image) are classified as anomalies by the same ceiling check. The app top bar (`src/App.tsx`) always shows the cached subscription as「● Opus · Anlas N」; the main process broadcasts `gen:subscription` to every window whenever `refreshSubscription` updates the cache (test connection, completed run, account switch), and `GenView` listens to the same event so quote/free-quota state stays in sync.
- `nai-api.cjs` builds the request body (V4.5/V4 use `params_version: 3` plus `v4_prompt` / `v4_negative_prompt`; V3 uses the flat body), posts to `/ai/generate-image`, and unpacks the returned ZIP with a minimal central-directory reader (`zlib.inflateRawSync` for deflate entries, stored entries copied as-is).
- Each sample is written as `generate/images/<YYYY-MM-DD>/<timestamp>_<n>.png` (date folders mirror the reference project's `outputDir/<date>/` so Explorer opens a small folder instead of one flat directory with thousands of PNGs); `gen:open-folder` opens the newest date folder (falling back to the root); on startup `migrateGenImagesToDateFolders` moves legacy flat files in `generate/images/` into date folders by mtime and rewrites every reference (`history.json#files` / `archive.image` / converted-record `prompt`, `artist_group_tags.json` `source.image`) after backing both files up to `.backups/`; the run is appended to history with its full parameter set, and `gen:history` returns summary records with `file://` URLs for the gallery (full record via `gen:record`; see「生成历史与启动性能」below). Each image also carries an absolute `abs` path so the renderer can hand a history image to `images:import` without doing filesystem work itself. The shared `HistoryImagePicker` (`src/components/ui/HistoryImagePicker.tsx`) lists deduplicated history images with prompt/model search and is reused by two entry points: the tag thumbnail strip (copies into the entry's image folder and sets the preview via `importPreviewFrom`) and the img2img reference zone (reads through `image:base64`).
- Prompt segments carry a `locked` flag persisted with the rest of `promptSegments`. `format.backfillSegments` restores the record's segment count: unlocked slots are filled in order, extra incoming segments are appended, and leftover unlocked trailing slots from the current editor are dropped (otherwise loading a 2-segment record into a 4-segment editor leaves old segments 3–4 in the prompt). Locked slots stay in place and first consume the incoming segment with the same name, so its content never shows up as a duplicate tail segment. `GenView.backfillPromptsOnly` uses it for both the positive segments and the negative list (a record's `negative` string is restored as one unlocked negative segment; legacy records without the field leave negatives untouched), and reports the kept count in the toast. The preview's backfill panel compares records per segment via `diff.segmentDiffs` (name-first pairing, positional fallback) and renders each changed segment inline with green added / red removed tokens using the `--ok` / `--danger` semantic pairs.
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
| 主进程 / preload / 小窗 | `electron/main.ts`、`preload.ts`（小窗与主窗同一份，见「词库小窗 = 词库本体」） |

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
| 主进程 / preload / 小窗 | `electron/main.ts`、`preload.ts`（小窗与主窗同一份，见「词库小窗 = 词库本体」） |

布局差异（有意为之）：React 版是「五个页签」而非旧版的侧栏 + 组合栏 + 生图模块切换；组合栏改成独立页签，发送到生图通过按钮传递提示词。数据格式、IPC 契约、图片目录与回收站规则完全不变。

## 页签与显隐（keep-alive）

五个页签（`生图 / 历史 / 词库 / 词典 / 图片创作`）共用一条规则：**切页签只改显隐，不卸载**。

- `src/App.tsx` 把每个页签放进一个 `.tab-host`（`hidden` 控制可见），**首次访问才挂载**，之后常驻。启动不白跑五个页签，之后切走再切回来，输入内容、画布窗口、滚动位置、搜索词都还在。
- 页签组件不负责「切回来时重新拉数据」：需要同步的订阅 `lib/history-bus.ts`（历史变更广播），其余状态自己持有。
- 依赖 `display:none` 后重新量尺寸的模块（漫画卡片、图片工具）接收 `active` 属性，在变为可见时重新测量。

跨页一次性投递（`prefill` 回填提示词、`droppedImage` 拖入图片、`DictIntent` 带词进词典）必须由接收方消费一次并回调清空，不能依赖挂载时机：接收方用 `at` 时间戳去重，消费完调用 `onPrefillDone` / `onDropDone` / `onIntentDone` 把来源置空。否则页签一旦重新挂载，旧投递会被重放——`prefill.hint='replace'` 会把整组提示词分段换回上一次回填的内容，并被防抖落盘写进 `settings.json#promptSegments`。

提示词分段落盘是 800ms 防抖写 `data/generate/settings.json`，写前比对上次快照，内容没变就不写，避免「读回来立刻写回去」把磁盘当草稿纸。

## 图片创作三工具统一（同一套图片编辑 + 自由缩放）

「图片创作」里的三个模板——漫画动态卡片、图片工具、文字卡片——已合并进同一个 `ComicCardView.tsx`（原来独立的 `ImageWorkbench.tsx` / `TextCardView.tsx` 已并入并删除；切换模板只换中栏画板与对应页签内容，其余状态全共用，见文末「图片创作合并为一个工作台」），并继续共用同一套图片编辑能力：**画面变换（适配 / 自由缩放 / 位置）、裁剪（弹窗烘焙成新画面 + 撤销）、文字图层（拖动 / 缩放 / 旋转 / 原位编辑 / 复制）、涂抹打码、画布视图缩放**。以前三处各写一套（卡片内联 1~2.5× 档位、图片工具只在「文字」页签可调、文字卡片没有缩放 / 文字层 / 打码，裁剪也有「内嵌窗口」与「弹窗烘焙」两种模型），现在收成一份：

- **缩放分三件事、互不混用**：
  - `Scene.scale` = **画面缩放**（写进数据、进导出）。边界唯一在 `lib/image-edit.ts`（`SCALE_MIN 0.2` / `SCALE_MAX 8` / `SCALE_STEP 0.1` / `clampScale` / `nudgeScale` / `formatScale`；位置 `clampPosition` 0~100），`scene.ts#pictureRects` 不再把小于 1 的倍率钳回 1。入口：侧栏 `PictureControls.tsx#ScaleSlider`、工具条 `ScaleStepper`、画布滚轮、选中图片后拖画框四角把手（`CanvasStage` 的 `scale-image`）。
  - `StageView { zoom, panX, panY }` = **画布视图缩放**，只作用在预览 canvas 的显示变换上，不进 `Scene`、不影响导出。入口：`StageView.tsx#StageZoomControls`（− / 百分比 / + / 适应）、Ctrl/⌘ + 滚轮（围绕指针锚定）、中键拖动平移。
  - `SceneText.rotate` = **图层自由变换**。文字选中后拖四角把手等比改字号（`resize-text`，固定点是「被拖把手的对角」，锚点随之绕对角移动 `A' = A + (1 - s)(O - A)`）、拖上方圆点绕锚点旋转（`rotate-text`，角度归一到 (-180, 180]）。文字旋转与命中都在 `frame.anchor + frame.rotate` 的局部坐标系里算（`textLocalToWorld` / `toTextLocal`），「先逆旋转再判断矩形」，不写第二套几何。
- **裁剪只有一种模型**：三处都走 `ImageCropDialog`（弹窗 + `CropStage`），确认后由 `usePictureEditor.ts#applyCrop` 把取景烘焙成新画面存进 `src`，原图留在 `original`、矩形留在 `crop`（`ComicPicture`）；`undoCrop` / `usePictureEditor#undoImageCrop` 回到整张原图。图片工具不再内嵌裁剪舞台、也没有「裁剪 / 文字」页签。图片工具的画布 = 当前画面像素，文字 / 打码按画幅百分比落位；裁剪与撤销裁剪时用 `lib/image-edit.ts#remapPercent` 把位置搬到新画幅，并按宽度比缩放 `fontSize / outlineWidth / mark.width`（两个卡片的画框尺寸固定，文字自然留在原位，不需要搬）。
- **文字图层只有一份实现**：`TextLayers.tsx#useTextLayers`（状态与动作：select / patch / add / duplicate / remove / 原位编辑）+ `TextLayerPanel`（面板，统一上限：字号 8~600、描边 0~16，含旋转滑杆）；出厂设置只有 `scene.ts#newTextLayer`（默认字号 = 画布宽 × 6%，竖排），复制只有 `duplicateTextLayer`，命中只有 `hitTest(frames, point)`。
- **交互只有一份**：`CanvasStage.tsx` 一块 canvas 负责命中、拖动、缩放、旋转、原位编辑框定位与画布视图变换，所有命中几何都来自 `paintScene` 的返回（绘制即布局，`{ frames, rects }`）。选中文字与选中图片互斥；只是点一下图片（位移 < 2 屏幕像素）不算拖动，不会把图画碰歪。原位编辑框（textarea）的宽高按同一份 `measureTextRect` 计算（锚点 + 描边留白，含 padding），与画布选中框逐像素对齐，`white-space: pre; overflow: hidden` 下长句不再被默认 `cols=20` 裁掉；textarea 自己不再画虚线框，选中框只由画布画一份（原来两者叠成两个框，长度也对不上）。
- **三工具共用三栏工作台外壳**（`components/comic/Workbench.tsx#ComicWorkbench`）：漫画动态卡片、图片工具、文字卡片都用同一套版式——左栏 `.comic-bench-assets`「素材」（上传入口、工具自己的素材列表、生成历史单列长列表）| 中栏 `.comic-bench-main`「工具条 `.comic-bench-toolbar` + 棋盘格画板 `.comic-bench-pasteboard`」| 右栏 `.comic-bench-inspector`「页签 `.comic-bench-tabs` + 滚动面板 `.comic-bench-body` + 底部固定导出区 `.comic-bench-footer`」。页签按工具给：三个工具都有「画面 / 文字 / 打码 / 直播」（画面 = 裁剪 + 图片调整，文字 = `TextLayerPanel`，打码 = `BrushMarksPanel`，直播 = `LiveOverlayPanel`），两个卡片另有「内容」页签（漫画卡：发布者 / 互动 / 批量合成；文字卡：发布者 / 正文 / 互动）；漫画卡的标题与正文只在卡片上单击就地编辑，右栏不再另放输入框。生成历史从右侧竖栏移进左栏常驻（点击用途用 `historyTarget` 标明，选完头像自动回到主图），缩略图列表三个工具共用 `components/comic/HistoryList.tsx`：单列长列表、占满左栏剩余高度并自己滚动（上传与「已选图片」固定在上，不随历史滚走；「已选图片」区块 `flex: 0 0 auto`——不能给 `flex-shrink`，否则历史列表内容一多，按比例收缩会把它压成 0 高从界面上消失；超过 45% 高度时自己在区块内滚；≤980px 单列时列表限高 340px 自己滚），每项是 4:3 缩略图 + 名称（名称在下、不压画面），不折网格也不分页截断，漫画卡额外允许拖到头像上选图；各工具原来的左侧设置栏撤掉，上传 / 图片调整 / 内容字段 / 文字 / 打码各归其位。导出尺寸与导出按钮固定在右栏底部（图片工具另有「用作漫画主图 / 用作文字卡片配图」两个按钮），不随页签或面板滚动。画板上的内容各工具自己给：漫画卡预览 / 图片工具画布（`.image-tool-stage`）/ 文字卡片预览。窄窗（≤980px）折成单列「画布 → 素材 → 属性与导出」、整页滚动；≤1360px / ≤1120px 两侧栏逐级收窄。右栏内的紧凑排版统一由 `.comic-bench-pane` 下的规则收口（字段可折行、选项提示另起一行，不被挤成竖排）。
- **图片工具多图合成（覆盖叠加 / 并排拼接可切换）**：图片工具（`ImageWorkbench.tsx`）的文档从单张升级为 `ComicPicture[]`（每张各自 `src / original / crop / overlay / offsetX / offsetY`，本地 `uid` 作稳定 key）。默认只有一张、不拼接：左栏顶部只有「导入图片」（选文件 / 拖入画布），始终替换当前画面、只留这一张（选多张也只取第一张）；要多图合成，点左栏「生成历史」里的其他图片直接追加到列表末尾（`importImages` 替换 / `addPicture` 追加两个入口分开，不再有打开文件夹的「添加图片」按钮）；追加后按「合成方式」处理：**默认覆盖叠加**（第 1 张铺底铺满画布，第 2 张起按各自 `overlay = { x, y, w }`——中心 x / y 与宽度都是画布百分比，高度按图片比例自动算——盖在上面；每张可裁剪只覆盖框内部分、在画布上直接拖动改位置、左栏「大小」滑杆调宽），右栏可切换为**并排拼接**（竖排 / 横排 + 间距 0–24 px）。左栏「已选图片」列表与漫画卡同形（拖动 / 上移下移排序、每张单独裁剪、删除；覆盖层显示「底图 / 覆盖层 N」标签与大小滑杆，拼接时显示另一方向偏移滑杆）；右栏「画面」页签多图时给「合成方式」下拉与（拼接时）「拼接方向 / 拼接间距」，单张与覆盖叠加时保留水平 / 垂直位置滑杆。画布尺寸随合成结果自动算出：单张与覆盖叠加 = 底图像素；竖排 = 最宽一张的宽为画布宽、各张按比例缩放后累加高度；横排 = 最高一张的高为画布高、各张按比例缩放后累加宽度（含间距）。几何仍只有 `scene.ts#pictureRects`：新增 `Scene.compose?: 'stitch' | 'overlay'`（缺省 `stitch`，漫画卡与文字卡不受影响）与 `ScenePicture.overlay`；覆盖分支里底图走 `basePictureRect`（与单图同一套 cover + scale + x/y）、覆盖层按 overlay 算矩形（`clampOverlayWidth` 5–200%）；拼接仍是 `Scene.direction?: 'vertical' | 'horizontal'`，竖排主方向走 `scene.y` + 每张 `offsetX`，横排主方向走 `scene.x` + 每张 `offsetY`；`panPicture` 覆盖模式拖覆盖层返回 `overlayX / overlayY` 补丁（拖底图仍走 scene x/y），拼接横排时拖图改 `offsetY`。导出走 `render.ts#renderImageScene(data, multiplier)`（画布尺寸 + 图片列表 + 变换 / 间距 / 方向 / 合成方式 + 文字 / 打码 / 直播 → 同一个 `paintScene`）；「用作漫画主图 / 用作文字卡片配图」仍只传干净画面。单图编排 `usePictureEditor` hook 已删，只保留共享纯函数 `applyCrop / undoCrop / isCropped`（`undoCrop` 现在保留 `offsetX / offsetY / overlay`）。
- **导出只有一份**：`render.ts#cardScene` / `textCardScene` / `renderImageDoc` / `renderImageScene` 四个入口都调同一个 `paintScene`；文字卡片配图新增 `textCardScene(data)`，预览 `CanvasStage` 与导出 `renderTextCard` 共用（原来手画 cover）。图片工具的「用作漫画主图 / 用作文字卡片配图」只传画面（含拼接、裁剪与缩放），图层不烘焙成像素，进卡片后仍可继续编辑；投递类型是 `useComicShared.ts#ImageHandoff`（`at` 去重、消费后回调清空）。
- **为什么不是新机制**：没有新增页面、数据结构或渲染入口——`SceneText` 只补了一个可选字段 `rotate`（旧数据缺省 0），`StageView` 只活在预览组件里，`lib/image-edit.ts` 仍是所有变换边界的唯一来源；三处复用的是 hooks / 控件 / 纯函数，工作台外壳与三栏版式也只此一份（`Workbench.tsx` + `.comic-bench-*`），栏内面板仍是同一个 `TextLayerPanel` / `BrushMarksPanel` / `PersonField` 等。
- 数据契约不变：全部是内存态，产物仍是本地下载的 PNG，不新增 IPC、不写 `data/`。

## 自由拼接与普通模式解耦、圆形头像裁剪（2026-12-25）

- **共用同一份图片，基础排版与自由拼接不分两套（2026-12-25，取代早先的双图层方案）**：`ComicCardView` 只有 `pictures` / `setPictures` 一份图层，`freeLayout` 只是渲染与交互开关而不切数据；开关自由拼接时同一批图直接带过去，导入 / 历史点图 / 拖动 / 裁剪 / 移除 / 顺序都改在同一份 `pictures` 上。`freeIndex`、`freeCanvasSize`、`snapPictures` 仍只属于自由拼接；`scene.ts#pictureRects` 在 `freeLayout` 下按每张图的 `transform` 自由摆放，基础排版忽略 `transform` 而按 `fit / scale / offsetX / overlay / 拼接方向` 重排，因此自由拼接调好的位置 / 大小 / 旋转不会污染基础排版。渲染与交互仍复用原有 `scene.ts` / `paint.ts` / `CanvasStage.tsx` / `render.ts`，没有第二套几何或绘制链路；切换开关时清掉 `cropTarget` 避免裁剪落在不匹配的排版下。
- **图层列表统一放左栏，普通多图才显示（2026-12-25 去重）**：`PictureLayoutPanel.tsx` 与右栏 `free-layout` 页签已删除，不再有左右两套图片列表。左栏「已选图片」在自由拼接开启时三模板通用，显示每层缩略图、拖动 / 上下移顺序、裁剪、移除与「中心 X / 中心 Y / 宽度 / 高度 / 旋转 °」五个 `NumberInput`；变换初值来自 `pictureRects(activeScene, sizes)` + `transformFromBox`，写回 `transformPicture`，与画布拖动同一份几何，选中态 `freeIndex` 与 `CanvasStage#selectedPictureIndex` 双向同步。普通模式下左栏仅在多图（≥2 张，漫画卡 / 图片工具）时出现，单张收起（单张裁剪走右栏「画面」）。原右栏自由拼接页签里的图片工具「画布宽 / 画布高 / 恢复原图尺寸」迁入「画面」页签「图片调整」；漫画卡框高沿用「图片显示高度」滑杆，不另加一份。

- **头像拖入 / 上传 / 替换统一走圆形自由裁剪**：`PersonField#avatarButton` 除本地 `Files` 外也接收 `COMIC_HISTORY_MIME`（新增 `onHistoryFile`），预览里的 `.comic-avatar-drop`、评论头像、评论编辑条、两处生成历史选头像都汇到 `ComicCardView#openAvatarCrop`；唯一裁剪弹窗 `ImageCropDialog` 增加 `circular` / `defaultRatio`，圆形模式锁 1:1、`CropStage` 显示圆形取景框（`.image-crop-box.is-circular`），确认时复用 `usePictureEditor#applyCrop({ src }, rect)` 烘焙成方形头像（不新增渲染实现），预览 `border-radius: 50%` 与导出 `render.ts#avatar` 的 `ctx.arc` 再按圆形裁切。

## 漫画动态卡片：标题正文只在卡片上编辑（2026-12-25）

`ComicCardView` 的漫画卡预览 `.comic-caption` 里，标题 `<strong>` 与正文 `<p>` 由「双击进入 `startInline`」改为**单击直接编辑**（仍共用 `inlineEdit` / `commitEdit`：标题 Enter、正文 Ctrl/⌘+Enter 或失焦存回，Esc 丢弃）。标题或正文清空时显示「点击添加标题 / 点击添加正文」占位，保证不再依赖右栏也能重新写回；占位只在预览 DOM，不进 `card` 数据与导出。右栏「内容」页签移除「动态内容」的标题 / 正文输入框，正文 `||…||` 纸面马赛克说明挪到「打码」页签；发布者、点赞者、收藏 / 点赞数量仍留在「内容」页签。

## 导出版本：一次勾选多版本并批量导出（2026-12-29）

右栏底部导出区（`.comic-export-versions`）把原来的「导出排除」两项复选升级为「导出版本」四个复选：`码+文字`（默认）、`无文字`（排除图片文字图层）、`无码`（排除涂抹打码与正文 `||…||`）、`全无`（两者都排除），可多选，三模板统一；只影响本次导出的渲染，编辑区里的文字与打码仍保留。勾选状态存 `localStorage['image-tool-export-versions']`（清空时不持久化，下次回默认）。

- **唯一实现在 `render.ts`**：`ExportExclude` + `filterExportData` 把 `textLayers` / `marks` 置空，三个导出函数 `renderComicCard` / `renderTextCard` / `renderImageScene` 都接第三参 `exclude`；四个版本只是 `exportVersions` 的四种组合。`ComicCardView#renderExportImage` 是唯一渲染入口，`openPreview`（三模板）与漫画卡 `exportBatch` 共用同一过滤口径。
- **「无码」同时让正文 `||…||` 露出原文**：三个导出函数内共 5 处 `paperMosaic`（漫画卡标题/正文/评论、文字卡正文）以 `if (!exclude?.marks)` 门控；`plainText` 排版本就去掉 `||` 标记、只决定盖码位置，故不盖即显示原文。
- **预览与保存（一次操作）**：`openPreview` 按选中版本顺序逐张渲染成 `ExportPreviewItem[]`；预览弹窗多版本时顶部 `.comic-export-tabs` 切换要看哪一版，底部按钮「保存全部（N 张 PNG）」/「保存 PNG」。保存不再逐张触发浏览器下载（那样每个文件都会弹一次系统保存窗口），改走主进程两个 IPC：`comic:export-start` 只弹**一次**系统框（单张 → 另存为文件；多张 → 选文件夹，并在有同名文件时确认覆盖），`comic:export-write` 由渲染层逐张写出；整组成功后序号加一并收起预览，取消不计数。漫画卡「批量合成」共用同一条 `pickExportTarget` / `writeExportFile` 链路（先按全部文件名选一次文件夹，再逐张渲染写出），不再连弹多个保存窗口、也不把整批 PNG 同时堆在内存里。
- **命名**：`exportVersionFileName`：只勾 `码+文字` 时沿用 `名称-序号.png`；勾了其它版本或多选时在序号后加 `-版本`（`名称-011-无文字.png`、`名称-011-全无.png`），同组多版本共用同一序号。漫画卡「批量合成」每张图按选中版本集各导一张、同一张图共用序号、下一张序号加一。
- **覆盖范围**：只排除图片上的文字图层与涂抹打码；漫画卡/文字卡的发布者名、标题、正文、评论、点赞名单与直播外观照常导出。`sendTo`（图片工具传到卡片）属编辑态传递，不走排除参数。

## 非「画面」页签锁定图片层（2026-12-29）

右栏只有「画面」页签是操作图片本身的（拖动 / 缩放 / 旋转 / 滚轮缩放）；切到「文字」「打码」「内容」「直播」「模板」时画面层锁定，避免做文字或打码时误拖图片。`ComicWorkbench` 增加 `onTabChange` 上报当前生效页签，`ComicCardView#pictureLocked = benchTab !== 'picture'` 传给三处 `CanvasStage` 的 `lockPictures` 并禁用工具栏 `ScaleStepper`。`CanvasStage` 锁定态下：不画图片选中把手、不进入图片拖 / 缩 / 转与旧 `scale-image` / `move-image` 分支、滚轮不缩放图片，点空白只取消文字选中（不选图）；文字图层的选中 / 拖动 / 缩放 / 旋转 / 原位编辑与打码涂抹照常。中键平移、Ctrl+滚轮视图缩放仍可用（只改查看不改 Scene）。

## 图片工具：画布四边拖动吸附与「贴合内容」（2026-12-29）

图片工具画布不再是纯数字输入：画布上下左右四条边各有一条 `.canvas-resize-handle` 把手（`.is-top / .is-right / .is-bottom / .is-left`），上下边拖动收放画布高、左右边拖动收放画布宽，靠近图层 / 内容对应边界自动吸附；右栏「画布」显示「内容底边 N px · 右边 N px」，提供「贴合内容底部」「贴合内容右边」「贴合内容边界」（四边一次收紧到内容外接框）。解决的是「裁完几张图后不知道拼起来多高 / 右边留一大段空白」的问题（拖到内容边界附近会吸住，双击某条边把手等同贴合这一边）。

- **几何唯一**：`picture-transform.ts#pictureBounds(transform, w, h)` 算含旋转的外接矩形（之前 `pictureRects` 在 freeLayout 下只算未旋转框）；`ComicCardView#canvasContentEdges` 汇总各层可见图片的外接框与内容四边（`left / top / right / bottom` + 每边吸附目标），四边拖动吸附、三个贴合按钮、读数共用这一份。
- **拖动不重排画板**：`.image-stage` 的宽高比跟着画布尺寸走，改画布中途会触发整个画板重排；因此拖动只更新 `canvasResize`（压暗将被裁掉的区域 + 吸附读数 `.canvas-resize-guide`，左右边用 `.is-v` 竖向导引），松手才调 `changeCanvasSize` 一次写入。把手位置由 `canvasProjection` 按 `.image-stage` 实测尺寸与 `StageView` 换算（缩放 / 平移视图下也贴真实画布边界），吸附阈值 9 CSS px；打码涂抹时隐藏把手避免抢指针。
- **拖左 / 上边时内容原地不动**：`canvasResize` 携带画布原点位移 `dx / dy`（拖左边 = 新原点在旧坐标的 `dx`）；`changeCanvasSize(next, shift)` 把各层图片框、文字图层与打码点位从旧画布像素减去位移后换算到新画布百分比，导出与预览共用同一份坐标，裁掉左边 / 上边空白时内容不会跟着跳。画布尺寸范围 `CANVAS_MIN 64` / `CANVAS_MAX 16384`（宽高输入与四边拖动共用）。

## 直播外观（图片创作可选覆层）

用户 2026-12-17 要求「图片创作加一个直播模式」并给出渲染模板（见 `prototypes/` 同款样式）：给画面套上一层可选的直播间截图外观，预览与导出同一套，关掉即恢复原样；不接真实直播、不联网、不调 AI、不做动画 / 视频导出。模板里没有「正在生成预览 / 第 N 步」底部进度条（那是生图过程中的截图），**不要加回**。

- **数据（只在内存）**：`scene.ts#LiveOverlay = { enabled, channel, viewers, deco, danmaku, emoji }`（`danmaku` 是用户输入的弹幕原文，一行一条）；`Scene.live?: LiveOverlay | null`，`ComicCardData` / `TextCardImageData` 同名字段，`cardScene` / `textCardScene` 原样透传，`renderImageDoc` / `renderImageScene` 末尾新增可选 `live` 参数。不落盘、不改 IPC 与历史数据。
- **弹幕解析**：`scene.ts#parseLiveDanmaku(source)`——一行一条，行首 `[舰长]` / `【舰长】` 是标签，冒号（`:` / `：`）前 ≤16 字且无空格是昵称，其余是正文；纯文本也可以。越靠后越新，从最新往回取、放不下就停（最多 8 条），旧弹幕按距最新远近淡出（0/1 条 → 1，第 3 新 → 0.8，更旧 → 0.52）。
- **几何（纯函数）**：`scene.ts#liveLayout(ctx, scene)` 按画布短边 `k = min(width, height) / 420` 等比算出全部落位（模板 px 值按 420 宽写）——四角白色取景框（内缩 9k、臂长 12k、线宽 1.5k）、左上徽标（左侧青绿竖条 + 红点 + 频道名 + 观看数胶囊）、右上装饰字、左下弹幕流（单行圆角条：标签 / 昵称 / 正文，超宽截断加省略号；宽画布 `width / height > 1.35` 时列表最大宽从 72% 收到 55%）、右下红心按钮与 5 颗上升的红心 / 表情粒子（模板 44×110 设计框的落位与旋转角）。字体栈 `LIVE_FONT_MONO / LIVE_FONT_SANS / LIVE_FONT_EMOJI` 与 `paint.ts` 共用一份（量宽与绘制必须同一套字体）。
- **绘制（唯一入口）**：`paint.ts#paintLive` 在 `paintScene` 内、打码之后、预览选中把手之前画直播层：上下暗角渐变 → 取景框 → 徽标 / 装饰字 → 弹幕流 → 红心轨迹（`ctx.letterSpacing` 只给右上装饰字）。因此预览（`CanvasStage`）与导出（`renderComicCard` / `renderTextCard` / `renderImageDoc` / `renderImageScene`）天然一致。`roundedPath` 不调用 `beginPath`，每处填充前必须先 `ctx.beginPath()`。
- **让位与取代**：漫画卡开启直播外观时，预览 DOM `.comic-publisher` 不渲染、`renderComicCard` 跳过发布者（让位给左上徽标）；**评论区由弹幕取代**——预览 `.comic-comment-float` / `.comic-comment-links` 不渲染，`layoutComicCard` 不再排评论（卡片高度与导出同步收掉）。
- **状态与面板（唯一一份）**：`components/comic/LiveOverlay.tsx`——`useLiveOverlay()`（`live` / `patch`；默认频道 `RIVE`、观看数 `1.2w`、装饰字 `RICC // LIVE`、表情 `✨`、弹幕 4 条模板示例）+ `LiveOverlayPanel`（开关、频道名、观看数、右上角装饰、弹幕多行输入、红心旁表情）。三个工具右栏各有一个「直播」页签（漫画卡 / 文字卡在「打码」与「内容」之间，图片工具在「打码」之后）。
- **边界**：弹幕与表情全部由用户输入，本地数据，不联网；图片工具「用作漫画主图 / 用作文字卡片配图」仍只传干净画面（`sendTo` 不传 `live`），卡片里可各自再开。

## 图片编辑的长期方向（在画面上直接操作）

用户在 2026-12-15 明确把「像 Compositor / PhotoCraft 那样直接对着画面编辑」定为优化方向（REQUIREMENTS.md#REQ-008），以后继续优化图片编辑时按这个收敛，避免再做出只在侧栏改数值的阉割版。

- **目标形态**：双击画面上的文字就地编辑（输入框叠在文字原位置，字形随图层），选中文字可复制图层、拖四角自由缩放、绕锚点旋转；选中图片可拖画框四角自由缩放、拖图移动；画布视图可缩放平移。**已落地**（见上节「图片创作三工具统一」）。更远的多图层选中 / 编组 / 滤镜按确认逐步加。
- **渲染边界不变**：预览与导出仍只走 `paint.ts#paintScene` 这一条入口。原位编辑框是覆盖在 canvas 上的临时 DOM：编辑期给 `paintScene` 传 `hiddenTextId` 隐藏该段 canvas 字形（气泡、选中框照常），导出不传、成品图完整。不在 canvas 里造第二套文本排版或坐标换算。
- **状态归属**：`editingId` 与文字数据在宿主的 `useTextLayers`（`TextLayers.tsx`），`CanvasStage` 只做命中、定位与把编辑结果交回；复制图层走 `useTextLayers#duplicate`，新 id、不改原图层。画布视图 `StageView` 由宿主持有（`useStageView`），只影响预览。
- **为什么不引开源 PS**：Compositor / PhotoCraft 是独立应用（Swift 原生 macOS / Rust 原生 + WASM，均开源），语言栈与 Electron + React 不同、不是可 import 的模块；硬嵌会推翻上面那条唯一渲染链路。只参考其工作流，不嵌入、不照搬代码。
- **一处实现、三处可用**：编辑与复制能力落在共享的 `CanvasStage`、`TextLayers.tsx#useTextLayers / TextLayerPanel`、`StageView.tsx`、`PictureControls.tsx`，漫画卡、图片工具、文字卡片同时受益，不分成两套。

## 图片区渲染：Scene（纯几何）+ paintScene（唯一绘制入口）

漫画卡的图片框、文字卡片的配图、图片工具的取景窗，原来是三种成像方式（DOM `object-fit` + `transform`、拼接 `<img>` 条、canvas 导出），预览与导出各写一遍，打码也各有各的假图样。现在统一成三层，横向覆盖这三处：

| 层 | 文件 | 职责 | 明确不做 |
| --- | --- | --- | --- |
| 数据 | `components/comic/scene.ts` | `Scene = { width, height, pictures, texts, marks, fit, scale, x, y, gap }`；`pictureRects` / `measureTextRect` / `textFrames` / `hitTest(frames, point)` / `panPicture` / `normalizeDegrees` / `textHandles` / `imageHandles` 全是纯函数 | 不碰 DOM、React、指针、图片解码 |
| 绘制 | `components/comic/paint.ts` | `paintScene(ctx, scene, images, options)`：底色 → 图 → 底部渐隐（`fadeBottom`）→ 字（含旋转与气泡）或打码 → 选中框 / 把手，返回 `{ frames, rects }` | 不读 React state、不认识卡片字段 |
| 交互 | `components/comic/CanvasStage.tsx` | 按 `dpr` 设 canvas 像素、调 `paintScene`、用返回的 `frames / rects` 做命中、拖动、四角缩放、旋转与画布视图变换 | 不自己算排版、不写第二套坐标换算 |

- **预览与导出共用同一套绘制函数**：预览 `CanvasStage` 1:1 调 `paintScene`；导出 `render.ts#renderComicCard` 建同一个 `cardScene(data)`，按 `multiplier` 倍数画进 frameCanvas 再贴回；`renderTextCard` 用 `textCardScene(data)` 画配图，`renderImageDoc` 画图片工具的画面 + 文字图层 + 打码。像素差只来自倍数，不来自两套代码。
- **坐标只有一套**：Scene 用「画布坐标」（漫画卡 = `568 × comicFrameHeight(frameH)`；文字卡片配图 = `556 × 372`；图片工具 = 当前画面（裁过就是新图）的原图像素）。文字位置存百分比（相对画布），换画布尺寸、换 dpr 都不漂。
- **绘制即布局**：`paintScene` 顺带返回每个文字框，交互层直接拿它做命中检测与选中框；排版只在 `scene.ts` 算一次，没有再写一份「量字宽」。
- **React 的职责不变**：卡片字段、面板、文字输入、就地编辑、上传、下载仍在 React 里；canvas 只是这块图片区的显示层。
- **底部渐隐属于绘制，不属于 CSS**：漫画卡图片区底部往上渐隐到白（120 设计像素，`render.ts#FRAME_FADE_H`）由 `paintScene` 的 `fadeBottom` 画在「图之后、字与涂抹之前」，预览 `CanvasStage` 与导出 `renderComicCard` 传同一个值。之前它是 `.comic-image-wrap::before`，只在 DOM 上成立，导出图因此没有这层过渡；不要再往图片区加「导出看不见」的 CSS 装饰。
- **为什么现在不用 Konva**：交互已有「文字拖动 + 四角缩放 + 旋转 + 图片拖动 + 画框四角缩放 + 画布视图缩放」，但命中与变换仍是 `scene.ts` 里一组纯函数（`textFrames / hitTest / panPicture / normalizeDegrees`）加 `CanvasStage` 一个指针状态机，与绘制同源，比引入一层事务状态更小。真需要多图层选中、分组、滤镜时再评估——`CanvasStage` 是唯一要改的边界。

## 马赛克是可复用的图像效果（`mosaic.ts`）

`components/comic/mosaic.ts` 只做一件事：把矩形变成马赛克。谁需要谁调，组件里不再有固定图样。

- **两种取样源，物理不同但都是「块」**：
  - `pixelate(ctx, rect, cell)` —— **照片上的打码**。把矩形内**已经画在该 canvas 上**的像素缩到「列数 × 行数」的小 canvas（`imageSmoothingEnabled = true` 即每格取平均色），再用 `imageSmoothingEnabled = false` 硬边放大回去。与微信 / PS 的像素化同源，块色就是底图本身。
  - `paperMosaic(ctx, rects, cell)` —— **白纸上的字**（标题 / 正文 / 评论 / 文字卡片正文）。纸面没有像素可采（像素化等于白块），改用近黑块 `PAPER_TONES` 遮挡（「口口」式涂黑，五档 8~31 的亮度差让格子边界看得见，纯 `#000` 会退化成一条黑条），`toneAt(row, col)` 固定 hash 保证预览与导出同色，起点对齐格网（`Math.floor(x/unit)*unit`）避免半格错位。
  - `mosaic(ctx, rect, source, cell)` 是两者统一入口（`source: 'image' | 'paper'`）。
- **格子大小只有一个来源**：照片 10px（`MOSAIC_CELL`）；白纸按字号 `paperCell(fontSize) = clamp(round(fontSize/3), 3, 8)`（15→5、18→6、12→4）。`render.ts#mosaicStyle` 用它生成 DOM 预演的 `background-size`，导出用它算 canvas 格子，两边同值。
- **打码不改排版**：`SceneText.censor` 只决定「画字还是盖块」，`measureTextRect` 仍按不画字时的占位算框——打码前后位置一致，选中框不会跳。
- 反例（已删除，不要再写回来）：把六个品牌褐灰做成 24px 平铺 `data:` SVG 贴在元素背景上——与底图像素无关、格子过细且重复可见，那正是原来那个「假马赛克」。

## 点赞圆标：一条路径两处用

点赞按钮有两态（未点赞＝灰描边圆 +「点赞」；已点赞＝青实心圆 +「名字 点赞了此帖」）。圆里的图形按参考图逐像素描摹 1:1 复刻，存成 `render.ts#LIKE_GLYPH_PATH`：100×100 归一坐标（圆心 `(50,50)`、直径 100），一条 `d` 里三个环——主体（粗圆环 + 左下斜把手 + 右侧短横）、圆环内的水滴形孔、右上角小圆点，`evenodd` 填充自动镂空。

- **预览与导出同源**：预览 `LikeGlyph.tsx` 用 `<path d>`，导出 `drawLikeGlyph` 用 `Path2D(d)` + `ctx.fill(path, 'evenodd')`；两者的缩放方框都是「圆的外接方框」（漫画卡 46 / 文字卡片 36），路径自带留白，不再各算一次图形尺寸。
- **颜色也共用常量**：`LIKE_ACTIVE_COLOR = #29ddd7`、`LIKE_IDLE_COLOR = #9c9c9c`，`comic.css` 两处圆标的 `color` / `background` / `box-shadow` 与 canvas 的 `fillStyle` / `strokeStyle` 对齐；描边仍是 2px。
- 不改 `likedBy` 数据契约、不新增依赖：原来的 `userGlyph`（手画实心头 + 肩）与预览的 lucide `UserRound` 一起删掉，避免「预览一套、导出一套」。

## 卡片的裁剪入口（与图片工具同一份裁剪舞台）

漫画动态卡片与文字卡片也要裁剪，但卡片的画布是**固定版式的窗口**（568×框高 / 556×372），在窗口里塞一个裁剪框会和「缩放 + 水平/垂直位置」抢同一块指针，所以裁剪单独开在弹窗里做。

- **裁剪交互只有一份**：`components/comic/CropStage.tsx`。容器 + 一张 `object-fit: contain` 的图 + 裁剪框（压暗、三分线、八个把手），拖动的位移除以实测显示缩放后交给 `lib/image-edit.ts` 的纯函数；它不持有裁剪状态，也不认识调用方。三处工具（漫画卡片、文字卡片、图片工具）的裁剪都只通过 `ImageCropDialog` 使用它，不再有内嵌裁剪模式。
- **卡片图片是「画面 + 出身」**：`render.ts#ComicPicture = { src, original?, crop? }`。`src` 就是画到卡片上的那张画面；裁剪确认时用 `renderImageDoc` 按原图裁出一张新画面存进 `src`，原图留在 `original`、矩形留在 `crop`——所以「撤销裁剪」能回整张，再打开弹窗还停在原来的框上继续改。图片工具同样把 `ComicPicture` 交给 `usePictureEditor`，裁剪 / 撤销裁剪走同一对纯函数 `applyCrop` / `undoCrop`（文字与打码在画幅变化时另外重映射）。
- **为什么不把 `crop` 直接喂给卡片渲染**：卡片的 `src` 是「已经裁好的那一张画面」，`crop` 只记出身。Scene 里的 `crop` 语义是「画布就是取景窗口」（只有 `renderImageDoc(base, rect, …)` 烘焙裁剪时该传：src 是原图、画布 = 窗口像素、平移 `-crop.x/-crop.y` 后 1:1 映射）。卡片若也带 `crop`，画面会被整体推偏，而且 适配 / 缩放 / 位移 / 多图拼接 全被跳过。这条分界写在 `render.ts#cardScene`（只传 `src`），并由 `verify:segments` 的「卡片画面已裁好」断言守住。
- **图片工具原位裁剪：画布不变、画面不拉伸（2026-12-25）**：以前裁剪把选区烘焙成 `crop.w × crop.h` 的新 `src`，图片工具画布从 `sizes` 派生，因此画布跟着变小、文字 / 打码 / 自由拼接的百分比坐标一并重映射。现在 `usePictureEditor#applyCrop` 增加 `keepOrigin`（仅 `ComicCardView#applyCropAt` 在 `tool === 'image'` 时传），`renderImageDoc` 末尾新增同名参数：输出仍是**原图自然尺寸**，先把绘制裁到 `crop` 框内再以 `background: 'transparent'` 调 `paintScene`，于是框内画面保持原位原比例、框外透明，画布尺寸和图层几何完全不变（多图拼接与自由拼接的各层 `sizes` 也不变）。裁剪 / 撤销裁剪不再重置 `imageScale` / `imagePos`，文字与打码无需重映射；漫画卡与文字卡仍走 `keepOrigin = false`，裁成选区尺寸后在固定图框里等比 cover，同样不拉伸。
- **入口位置**：漫画卡片在「图片调整」标题右侧（单图）与缩略图列表每一行（多图按张裁，拼接顺序与位移不受影响）；文字卡片与图片工具都在「图片调整」区块的「裁剪配图 / 裁剪画面」按钮（可随「撤销裁剪」）。`ImageCropDialog` 只有一份，三处共用。
- 裁剪不替代图片调整：`适配方式 / 缩放 / 水平与垂直位置 / 框高` 仍作用在裁剪后的画面上，「填满裁切」会把它放大填满图框（提示里已写明，想要完整画面切到「完整显示」）。

## 提示词联想的来源

`src/lib/tag-suggest.ts` 只做纯计算，`src/components/ui/TagSuggestTextarea.tsx` 只做取值与渲染，两个来源合并成一条候选列表：

- **词库**（始终开）：命中 `groups` 里的词条，带分组前缀/后缀与权重，排在前面；
- **词典**（`settings.json#dictSuggest` 开关，默认开）：停止输入 180ms 后查一次离线 Danbooru 词典（`dict:search`），中文一两个字即触发、英文至少两个字符；查询用世代号丢弃过期响应，不做轮询。

关掉开关后输入过程完全不碰词典索引，只留自己的词库。词典页（`DictView` / `DictPanel`）仍保留检索、建组与词典维护（下载/导入/翻译设置），但不再是插入词条的唯一入口。

## 提示词右键加权

在提示词分段框里选中若干词条，右键 → 「加权选中词」→ 0.1 ~ 2.0（步长 0.1，共 20 档），或「取消权重」（回到 1）。

- **语法只有一个来源**：`lib/format.ts#parseTagWeight` 认 `1.2::tag::`（本应用输出）与 `(tag:1.2)`（外部粘贴），`formatTagWeight` 负责写回；`splitPromptTags`、`reweightSelection`、右键菜单都走这对函数，不再各写一份正则。`artist-draw.ts` 的抽卡解析保有自己的 0~10 生成语义，属于另一条链路，不在这里合并。
- **只动词条**：`reweightSelection` 按逗号/换行切开，逐条套权重，缩进、空格、分隔符原样保留；权重 1 等于取消，词条回到裸文本；越界值钳到 [-10, 10]（与 `domain.ts#clampWeight` 同规则）。
- **不改选区**：改写后保持同一段被选中，方便连着调档位。菜单本身由 `components/ui/InputContextMenu.tsx` 生成，只对带 `data-prompt-selection="1"` 的可写输入框出现。
- **二级菜单是一层通用能力**：`MenuItem.children`（可选）让 `ContextMenu` 展开子菜单，子菜单与父菜单共用 `.ctx-menu` 皮肤。坐标不用 CSS 的 `left:100%`（会以父项内容盒为基准、压在主菜单上），而是取父项实测矩形后用 `position: fixed` 定位：右侧放不下翻到左侧，上下夹回视口。其它右键菜单不受影响，需要时直接加 `children` 即可。

## 提示词中文对照（唯一词条对照视图，2026-12-25 并入词条清单）

原先「词条清单」（`PromptTagList`，段头「N 词条」展开的 chips：跳定位 / 改权重 / 去重 / 删除 / 拖动）与右侧「中文对照」（`PromptZhView`）是两套派生视图；现合并为一套：只保留右侧「中文对照」，词条清单组件与样式（`.ptags*`）已删除，段头「N 词条」只报数、不可展开。

- **样式沿用翻译浮层**：一个词条一块，上中文（`--accent-2`）、下英文（muted mono），权重 chip 在右，复用 `.xlate-lines` / `.xline xline-zh|xline-en` / `.xlate-weight`（`styles/ui.css`）；只读展示，不改提示词。
- **分段作用域**：点段头翻译图标（Languages）打开右侧中文对照并传 `zhScope = 段 id`，面板只展示并只翻译这一段；面板头部「全部」或工具栏「中文对照」开关切回整篇。关闭时同时清空作用域。`PromptSegments` 在作用域所指分段不存在时退回整篇。
- **左侧选区实时驱动（2026-12-29）**：`TagSuggestTextarea` 新增 `onSelectRange(start,end)`（`onSelect` 时连同 `selectionStart/End` 一并上报）；`PromptSegments#reportZhSelection` 在 `showZh` 时把非空选区包成 `{ kind: 'selection', segmentId, field, from, to }` 经 `onZhSelection` 上抛；`GenParams` 存 `zhSelection`，**有效作用域 = `zhSelection ?? zhScope`**：在左侧提示词框里选中一部分，右侧只显示与选区相交的词条（半词自动纳整条，仍走 `parseTranslateRows` 过滤），取消选中即 `onZhSelection(null)` 回到整篇 / 原固定作用域。固定作用域动作（段头翻译、右键翻译选中、切正/负面、开/关面板、「全部」按钮 `clearZh`）都会清空 `zhSelection`，下一次选区才重新覆盖。右侧「定位」程序化选中左侧词条时 `PromptSegments#locateAt` 200ms 内忽略 select 事件，不会把右侧反过来缩成一个词条。不新增 IPC、不改翻译缓存与写回链路。
- **翻译与定位**：`lib/translate.ts#parseTranslateRows` 拆行；`fillTranslations` 离线词典优先、缺的走 Google，结果进模块级缓存；面板只对当前作用域内缺失词条发请求。搜索按中文/英文过滤；点词条 `onLocate` 跳回左侧 textarea 对应英文词条，经 `PromptSegments#locateFromZh` 展开折叠段并选中。
- **归组与编辑的旧实现**：`format.ts#groupPromptTags` 仍被 `GenView` 等处复用；`reweightTag` / `dedupeTag` / `removeTag` / `movePromptTagGroup` 随词条清单下线后暂无界面调用方，保留为 lib 工具（右键加权与提示词解析仍共用 `mapPromptTags` 切分）。
- **右键翻译浮层保留**：`ui/TranslateCard` 仍由 `InputContextMenu`（右键「翻译选中内容 / 翻译这一段」）使用，是上面两行样式的来源；段头翻译按钮不再打开浮层。
- **草稿优先（含空串）**：`PromptZhView#zhOf/enOf` 只要有草稿就返回草稿值（即使为空串），没有草稿才回退 `cachedZh` / 原文；不能用 `||` 兜底，否则在右侧把中文或英文删到空会被缓存译文/原文顶回来（表现为「删掉后自动恢复全部」）。空白草稿失焦/600ms 不触发重翻（`blurCell` 见空源直接返回），「应用」跳过英文为空的词条。
- **守住「不吞词条」**：`verify:segments` 仍断言归组顺序、计数、位置、权重保留；如无 `PromptTagList`，`verify-ptags.cjs` 已不再适用。

### 提示词区域的功能整合（2026-12）

同一件事只留一个入口：

| 原来 | 现在 | 理由 |
| --- | --- | --- |
| 段头「N 词条」展开词条清单，另开右侧「中文对照」 | 词条清单并入右侧「中文对照」，段头计数只报数 | 同一份派生视图只留一个出口（2026-12-25）；点段头翻译按钮只看该段 |
| 段头只显示「N 词条」，另需要入口看清单 | 「N 词条」本身是清单开关 | 一个位置既报数又展开，不再多加一个按钮 |
| 「从词库选」是文字按钮，锁/存库/拆分是图标按钮 | 取词并入工具簇（Library 图标） | 同一层级的动作只用一种控件形态 |
| 段头另有「存入词库」图标 | 收进词库选择器页脚（「把这一段存进词库…」） | 取词与存词是同一件事的两个方向，放在同一个抽屉里；段头少一个图标 |
| 页脚「全部收起」「全部展开」两个互斥按钮 | 一个切换按钮 | 两个按钮永远只有一个是可用的 |
| 「下载离线词库」挂在「NAI 角色提示词」标题上 | 挪到「词典联想」旁 | 它属于词典维护，与角色提示词无关 |
| 预设只有「选中即应用」的下拉（看着像在挑名字，没有应用动作） | 下拉只管选择，另加「应用」按钮（2026-12-12） | 应用会重排段数与段名，得是一个看得见的动作；选中即应用看不出有没有生效 |
| 段头同时有拖动排序和 ↑ / ↓ 上移下移按钮 | 排序挪到顶部 `.pseg-navigation` 标签条左右拖；段头删除旁是「并入上一段 / 并入下一段」 | 上下移和拖动做的是同一件事；段头不再放拖动手柄，标签条按住左右拖 = 浏览器标签式排序（`useRowDrag` 支持 `threshold` + `axis: x`，点击仍是回到该段；2026-12-21） |

### 提示词区域的功能整合（2026-12）

同一件事只留一个入口：

| 原来 | 现在 | 理由 |
| --- | --- | --- |
| 段头只显示「N 词条」，另需要入口看清单 | 「N 词条」本身是清单开关 | 一个位置既报数又展开，不再多加一个按钮 |
| 「从词库选」是文字按钮，锁/存库/拆分是图标按钮 | 取词并入工具簇（Library 图标） | 同一层级的动作只用一种控件形态 |
| 段头另有「存入词库」图标 | 收进词库选择器页脚（「把这一段存进词库…」） | 取词与存词是同一件事的两个方向，放在同一个抽屉里；段头少一个图标 |
| 页脚「全部收起」「全部展开」两个互斥按钮 | 一个切换按钮 | 两个按钮永远只有一个是可用的 |
| 「下载离线词库」挂在「NAI 角色提示词」标题上 | 挪到「词典联想」旁 | 它属于词典维护，与角色提示词无关 |
| 预设只有「选中即应用」的下拉（看着像在挑名字，没有应用动作） | 下拉只管选择，另加「应用」按钮（2026-12-12） | 应用会重排段数与段名，得是一个看得见的动作；选中即应用看不出有没有生效 |
| 段头同时有拖动排序和 ↑ / ↓ 上移下移按钮 | 排序挪到顶部 `.pseg-navigation` 标签条左右拖；段头删除旁是「并入上一段 / 并入下一段」 | 上下移和拖动做的是同一件事；段头不再放拖动手柄，标签条按住左右拖 = 浏览器标签式排序（`useRowDrag` 支持 `threshold` + `axis: x`，点击仍是回到该段；2026-12-21） |

分段预设的语义与状态契约（`PromptSegments` + `GenView#applyPreset` + `lib/format.ts#fillPresetSegments`）：

- 一个预设 = 一份分段快照：`{ id, name, segments[], negativeSegments? }`。**应用时只取结构**（段数、每段名字、`group`、`enabled` / `locked` 标记），预设里存的文字不再回填——否则用「规范 7 段」这种空骨架预设一键就会把当前正文清空。
- 应用规则（`fillPresetSegments(preset, current)`）：现有文字按顺序一格一格放进预设的段里，**不丢内容**；现有分段比预设多时，多出来的段全部并进最后一格（`mergeSegmentText` 拼接，保序）；空段不占格子；灌进某一格的内容原本全是停用的，这一格就跟着停用（搁置的内容不会因为应用预设突然被发出去）。
- 老预设没有 `negativeSegments` 时不动当前负面；有就按同一规则把当前负面灌进负面预设的格子。
- 因为不覆盖内容，应用不再弹确认框；下拉只改选中态，「应用」按钮在没选中时禁用，应用完保留选中值（想再应用一次直接再点）。
- `onApplyPreset` 回传 `boolean`（是否真的应用）：预设已被删掉时返回 `false`，`PromptSegments` 保持当前内容与选中值不动。
- 段头工具簇（`pseg-tools`）只放图标按钮：翻译、取词、锁定、拆分、并入上一段、并入下一段、删除（排序改由顶部 `.pseg-navigation` 标签左右拖完成）。`format.mergeSegment(segments, id, direction, field)` 是合并唯一实现，复用 `mergeSegmentText` 拼正文并保持顺序；保留目标段（被并入的那一段）的 id / 段名 / 分组，任一侧停用则结果停用，任一侧锁定则结果锁定。删除按钮只清掉本段正文，不再隐式合并。
- 分段名与角色名共用 `components/ui/NameSuggest.tsx`（输入框 + 可搜索下拉，浮层沿用 `.ss-pop` / `--z-popover`）：分段名候选项汇总 `settings.json#segmentNamePresets`（显式存的名称预设，下拉里可存/删）、当前正/负面段名、已存分段预设里的段名与 `SEGMENT_TEMPLATES`；角色名候选来自 `charPromptPresets`，点选把整份预设（名称 / 正面 / 负面）带入该行。落盘上限：名称预设 100 条、单条 40 字，`format.normalizeNamePresets` 与主进程 `normalizeSegmentNamePresets` 同口径。

### 提示词翻译：右键浮窗 TranslateCard，点「应用」写回（2026-12；2026-12-17 恢复浮窗）

提示词框（`ui/TagSuggestTextarea.tsx`：生图分段与角色提示词共用）右键「翻译选中内容 / 翻译这一段」，由 `ui/InputContextMenu.tsx` 在右键位置打开 `ui/TranslateCard.tsx` 浮层（`--z-popover`，Esc / 点空白关闭，按实测尺寸夹回视口）。一行一个词条、上中文下英文，两行都可改；有选区翻选区、没选中翻整框，写回范围在触发时定死（选区或整框 `0..长度`），不随光标漂移。浮层里改好的文本点「应用」才写回原文（英文行逗号连接）。2026-12-17 曾改为输入框内原地双语行（`TranslateInline`），因用户反馈不好用且有 bug，按用户要求恢复浮窗并删除 `TranslateInline`。

- **拆行 / 写回**：只在 `lib/translate.ts#parseTranslateRows` / `fillTranslations` / `rowsToPrompt`，底层复用 `lib/format.ts#mapPromptTags` 与 `formatTagWeight`（同一套逗号 / 换行 / 权重语法）。每行保留 `artist:` 前缀、权重、前面原始分隔符的位置；写回时英文行（没译出时回落原词条）`artist:` 前缀与权重原样保留，原文该行前含换行则保留换行，其余分隔统一为 `, `（`PROMPT_TAG_SEPARATOR`）。重复项各自成行，不合并。
- **中文来源两级**：先 `api.dictLookup`（离线 Danbooru 词典），词典没覆盖的再走 `api.translateGoogle`（密钥在「词典 → Google 翻译设置」，落盘 `data/translation.json`）；单批上限 128 条，某批失败只记错误，已拿到译文照常留下；中译英失败时逐条用本地 en 词典兜底。纯英文提示词只补中文注释、不改写正文。
- **手改优先于自动重翻**：一格失焦触发另一侧重翻，但另一侧若已被手改就不再覆盖（`touchedRef` 按 `行下标:侧` 记）；同一格后发起的重翻覆盖先发起的，晚到的旧结果丢弃（`seqRef`）。点「应用」时先 `blur()` 聚焦格子（可能触发一次重翻）再等 `pendingRef` 里所有在飞重翻落地，最后按最新对照表写回。每次打开重新翻，翻译结果不进缓存。
- **中文标点规范化**：`lib/format.ts#normalizePromptPunctuation` 把中文 / 全角标点（，。、；：！？（）【】“”‘’～等）映射为英文半角标点，只做 1:1 字符替换（长度不变，失焦自动转换不改光标 / 选区偏移）。所有提示词输入框失焦自动规范化（`TagSuggestTextarea#onBlur`）；右键菜单另有「规范化标点（中文 → 英文）」一键处理选区或整框（已规范时置灰，`InputContextMenu`）；加权前也先规范化选中文本；从历史加载参数、词库 / 组合应用到生图的回填（`GenView` prefill）同样先规范化。全角字母数字不在映射表里、原样保留。

## 写入词库的目标分组：只有一个控件（2026-12）

「把词条存到哪个分组」原来有四种写法：`GenView` 的「目标目录 + 目标文件夹」两段下拉、`ArchiveDialog` 的两个原生 `<select>`、`ImportDialog` 的 `SearchSelect`、`LibraryView` 的 `TargetPicker` 弹层。同样的选择在不同弹层里长得不一样，而且两段下拉**不是真正的多级路径**（目录本身不可写、文件夹只有一层含义），三级目录只能靠「文件夹」那一格里的相对路径猜。

现在统一为 `components/library/GroupSelect.tsx`：

- 选项来自 `lib/domain.ts#groupTargets(groups, sections)`：只列**能直接挂词条**的分组（父分组与「整合串」不出现），带完整路径、父级提示与层级，先按目录顺序再按路径排序。
- 下拉用 `SearchSelect`：一行是分组名、第二行是父级路径，同名子分组（画师 / 2D vs 画师 / 油画）靠这一行区分；搜索匹配名字与路径。
- 表单弹层用它时只写 `type: 'group'`（`FormDialog#FormField`），不再自己拼 `select`。
- 需要子集时用 `filter`（导入按模式只列画师/非画师）、需要排除时用 `exclude`（移动不能移到自己）、「整合串」这种特例用 `extra` 补进来。
- `TargetPicker`（移动/复制弹层）选项同样来自 `groupTargets`，只是按列表铺开。
- 导入确认表每行也是它（`ImportDialog` 的 review 行）：那里只显示分组名会分不清同名子分组，所以哪怕列宽 160px 也用同一个控件。

`SearchSelect` 的浮层挂在 `document.body`（`position: fixed` + 打开时实测坐标，下面放不下就翻到上方），层级取 `--z-popover`：这样它放进滚动容器（导入确认表 `.review-list` 有 `overflow: auto`）或 transform 容器里都不会被裁掉。因此**不要**再给它加绝对定位的备用样式。

**禁止**再写「目标目录 + 目标文件夹」两级下拉，也不要为了某个弹层另拼一份 `categoryOptions` 选项。`dirOptions` / `descendantFolders` / `childFolders` 只是树形工具函数，不再用于选择写入目标。

## 生图页的词库入口：坞里一个「词库」项 + 每段一个按钮（2026-12）

生图页原来有五处词库入口：模块坞里的「词库」和「词典」两个窗口、每段的「从词库取词」和「存入词库」两个图标、右键「添加到词库」。收敛后：

| 原来 | 现在 |
| --- | --- |
| 坞里「词库」「词典」两个模块 | 坞里一个「词库」项，点它打开**词库小窗**（置顶浮窗，内部「词库 / 词典」两页签，见下节 `LibraryModule`）；画布上不再有词库窗口 |
| 段头取词（Library 图标）+ 存词（BookmarkPlus 图标） | 只留取词图标；「把这一段存进词库…」放在词库选择器页脚（同一个抽屉里取词与存词） |
| 右键「将选中内容添加到词库」 | 保留（上下文动作，不占版面） |

- **模块清单**：`CanvasModuleId` 只剩 8 个窗口模块，`library` 已删除；坞里的「词库」是 `CanvasWorkbench#onOpenQuickLibrary` 渲染的一个独立坞项（不是画布窗口、不可拖入画布），`GenView` 把它接到 `api.openQuickPalette()`。
- **旧布局**：`normalizeCanvas` 里 `output`/`gallery → preview` 的迁移保留；旧 `dict` / `library` 窗口按未知模块丢弃（词库改走浮窗，不再占画布），已保存的布局下次打开只剩有效窗口。`verify-canvas` 有对应用例。
- **页签 keep-alive**：`LibraryModule` 只切显隐、不卸载，词典首次访问才挂载（与壳层页签同一规则）；词库右键「在 Danbooru 标签词典中查找」只把 `DictIntent` 递进模块，由模块切到词典页，不再另开窗口。
- **存词只有一条路**：整段入库和选中入库都走 `GenView` 的两个 `FormDialog`（目标分组都是 `GroupSelect`），写库动作只有 `addEntriesToLibrary` / `lib.mutate` 两处。

## 词库小窗 = 词库本体（2026-12）

小窗不再是一套独立页面。原来它有 `quick/quick-palette.html` + `quick/quick-palette.js` + `electron/quick-preload.ts`，自己在 DOM 里排「分组 → 主题 → 词条」，自己走 `quick:groups-save` 写盘：同一份 `data/artist_group_tags.json` 有两条写入路径、两套功能集（小窗没有图片、变体、撤回，词库没有它的主题分组）。现已全部删除。

现在的形态：

| 旧 | 现在 |
| --- | --- |
| 独立的 `quick-palette.html` 页面 | 主进程 `loadFile(dist/index.html, { query: { quick: '1' } })`，渲染层 `src/main.tsx` 按参数分流到 `src/QuickApp.tsx` |
| `quick-preload.ts`（5 个方法）+ `quick:groups-save` | 与主窗同一份 `preload.ts`，写盘只有 `groups:save` |
| 自研主题分组、复制按钮 | `LibraryModule` → `LibraryView compact`：卡片、图片、右键菜单、编辑与主窗完全一致 |

- **小窗只补窗口自己的东西**：`QuickApp` 里只有置顶开关、导入弹窗、`Toast` / `ConfirmHost` / 输入框右键菜单；版式是 `.quick-shell` 一条置顶栏 + 整块 `.lib-module`，视图样式继续用 `.library-view.is-canvas`。禁止再往 `QuickApp` 里加第二套词条列表。
- **两个窗口共享一份数据**：主进程在 `groups:save` / `sections:save` 后 `broadcastLibrary(event.sender)` 推 `library:changed`，`store/library.tsx` 订阅后静默重读（发送方自己不会被推）。缺了这一步，两个窗口会各拿旧副本互相覆盖。
- **置顶按发起窗口算**：`window:topmost` 用 `BrowserWindow.fromWebContents(event.sender)`，主窗与小窗各设各的；不再有 `window:quick-topmost`。
- **入口只有一个**：生图页模块坞里的「词库」项。顶栏原来的「小窗」按钮、词库页里原来的「打开小窗」按钮都已删除（点开的就是同一个东西，再放第二个入口等于重复）。

- **窗口销毁后不可再碰旧引用**：`main.ts#createWindow` 在 `closed` 时把 `win` 置空（闭包 `if (win === current)` 防止误清新窗）；`app.on('second-instance')` 先判 `win && !win.isDestroyed()`，否则 `createWindow()`。旧的 `if (win) win.isMinimized()` 会在关窗后再启动时抛 `TypeError: Object has been destroyed`，被 `uncaughtException` 弹成「画师串管理器启动失败」（2026-12-25 修复，日志 `artist-manager-startup.log` 中两次同一堆栈）。

## 角色提示词：右侧抽拉抽屉（2026-12）

角色提示词不再占提示词栏的版面：入口是**提示词窗口标题栏上的小三角**（`GenView#charToggle`，`CanvasWorkbench#titleActions` 渲染在折叠/最小化之前；图生图工作台放在栏头）。三角朝右=抽屉关、朝下=抽屉开，模型上限超了在角上点一个朱砂点；提示词正文滚到哪儿都点得到，不必先滚回最上面。

- **数据还是那一份**：仍是 `params.charCaptions`（落盘 `data/generate/settings.json`）。模型能力、上限、已启用数只由 `components/gen/CharacterPrompts.tsx#characterPromptInfo` 算一次，三角的提示与抽屉页眉共用；增删改走同文件的 `characterPromptTools` 回写整份数组，不新建状态、不新建表结构。
- **入口只有一处**：`GenParams` 里原来那行 `.char-entry`（整宽按钮）已删，不要再往提示词表单顶部加第二个入口。
- **抽屉只有一处**：`GenView` 里的 `charPanel`（`.char-drawer`）。画布模式下作为 `CanvasWorkbench` 的 `rightPanel` 放进 `.cw-shell`（贴内缘、与画布区等高、不压工具条）；图生图工作台放进 `.gen-stage`（上下各让一个 `--gap-3`）。不要再往抽屉里套第二个可滚动容器，也不要把浮层放进 `.cw-world` 这类 transform 容器。
- **两个滚动区互不影响**：抽屉内容用 `.char-drawer-body{overflow:auto}`，画布里的提示词窗口用 `.cw-win-body{overflow:auto}`；工作台模式下提示词栏靠 `.text-bench / .img2img-bench { grid-template-rows: minmax(0,1fr) }` 锁成视口高度，靠 `.bench-prompts-body` 自己滚，整块工作台不再被内容撑长。
- **行为**：不开蒙层、不锁页面滚动、不抢焦点；Esc 与页眉 × 收起（弹窗开着时不抢 Esc，与组合抽屉同一套判断）；关着的抽屉 `visibility:hidden`，不留在 Tab 顺序里。
- **工作台模式暂停用**：`GenView#BENCH_ENABLED = false` —— 文生图固定走自由画布，工具条上的「工作台 / 画布」切换一并收起。恢复时改回 `true` 即可，三栏代码与抽屉容器都还在，不要另写一套。

## 历史与版本线：只有一个「加载参数」（2026-12）

历史卡右键原来有「对照并回填」（先开预览看差异、确认后再回填）和「以此版继续」（直接回填并接上版本线）两项，做的其实是同一件事，只差一次确认。现在合并为一个「加载参数」：

- **唯一实现**：`GenView#continueFrom(rec, imageIndex = 0)` = `backfill(rec, imageIndex)` + `setLineageParent(...)`。历史卡右键（`GenResult`）、版本线行内按钮（`VersionLine`）、看图窗右键（`ImagePreview#onLoadParams`）三处都调它，不再各挂一个回调（原来的 `onBackfill` / `onContinue` 双 prop 已删）。同一个词「加载参数」在任何位置都是同一个行为，不做「这里只回填、那里顺便接版本线」的分叉。
- **种子按「这张图」取**：`backfill(rec, imageIndex)` 读 `params.seeds[imageIndex]`。菜单必须把 `index` 一起传进来——旧 `continueFrom` 只传 `rec`，多图记录永远回填第一张的种子。
- **看差异的入口还在**：点卡片进预览（`showRecord` → `ImagePreview` 的差异条），差异条本身只读 + 逐词条加入（点某个词条只把这一条追加进目标段，见下一节）；要把右图整份参数搬过来，仍然是图片右键的「加载参数」。
- **「当前」跟着这一次加载走**：`continueFrom` 顺带投递 `previewFocus = { id, index, at }`，`ImagePreview` 按 `at` 去重后把 `pos` 指到那张图 —— 加载完参数，看图窗左边「当前」就是刚加载的那一版，不是最近生成的那张。新图生成结束时 `resultId` 变化照旧把 `pos` 归到最新一张。

## 差异条只逐词条加入，全量覆盖只在右键「加载参数」（2026-12-13）

看图窗的「回填差异」和「加载参数」是两件不同的事，不能共用一个落点：

- **单击词条 = 单词条加入**：差异条里的每个 chip 是 `button.net-chip`，点它只把**这一条**追加进目标段——段块里的词条回到同名段（`appendTags`，与整串卡投递同一条追加规则），整串「提示词 / 负面词」行没有段名，落到最后一个可写段（启用且未锁定）。目标段里已经有同一条（`groupPromptTags` 的归一键相同）就不重复加，只提示。实现只有 `GenView#addDiffTag` 一处。
- **全量覆盖 = 图片右键「加载参数」**（`continueFrom` → `backfill`，逐段覆盖未锁定的段）。差异条上**不再挂**「单击应用」/整块 click：曾经整块可点，点词条时会顺手把整段覆盖掉，形态上和右键重复、落点上和用户的预期相反。
- 段名缺失或对应段被禁用 / 锁定时，词条落到最后一个可写段，并在 toast 里写明落到了哪一段——锁定段不会被这条路写进内容。

## 记录的 fields 必须和发出去的 prompt 一致（2026-12-13）

看图窗的「回填差异」逐段比的是记录里的 `fields`（编辑器分段快照），而「加载参数」回填的也是 `fields`；能证明「这张图是怎么生成的」的却是记录里的 `prompt`。两者一旦不一致，差异条就会把改过提示词的图判成「全部不变」，加载参数也会拿回一份和这张图不符的正文。

- **抽卡这一路是唯一会改提示词却不改分段的地方**：`ArtistDraw` 把候选画师串替换进固定正文后再生成，所以落盘时必须同时把候选写回分段——`GenView#runArtistDrawGeneration` 传 `fields: withArtistSpan(segments, source, artist)`，与右键「应用」共用同一个 `withArtistSpan`（先找含原串那一段原位替换，其次画师段，最后才新建一段）。禁止再加第二套「候选串落回哪里」的判定。
- **固定正文跟随编辑器**：`ArtistDraw` 的「固定提示词」默认镜像 `buildPrompt(segments)`，只有用户改过这个框才停止跟随。模块可以一直开在画布上，拿打开那一刻的快照去替换，会把画师串追加到正文末尾（锚点找不到），生成用的提示词和编辑器里看到的不是同一份。
- **兜底不能省**：历史记录（含旧版本写下的抽卡记录）里 `fields` 与 `prompt` 已经不一致，无法回溯修正。`lib/diff.ts#backfillDiff` 因此额外给出 `promptOnly = 整串提示词有变化 && 分段一段都没变`，`ImagePreview` 在 `segments.length === 0` 或 `promptOnly` 时列出「提示词」行，保证「图有差异但下面一片不变」不会再出现。

## 生成进度：张数、步数、「收尾中」只有一份文案（2026-12-13）

工具条上的进度（`components/gen/GenView.tsx#progressLabel`）是唯一实现，画面上的采样横条（`ImagePreview` 的 `genStage`）跟着同一组数字走。旧实现有两个会让人以为「卡死 / 出了两张」的写法：

- **`done + 1` 当张数**：`done` 是「已落盘张数」，所以当前张是 `done + 1`，但在最后一张落盘后 `done == total`，分母又被 `Math.max` 抬成 `done + 1`，于是只生成一张也显示「第 2/2 张」。现在当前张先夹到 `total`，且单张（`total <= 1`）不显示张数。
- **final 帧没有步号**：`nai-stream.ts#toStreamFrame` 原来把缺失的 `step_ix` 兜成 `0`，界面就把它当成「第 1 步」——从 19/20 直接跳回 1/20，看起来像重新开始了一张。现在缺失记 `-1`，`main.ts` 推帧时把 `final` 与缺步号的帧统一按「最后一步」（`steps - 1`）推，步号只增不减。
- **最后一帧到落盘之间**：服务端要做最终解码，这段时间没有新步号，停在 `19/20` 会被当成卡住。`progressLabel` 在最后一步或 final 帧之后显示「收尾中」。
- **只走普通出图请求，不尝试流式、也不做回退**：`gen:run` 一律 `nai.generateBuilt`（`POST /ai/generate-image`，一次返回整包 ZIP），官方与中转同一条链路。流式接口经常中途被掐断、断了还要再重画一轮，界面长时间挂着「流式中断，重画中」；2026-12-17 用户要求「不要兜底，只用稳定能出的方案」，`generateBuiltStream` 与 `stage: 'frame'` / `stage: 'retry'` 全部删除。进度只推 `start` 与 `image`，看图窗等待期间显示不确定进度横条（「正在生成 / 已提交，等待出图…」），生图条只显示「生成中」与批量时的当前张。

## 自由画布不自己动（2026-12）

- **容器用 `overflow: clip`，不用 `hidden`**：`hidden` 仍然是「可编程滚动」的容器，窗口里任何 `focus` / `scrollIntoView` 都会把 `.cw-canvas`（或 `.cw-shell`）悄悄滚走一截，看起来就是「点一下折叠的分段，整块画布重定位了」。`clip` 不是滚动容器，这条路径从根上断掉；样式里写 `.cw-canvas` 边框/裁切时不要换回 `hidden`。
- **窗口体内滚动只写 `scrollTop`**：`PromptSegments#scrollBodyTo` / `#revealInBody` 直接写 `.cw-win-body.scrollTop`，不用 `scrollIntoView`（它会连带滚祖先）。`smooth` 也会被随后的 focus 滚动打断，跳定位一律瞬时。
- **看图窗只在「适应图片」里重排**：`ImagePreview#onNaturalSize(w, h, apply)` 只有 `apply = true`（页脚「适应图片」）才走 `GenView#fitPreview` 的「按图比例 + 居中到视口」；换图、翻页、挂/卸关联图都不动窗口 —— 窗口摆在哪儿就留在哪儿。折叠中的窗口仍按新图更新 `expandedH`，展开后刚好显示整张图。

## 浮层层级：一张阶梯（2026-12）

`styles/tokens.css` 里的 `--z-*` 是全站唯一的层级表，新增浮层从这里取一档，样式里不再写数字：

| 令牌 | 值 | 用在哪 |
| --- | --- | --- |
| `--z-panel` | 40 | 页内板：角色提示词抽屉（`.char-drawer`） |
| `--z-drawer` | 50 | 外壳级抽屉：组合抽屉 |
| `--z-modal` | 60 | 模态框与遮罩（`.modal-mask`、词典弹层） |
| `--z-popover` | 70 | 跟随控件的浮层（`.param-popover`） |
| `--z-suggest` | 75 | 输入联想、悬停大图（`.tag-suggest`、`.thumb-preview`） |
| `--z-viewer` | 80 | 图片预览遮罩（`.viewer-mask`） |
| `--z-menu` | 90 | 上下文菜单（`.ctx-menu`），**必须高于触发它的浮层** |
| `--z-toast` | 100 | 轻提示 |
| `--z-confirm` | 120 | 应用内确认框，永远最上 |

反例（本轮修的）：工具条「种子」下拉是 `.param-popover`（原 `z-index:90`），在里面右键时菜单是 `.ctx-menu`（原 `z-index:80`），菜单被自己的触发器盖住，只露出下半截。层级不是「谁后写谁在上」，只认这张表。

## 整串卡：正面 / 负面 / 可替换画师串


一条「串」（画师串、画面质量、整合串里的整串）在数据里只有三个字段，全部落在 `data/artist_group_tags.json` 的同一条 tag 上，不另建文件、不另开分组：

| 字段 | 含义 | 缺省 |
| --- | --- | --- |
| `text` | 正面提示词 | 必有 |
| `negative` | 负面提示词 | 没有这个键 = 这条串没有负面 |
| `variants[]` | 可替换的画师串，元素是 `{ group, name }` 引用 | 没有 = 不挂画师串 |

**拼装只有一处**：`lib/domain.ts#cardParts(tag, variantText)` 返回 `{ positive, negative }` —— 正面 = `text` 后接当前画师串（逗号分隔，空值不补逗号），负面 = `negative`。复制、应用到生图、面板显示一律走它，禁止在组件里自己拼「正面 + 画师串」的顺序。`cardHasNegative(tag)` 区分两种负向：独立负面（`negative` 有内容）与串内负权重（`labels` 里的「含负向」），卡面只出一个「负向」角标，标题里分开说明。

**显示与编辑**：整串卡在任何地方都按「正面 → 负面 → 当前画师串」的次序并列显示，与历史详情页同一套版面。

- `components/library/VariantDeck.tsx`（画面质量卡的变体面板）：正面、负面两个文本框直接可改，停手 600ms 落库；关面板时把未落的改动立刻写掉；草稿只按「组 + 下标」初始化，落库刷新 `base.tag` 不会打断光标。
- `components/library/Dialogs.tsx#TagEditor`：卡片式分组多出「正面提示词 / 负面提示词」两块，负面留空即删除该键（不写空字符串）。
- 历史详情（`HistoryView`）只读，但字段名与次序一致：正面提示词 / 负面提示词。

**复制与应用**：`复制正面`（= 正面 + 当前画师串）、`复制负面`、`复制画师串` 三个入口语义互不包含；提示词分段的页脚同样成对（正面块的「复制正面」、负面块的「复制负面」）。`应用到生图` 一次送两段：正面追加进画师段，负面追加进最后一个启用中的负向分段；追加不覆盖、不自动去重——与正面原有的「应用」行为保持同一条规则。

**绑定写入点**：质量卡的 `variants` 是唯一字段，不在画师串卡上存反向引用。三个入口写它——归档弹层（建卡时顺带关联）、质量卡「绑定画师串…」、画师串卡右键「绑定到画面质量串…」。卡片改名或删除后引用失效，面板显示「已失效」而不是消失。

**存库入口**：提示词框右键 →「将选中内容添加到词库」→「整串（正面 + 负面）」只存正文两段，**不再写 variants**；画师串关联统一走下面的归档链路。选「单条 / 按逗号拆」时行为与以前一致。

**兼容**：旧数据没有 `negative`，读出来就是没有负面，不需要迁移；Python 回退版整字典 dump，未知键原样保留；卡片多出的 `source` 只读来路标记不参与任何业务判断。

## 生成 → 归档：一次动作完成拆分、建卡、关联与预览

归档是生成数据流的一部分，不是另一套平行业务。**三个页签保留**，归档动作只挂在两处——生成页「本次生成」缩略图与历史卡右键（右键菜单项 / 历史详情按钮）——两处都打开同一个 `components/archive/ArchiveDialog.tsx`，逻辑只有一份。

**源头与资产**：生成记录（`data/generate/history.json`）是源头，词库卡片是归档后的可复用资产，两者建立明确关联：

- `lib/archive.ts#attachArchive` 是 `archive` 字段的唯一写入点，记录 `{ at, image, roles: [{ role, segmentId, target }] }`。生成页与历史页都调它，不在各自组件里重写 history 读改存。
- 卡片侧只有只读来路标记 `Tag.source`（`recordId` / `createdAt` / `image` / `at`），仅供追溯展示；不建反向查询、不参与业务判断。这样 `trimHistory` 裁掉老记录后，卡片仍知道自己从哪来。
- 角色提示词 `charCaptions` 随生成记录落一份快照（`electron/main.ts#normalizeCharCaptions`，与 settings 共用同一规范），回填时读回；老记录没有该字段就保持当前值不动。

**分段的两个概念不能混**：`segment.group` 只表达「这段提示词归到哪个词库分组」，`""` / `null` / 缺失统一读作 `unassigned`（尚未归类），**不是** unknown（系统判断不了）。`lib/format.ts#segmentGroupOf` 是唯一的解释函数，只读取、不改写原始分段。归档用途另记在 `archive.roles`，两者互不写回。

**归档流程**（弹层内一次完成）：
1. 从记录的 `fields` 取分段，`looksLikeArtistString`（`lib/domain.ts`，词库一键应用共用）预标画师串候选，其余预标画面质量；用户可逐段改派或排除。预标只填弹层选择，不写回 `segment.group`。
2. 画师串卡与画面质量卡各自「新建 / 查找同内容复用」（`findReusableCard` 按规范化正文匹配）；复用只 bump uses，不覆盖原卡正文。
3. 画师串引用写进质量卡 `variants`；生成图经 `images:import` 导进两张卡的图片目录并设为预览。
4. 写 `archive` 回生成记录，卡片留 `source` 标记；生成结果与历史卡出现「已归档」角标。

**词库页职责**：只管理归档后的卡片与变体展示页（`VariantDeck`）。双击任意卡都打开展示页——0 关联时展示卡片自身正文与预览，不再是空白。卡片缩略图与展示页图位都支持外部拖入图片，走 `preload.filePath` + `images:import`，与「从磁盘导入 / 从历史生成选择」共用同一条导入链路。

**旧入口收编**：词库「存整串」不再绑定画师串（去掉了第二条 variants 写入路径）；`ComboDrawer` 是临时拼词草稿，不参与归档、不建立卡片间关系。

## 历史：删除图片（单张 + 批量，2026-12-12）

删除图片只有一份实现：`lib/gen-history.ts#deleteHistoryImages`。`deleteHistoryImage` 是它的单元素调用（只传一个 `{ recordId, file }`），不是第二套规则。三个入口都走它，不各自读改写 `history.json`：

- 生图「历史与素材」右键菜单（单张）；
- 「历史」页卡片右上角的垃圾桶按钮（单张）；
- 「历史」页工具栏「选择」进入多选后的批量条「删除选中」（多张，见下）。

- **数据**：记录只存 `files: string[]`，`images` 是主进程读取时按 `files` 展开的视图；`params.seeds` 与 `files` 按下标对齐。删图必须同时摘掉 `files[i]` 与 `params.seeds[i]`，并把界面正在读的 `images` 一起摘掉——只改 `files` 会让后面的种子整体错位、卡片还挂着一张打不开的图。批量删除从后往前按下标摘，一次 `genSaveHistory` 落盘。
- **按「整条命中」判断，不按张数逐张判断**：这次要删的图片覆盖了某条记录的全部 `files` → 只给该记录打 `trashed`，文件保持不动，回收站里还能完整恢复；只覆盖其中一部分 → 这些文件移进回收站目录（`trashImagesMany` 一次移完），记录保留其余图片。单张时两种判断都退化成原来的行为（整条一张 = `files.length <= 1`）；因此「历史与素材」的单图记录仍不出现「删除这张图片」——它和「移入回收站」是同一件事，只留一个入口。
- **为什么不能串行调单张**：一条 3 张图的记录里删 2 张，串行会先删 1 张、再遇到「只剩 1 张」而把整条打 `trashed`，没被选中的那张仍留在磁盘上、界面却整条消失。批量入口按整条命中判断，剩下的图照常保留。
- **回收站范围**：`electron/main.ts#appImageRoots` 让 `images:trash` / `trash:restore` 同时认词库 `images/` 与生成图 `generate/images/`；`.trash` 的裁剪（`pruneTrash`）对目录与单文件一视同仁，按修改时间留最近 30 项。只认词库根时删生成图会静默失败、文件留在原地。
- **界面跟随**：生图的 `result` 指到删完剩下的那条记录（整条被清空就关掉预览），历史页弹层正开着被删的那张就关掉弹层。

**历史页多选**：`HistoryView` 的 `picking` 只控制形态（卡片点一下 = 勾选，不再打开预览；单张垃圾桶按钮隐藏），`picked` 是 `记录号::文件` 的集合、跨页累积；批量条给「全选本页 / 清空 / 删除选中」，删除前按选中项算出「几条记录会整条进回收站、几张只是文件被移走」再确认，不写笼统的「无法恢复」。退出多选或删完即清空勾选。

**回收站多选（2026-12-12）**：回收站是同一份 `history.json` 的另一个出口，批量能力必须对齐历史页。`GenResult` 的回收站弹层有 `trashPicking` / `trashPicked`（记录号集合），批量条给「全选 / 清空 / 恢复选中 / 永久删除」，多选时隐藏单行的恢复与永久删除按钮（这一行的点击已经在做勾选）。恢复由 `GenView#restoreRecords` 整批写 `trashed: false` 一次落盘；永久删除走主进程 `gen:delete-many`——与单条 `gen:delete` 共用 `lineage.deleteVersion`（子版重挂 / 根版提升的规则不变），一次 `writeGenHistory`、一次刷新历史，逐条 `unlinkSync` 仍在 `genRoot()` 范围内。删除前必须说清「几条记录及其图片、不可恢复」再确认。单条入口保留，两者共用同一份判定，不各写一套。

## AI 创作助手（阶段 1：模型与对话基础设施）

**边界**：AI 的所有网络请求、密钥解密、数据落盘都在主进程；渲染层只通过 `window.artistApp` 的 `ai:*` 窄方法调用（`electron/preload.ts`）。通道注册集中在 `electron/ipc/ai.ts`，`main.ts` 只调用一次 `registerAiIpc({ getRootDir })`，不把 Agent 逻辑塞进 1584 行的主进程文件。

**数据**：`data/ai/`（独立于 `data/generate/`，不改 `history.json` 与 `settings.json` 的结构）

| 文件 | 内容 | 阶段 |
| --- | --- | --- |
| `providers.json` | 服务商（`keyCipher` 密文）、模型、`routes.chat`、备用顺序 | 1 |
| `sessions/<id>.json` | 会话与消息、产物、引用、上下文状态 | 1 |
| `usage.json` | 每次调用的 token 记账（本地估算） | 1 |
| `presets.json` | 任务预设（阶段 1 只有空结构） | 2 |

每个文件都带 `version`，版本不一致时先备份再返回兜底结构，不静默改写用户数据。

**为什么 `electron/lib/ai/store.ts` 自己实现原子写**：`main.ts#writeJsonFile` 写失败会静默回落（`catch` 后直接再写一次），会话数据不能这样——失败必须抛给调用方，否则用户以为「已保存」。`backupFile` 也没有保留策略与子目录区分。两条差异都是行为级的，合并进 `main.ts` 会改动现有 gen 的落盘行为，所以 AI 侧独立实现（约 20 行），备份统一进 `data/.backups/ai/`，每个文件留最近 7 份。**这是本模块唯一的存储层例外**，其余 `electron/lib/ai/*`（`providers` / `http` / `secrets` / 后续的 `sse` / `context`）保持纯逻辑：不 import `electron`、不碰 `node:fs`，靠注入 `fetcher` / `safeStorage` 来测。

**为什么不复用 `naiFetch`**：那条链把请求绑在 `session.fromPartition('nai-proxy')` 上，是 NAI 中转站的专用代理规则；AI 请求要走系统代理，共用 session 会让两边的代理设置互相打架。AI 侧用自己的 `mainFetcher()`（`net.fetch`，无 session 参数）。

**密钥**：AI 密钥走 `safeStorage`，不可用时保存直接失败并提示，不降级为明文；`ai:providers` 只返回 `hasKey` + 尾 4 位，密文不出主进程。旧版 NovelAI Token 仍在 `settings.json` 明文，UI 必须如实区分两者，不许统一说成「已加密」。

**错误契约**：错误一律带 `code`（`auth` / `not_found` / `network` / `timeout` / `cancelled` / `rate_limit` / `bad_request` / `provider` / `no_key` / `no_safe_storage` / `invalid_input`），界面按 code 分支，不解析中文文案。连接测试先 `GET /models`；只有 404/405/501 才降级成一次最小 Chat 探测，且必须已有 Model ID——不猜模型名。

**为阶段 3 预留（当前无代码）**：写入编辑器的操作将带 `expectedRevision`，冲突返回 `conflict` 并要求重新读取；`sessions/<id>.json` 的 `artifacts` 记录提案与应用的 `revision`。阶段 1 不改 `promptSegments`、不改生图链路，也不引入工具系统。

**界面层（S1.7–S1.8）**：`AI 创作` 是本仓库的第 6 个页签，遵守既定 keep-alive 规则——首次访问才挂载 `AiStoreProvider`，之后只切显隐。不打开 AI 页就不会读 `data/ai/`、不会订阅 `ai:event`，启动成本为零；反过来，切走再切回来流式回答不丢。三栏布局 216 / 自适应 / 264，`<1280px` 时右栏不占列宽，改成右侧抽屉（CSS 控制，组件只管 `is-open`）。状态中枢在 `src/store/ai.tsx`：增量在 store 里累加，不放在组件内，避免重挂丢内容。

**事件先于返回值到达**：`ai:send` 返回会话快照，但 SSE 增量可能比它先到（IPC 先发后返回）。渲染层用 `pending` 按 `messageId` 缓冲这些增量，收到快照后 `mergePending` 合并并**立刻清空缓冲**——这些事件到达时已经推进过 `lastSeq`，不会再重放；若留着，下一次合并会把同一段文字再贴一遍（实际踩过：第二条消息后第一条回答重复）。`seq` 按 `sessionId` 单调递增去重，乱序/重复事件不会破坏正文。

**启动自检的时机**：`sessions` 的 `repair()`（`streaming`→`aborted`、`running`→`idle`）必须挂在 `app.whenReady()` 之后执行。`rootDir` 是在 `whenReady` 里才赋值的，注册通道那一刻 `getRootDir()` 还是空串——直接调用会让整段 self-check 被 `catch` 吞掉，日志里报一句「自检失败」，实际一次没修（实际踩过）。同理，新增任何在注册期就要读 `data/` 的逻辑，都得等 ready。

**上下文口径**：预算 = `contextWindow × 0.6`，发送前按「从最旧丢起、至少留最后一条」裁剪，被丢的条数通过 `trimmed` 事件回给界面提示——本地历史永不删改。右栏显示的 `used` 是把全部本地消息按字符估算的结果（含上一条出错的回答），会略大于实际请求，方向偏保守（宁可早裁，不会超窗）。

### AI 助手阶段 2（P1 / REQ-015）：预设、任务模式与单图视觉

**唯一拼装点**：system prompt 只由 `electron/lib/ai/presets.ts#composeSystemPrompt` 拼装，顺序写死——程序硬约束 → 预设主体（`override` 非空则整段替换 `sections`，不反向拆解）→ 输出约束 → 变量区（分段原文一字不改）→ 临时指令。全仓只有 `runTurn` 一个调用点；`src/` 内出现 `role:'system'` 即违规（`verify:ai` 静态扫描）。它与 `src/lib/format.ts#buildPrompt` 的区别：后者拼发给 NovelAI 的出图提示词，前者拼发给 LLM 的角色设定，不合并、不互调。

**预设数据**：系统预设写在 `presets.ts#SYSTEM_PRESETS`（只读、可克隆、随包发布，不进文件）；用户预设存 `data/ai/presets.json`（阶段 1 的空结构直接填内容，版本仍为 1）。保存自动推进 `currentVersion` 并把旧内容压入 `versions`（留最近 10 份）；回滚=用旧快照生成新版本，版本号不倒流。输出结构挂在预设上，**不设 `session.output`**，避免「预设说 A、会话说 B」两处真相。

**任务与路由**：P1 时 `AiTask` 扩为 6 个（chat/reverse/optimize 可用，其余只留枚举与 UI 标注；P2 再加 `compile`，见下节），仍在一条会话里用 `task` 字段切换、切任务不清空消息。`routes` 从 `{chat}` 扩成多任务键，`normalizeRoutes` 保留旧键、新键缺省空串回落 chat；`reverse` 指向的模型必须 `caps.vision===true`，保存路由时拒绝。`ai:session-model` 由白名单 `ai:session-patch` 取代（task/preset/instruction/modelId）。

**视觉通路（单图）**：读图只有两个时机——`ai:ref-add`（拖放路径或主进程弹框，校验扩展名/大小、`nativeImage` 解码取尺寸、算 sha1，登记进 `session.refs`）与 `ai:send`（按本会话已登记的 refId 由 `vision.ts` 缩放长边≤1536、转 JPEG data URL）。**没有** `ai:image` 这类「给 id 吐 base64」的入口（方案 §8.1 把它吸收掉了）；不改有绝对路径分支的 `image:base64`（img2img/参考图仍在用，改了要连带重跑生图链路）。`vision:false` 的模型在加图时就禁用，`ai:send` 再校验一次。图片不复制进 `data/ai/`，只存 `absPath+sha1`；sha1 相同命中内存缓存（最多 3 张）。

**图片裁剪**：`trimToBudget` 超限先按最旧消息的 image part 丢弃（记 `omittedImageIds`），仍超再丢整条消息；被丢的图只影响本次请求，本地消息与文件不动，`trimmed` 事件带 `omittedImages` 数回界面提示。图片 token 粗估 `clamp(w*h/900,200,2000)`，一律标 estimated。

**与 P2/P3 的边界**：本阶段**不实现**中文→结构化 Prompt 的编译器（P2/REQ-016）、不实现写回与工具调用（P3/REQ-017），也不触碰 `gen:run`、`history.json`、`promptSegments`、`image:base64`、NAI Token 存放。当前分段/参数的项目上下文读取属于 P2，`composeSystemPrompt` 的 `vars` 已预留 `segments`/`params` 入口。

### Prompt Compiler（P2 / REQ-016；总纲编号 P2）

> 注：上一节标题里的「阶段 2」是旧方案编号（对应总纲 P1）；本节是总纲的 P2。

**任务与路由**：`AiTask` 增加 `compile`（提示词编译），`READY_TASKS` 同步；`routes` 增加 `compile` 键（空串回落 chat）。切换任务时 `ai:session-patch` 会把不属于新任务的 `presetId` 解绑，回落该任务默认系统预设。

**系统预设（预设库）**：`SYSTEM_PRESETS` 增加两份——
- `sys_compile_v1`（compile，输出 `format: 'json'`）：编译规则九区块，要求只输出 `CompiledPrompt` JSON；**禁止输出画师串与质量词**（由用户选中的画师串分段在出图时统一拼接，不新写「后端拼接器」）。
- `sys_storyboard_v1`（chat）：《NAI5 自动化漫画版式与分镜规则库（Vibe Manga Rulebook）》文本化——分镜铁律、版式 A–E、Tag 词典、无字策略；当前以对话形态可用，P4 的分镜规划复用同一份规则。**结构化版式库不在本阶段**（P8/ADR）；「逐格生成+拼图」属 P5 补充路线，不是 P4 默认整页路线。

**只读项目上下文**：仅 `task === 'compile'` 时，主进程 `runTurn` 调用 `loadCompileVars(rootDir)` 注入 `composeSystemPrompt.vars`：当前分段（`data/generate/settings.json` 的 `promptSegments` + `negativeSegments`，含停用标记）、参数（model / steps）、可用画师串（`artist_group_tags.json` 的「画师串」组，40 条 × 110 字）、词库参考（构图与镜头 / 动作与姿势 / 表情 / 画风 / 光影五组各 24 个 tag）、最近生成（`history.json` 最近 5 条；按 mtime+size 缓存，避免每轮解析 14MB）。文件缺失或损坏 → 该槽位为空，不影响发送。其它任务不读项目上下文，P1 的 chat/reverse/optimize 请求形态不变。

**结构化契约与展示**：`types.ts#CompiledPrompt`（basePrompt / characterPrompts / undesiredContent / artistSuggestions / explanation）。AI 只输出 JSON（可放在 ```` ```json ```` 块里）；渲染层 `src/lib/compiled.ts#parseCompiledPrompt` 容错解析并裁剪（角色 ≤22、建议 ≤8、position 钳到 0~1），`CompiledCard.tsx` 分块展示并逐块复制；解析失败回落原文。**不写回编辑器、不触发生图**（P3）。

**随 P2 带入的两处修复**：`ipc/ai.ts#readProviders` 原先只读回 `routes.chat`，导致 reverse/optimize 路由落盘后丢；`deleteModel` 清路由会把整个 `routes` 重置成 `{chat:''}`——两处已改为 `normalizeRoutes` 归一化。


### AI 工具调用、提案与授权执行（P3 / REQ-017；总纲编号 P3）

**任务与预设**：`AiTask` 增加 `propose`（修改提案），`routes` 增加 `propose` 键（空串回落 chat）；新增系统预设 `sys_propose_v1`（task=propose，输出 JSON）。`composeSystemPrompt` 只加一个只读 `vars.tools` 槽位；`PROGRAM_RULES` 改为「不得自行改数据或生图，只能以提案/执行请求提出，由用户确认后由应用层执行」。工具注册表在 `electron/lib/ai/tools.ts#AI_TOOLS`（5 个只读 + `propose_edits` + `propose_generate`），仅 propose 任务注入【可用工具】。只读工具由主进程在组 system 前直接执行（复用 P2 `loadCompileVars`），**不启用服务商原生 function-calling**。

**提案契约与解析**：`electron/lib/ai/proposals.ts`（纯模块，无 electron/fs）是唯一实现：`parseProposal`（容错代码块/裸 JSON；edits ≤12、paramEdits ≤4、suggestions ≤5；只认已有 `segmentId` 与 `before`；解析失败返回 null 由界面回落原文）、`diffTags`（顶层逗号切词条，`::权重::` 内逗号不切）、`proposalRevision`（双 FNV-1a 内容摘要，覆盖 promptSegments/negativeSegments/steps/model）、`applyProposalEdits`、`normalizeGenerateArgs`、`hashArgs`。渲染层 `src/lib/proposal.ts` 直接再导出同一份实现。

**发送即记基线**：propose 任务 `ai:send` 时把当前创作数据修订号写进助手消息 `baseRevision`。`ai:proposal-apply` 先比 `baseRevision` 与实时摘要，再逐段比 `before`；不一致记 `conflict` 回执并返回 `code:'conflict'`，**不改数据**。通过后只在副本上改目标字段（`text/name/enabled`；`steps` 1–50、`model` 必须在 NAI 模型清单），经 `main.ts#aiGenApply` 写回同一个 `genSettings` 与 `writeGenSettings()`，只改该段该字段，保留停用段/未改段/`group`/`locked`/顺序，然后 `session.revision += 1` 并追加 `session.proposals` 回执（applied/rejected/conflict，留最近 50 条）。`ai:proposal-reject` 仅记忽略回执。

**授权生图（L4）**：`ai:action-issue` 从该助手消息解析 `action.tool === 'generate'`，白名单归一化参数并算 `argsHash`，`electron/lib/ai/approval.ts#createTicketStore` 签发 `{ actionId, argsHash, expiresAt = now + 5min }`（同消息旧票作废）；`ai:action-claim` 只能领取一次（过期/已领/作废都返回 `conflict`）；渲染层拿到 args 后调用现有 `api.genRun`（不新增 NAI 客户端/历史/写盘）；`ai:action-result` 重算实际参数 hash 比对（不符记 `match:false` 且按失败记），票据置 consumed 并把回执追加到 `session.actions`（同一消息已成功生成不可重放）。票据只在内存，重启即失效；无「永久授权」。每项生成均经现有 `gen:run` 写一条历史并返回记录 id。

**跨页同步**：写回或生图后主进程广播 `gen:changed`；`GenView` 收到后立即取消未落盘的分段防抖计时器，重读 `gen:settings`，并让共享历史 store 按版本戳（`gen:history-stamp`）决定是否重读摘要，避免生图页旧状态在下一次 800ms 回写时覆盖 AI 的写回。

**界面**：`ProposalCard.tsx`（摘要、词条级删除/新增芯片、改前/改后折叠、参数改动、画师串建议、应用/忽略按钮与回执状态、授权生图条与完整参数预览）；`MessageStream` 在 propose 任务解析提案，失败回落原文；右栏任务模式加「修改提案」与提案路由；预设对话框任务枚举加 propose；`AiView` 任务标签补 compile/propose。P3 新增 5 个 AI 通道（`ai:proposal-apply` / `ai:proposal-reject` / `ai:action-issue` / `ai:action-claim` / `ai:action-result`）；收口时注册总数实测 92（主进程 66 + AI 26），此前「85 → 90」口径少算 2 个，2026-12-16 校正。**已知限制**：AI 生图的 prompt 就是 `args.prompt` 本身（不替用户拼画师串/质量词分段）；不新增/删除/重排分段；不提供一键撤销。


### 生成历史与启动性能：共享摘要 store、按需全文、乐观更新与懒加载（2026-12-16）

**背景**：`data/generate/history.json` 约 13.81MB / 1375 条，每条 `fields`（约 4.7KB）+ `charCaptions`（约 2.2KB）+ `prompt`（约 2KB）+ `negative`（约 1.5KB）。原实现生图页、历史页、图片创作三工具各自持有一份全量副本；图片创作三工具启动即常驻并各自订阅焦点/历史事件，每次窗口聚焦或一次生成/删除可触发 5~6 次全量 `gen:history`（每次整包 IPC 克隆）；历史写操作走整表 `gen:save-history` 回写（`JSON.stringify(..., null, 2)` 13.8MB）；生图结果网格全量渲染 1375 张原图。

**主进程（`electron/main.ts`）**：
- `readGenHistory()` 按 `mtime+size` 缓存规范化后的列表，读写共用一份内存副本（`writeGenHistory` 写盘后刷新缓存）；重复请求不再解析 13.8MB。
- `gen:history` 只返回**摘要**（`genHistorySummary`：id/时间/模型/完整 `prompt`/`params`/`files`/图片 `file`+`url`+`abs`+`seed`/`cost`/`archive`/版本线字段/`trashed`/`summarized:true`），不下发 `fields`/`charCaptions`/`negative`（约占文件三分之二）；`gen:record(id)` 返回单条全文（回填参数、对照差异、历史页弹层、归档弹层按需调用）。`gen:history-stamp` 返回历史版本戳，`data:stamp` 返回词库两个 JSON 的版本戳。
- 单条/批量白名单 patch：`gen:history-patch({id,patch})`（`trashed/group/archive`）、`gen:history-patch-many({ids,patch})`、`gen:history-remove-images([{id,file}])`（整条全选 → `trashed`；部分删除 → 文件移入 `.trash`、`files` 与 `params.seeds` 同步摘掉同下标，一次写盘并返回受影响摘要）。`gen:save-history` 只保留为老通道/冒烟，渲染层不再调用；`gen:convert-commit` 由主进程一次补录转换图片索引，不再拿摘要整表回写覆盖全文。
- `gen:run` 返回值增加 `summary`（新记录摘要），渲染层直接插入共享列表；`images:first-many` 批量返回词条首图（与 `images:first` 共用 `firstImageOf`）。

**渲染层（`src/lib/gen-history-store.ts`）**：
- 生图页、历史页、图片创作、历史选择器、看图窗共用同一份摘要快照（`useGenHistory`，`useSyncExternalStore`）；需要时加载一次，窗口聚焦 / `history-bus` / `gen:changed` 只比 `gen:history-stamp`，变了才重读（`refreshHistoryIfStale`，带节流与并发去重）。
- **乐观更新**：`setHistoryTrashed` / `setHistoryGroup` / `patchHistoryArchive` / `removeHistoryImages` / `deleteHistoryRecord(s)` 先改本地快照并通知订阅者，再走主进程 patch；失败回退到操作前快照并重拉磁盘校准，再把错误抛给调用方 toast。成功后写一次 `gen:history-stamp` 同步版本戳。`applyRunSummary` 把 `gen:run` 返回的摘要头插列表，生成后不再整表重读；`loadGenRecord(id)` 缓存全文，删除/改写时按 id 失效。
- `history-bus.ts` 保留为兼容事件源（store 订阅它触发版本戳校验）；页面不再各自持有 `history` state。`gen-history.ts#deleteHistoryImages` 与 `archive.ts#attachArchive` 改为调用 store（单一写入点不变）。

**懒加载**：
- `GenThumb`（`lib/gen-thumb.ts` + `ui/GenThumb.tsx`）：统一走主进程 420px 缩略图缓存（`gen:thumb`），替换生图结果网格、图片创作历史栏、历史选择器、版本线、分支总览里直接解码原图的做法。
- `useIncremental`（`lib/incremental.ts`）：`IntersectionObserver` 哨兵 + 每批 48/60 项，无环境时退回「加载更多」按钮。接入：生图结果网格（60/批，筛选变化重置）、回收站列表（40/批）、图片创作 `HistoryList`（60/批且只在 `active` 时渲染/请求）、`HistoryImagePicker`（48/批）、词库 `LibraryView`（跨 sections 预算 48/批，分组标题仍显示完整条数）。
- 图片创作 `ComicCardView` 改为 `visited` 首访挂载；三工具 `useComicHistory(active)` 只在 `active` 时校验 store 且不展开隐藏工具的图片列表，`HistoryList active={active}`。
- 词库 `useThumb` 的首图请求按 microtask 合并成一次 `images:first-many`（`lib/thumbs.ts`）；窗口聚焦时 `App` 调 `lib.reloadIfChanged()` 先比 `data:stamp`，词库 JSON 没变就不重读 snapshot、不重渲染网格。

**仍保留的边界**：历史搜索仍只匹配 `prompt/group/id`（摘要不含 `negative`，打开弹层才看到全文）；`gen:history` 仍一次返回全部摘要（约 3.9MB / 1375 条，仅在首次加载或版本戳变化时拉取，DOM 由增量渲染限制）；`gen:save-history` 整表回写仅余脚本/兼容用途。


### 所长 NovelAI 个人法典（顶部「法典」页签，2026-12-16）

**数据来源与分发**：三套法典来自 nai4.top 的公开页面（所长常规NovalAI个人法典、所长色色NovalAI个人法典(上)(下)），原页面声明无偿免费分享；每条保留来源链接，提示词正文原样收录、不改写。用户 2026-12-16 拍板**不内置数据**：仓库不带快照文件，首次进入页签时才联网拉取；两套成人法典带「成人内容」标注，默认打开常规法典。数据模型与解析口径参考 novelai-image-desktop（MIT）的 prompt-codex 实现，按本仓库命名与校验收敛。

**唯一实现**：`electron/lib/prompt-codex.ts`（纯模块，无 electron / fs / 网络）负责书单 `CODEX_BOOKS`、分类 `CODEX_CATEGORIES` / `CODEX_CATEGORY_LABELS`、正文解析 `parseCodexHtml`（Markdown 渲染后的 h2 章节 / h3 标题 / p 提示词；前言单独提取为 `introduction`）、去重 `dedupeCodexEntries` 与快照校验 `isCodexSnapshot`；渲染层 `src/lib/codex.ts` 直接再导出同一份实现与类型，不写第二份解析。单本解析条数 < 100（`CODEX_MIN_ENTRIES_PER_BOOK`）判定为页面改版，抛错且不写缓存。

**拉取与缓存（`electron/ipc/codex.ts`）**：
- 新增 2 个通道：`codex:load`（有有效缓存回 `{ ok:true, snapshot, source:'cache' }`；无缓存才拉取）与 `codex:update`（强制重新拉取）；统一回执 `{ ok:true, snapshot, source } | { ok:false, message }`，失败不抛异常。
- 缓存位置 `rootDir/.cache/prompt-codex-v1.json`（与生成缩略图同属派生缓存），原子写（同目录临时文件 + rename）；更新失败不覆盖旧缓存，界面保留上一次快照。`rootDir` 沿用主进程 `data/` 解析（含 `ARTIST_DATA_DIR`），不写 `data/` 其它位置、不改既有数据契约。
- 主进程经 `net.fetch` 拉三页（继承系统代理 / VPN，与 NAI 同栈；无 `net.fetch` 时退回全局 `fetch`），单页超时 90 秒；并发调用共用同一批 in-flight 请求（StrictMode 双调用不重复下载）。实测三页正文共约 21MB，解析后 14541 条、快照约 7.97MB。
- `main.ts` 只负责 `registerCodexIpc({ getRootDir, fetch })`，不新增第二套设置或历史存储。

**界面（`components/codex/CodexView.tsx` + `styles/codex.css`，2026-12-24 按效果图重建）**：顶部页签「法典」（`App.tsx` 的 `TabKey` 加 `codex`，沿用 `visited` 首访挂载，不打开不联网不读缓存）。首次进入显示拉取提示，失败显示错误与「重试」；就绪后为左右两栏：左侧 236px 导航（常规法典 / 色色(上) / 色色(下) / 全部 分段切换、带条目数的分类胶囊、可折叠的原始章节目录树、底部「法典说明与测试环境」说明卡 → Modal 展示前言与来源声明，不参与搜索与复制），右侧搜索条（Ctrl/⌘+K 聚焦、条目数、本地缓存日期、手动更新与访问原网站图标）+ 双列卡片网格。卡片头为 `#001` 编号 + 章节名 + 分类徽章 + `+ 组合 / 复制 / 打开来源`，正文为独立暗底提示词（168px 内滚动）。筛选口径不变：按书 / 统一分类 / 原章节 / 关键词（名称 / 章节 / 提示词，全词匹配）；`+ 组合` 复用 `useLibrary().addCombo`，以「法典」组整串原文入组合抽屉，不写词库数据；复制走 `api.copy`，来源走既有 `openLink`；列表用 `useIncremental` 每批 60 条滚动续载，查询用 `useDeferredValue` 压低输入延迟。`codex:load` 每会话只在首次挂载调用，切页签常驻内存不重拉。

**已知限制**：筛选在渲染层对全量条目做（首次载入 14.5k 条只算一次，关键词用 `useDeferredValue`）；快照整包经 IPC（约 8MB），只在首次进入与手动更新时发生；法典条目进组合后是一整串原文，不拆成词库词条；更新只手动触发。


### 生图队列：点击生成入队、串行执行（2026-12-17）

**目标与形态**：所有「生成」点击都先入队（快照当时的提示词、负面、参数、分段、参考图与接续点），一次只跑一个 `gen:run`；队列活跃时操作条主按钮变成「加入排队」，下方出现可折叠的「生图队列」面板（当前任务与进度、等待列表、暂停/继续、清空排队、收起、停止、单个移出）。思路参考 novelai-image-desktop 的 `generationQueue` / `QueuePanel`（用户 2026-12-17 要求「加上生图排队功能」并同意自定实现），按本仓库「一次点击 = 一个版本（批量 N 张同属一条记录）」的语义落地，不新造 NAI 客户端、不另写历史或图片落盘。

**唯一实现**：
- 纯逻辑 `src/lib/gen-queue.ts`：`makeGenQueueJob`（任务快照与列表文案 `label/meta`）、`promptPreview`、`clockText`、`isBusyGenerationError` / `isFatalGenerationError` / `isStoppedMessage`、`inheritLineage`、`queueProgress`；`scripts/verify-queue.cjs` 覆盖，挂 `npm run verify:queue` 并加入 `verify:full`。
- 调度在 `components/gen/GenView.tsx`（队列 ref 是调度真源，React state 只负责绘制）：`pumpQueue` 串行出队；暂停只停在任务之间（当前任务照常完成）；`callGenRun` 复用现有 `gen:run`，遇「上一张还在生成」（AI 授权生图 / 抽卡占用主进程锁）每 500ms 重试最多 60 秒、不计失败；失败非致命继续下一个，401/403/未配 Key/空提示词等确定性错误清空剩余排队并提示；成功沿用原单次生成全套收尾（种子、接续点、历史摘要、看图窗 focus、报价、偏好落盘）；`inheritLineage` 把后续排队任务的 `parentId` 接到刚生成的记录（排队 = 连点生成，作品线不岔开）。队列只在内存，关闭窗口即清空，不写 `settings.json` / `data/`。
- 主进程新增 `gen:cancel` / `gen:pause`（通道 102 → 104，复用 `gen:run`）：`genControl` 记录当前运行；`gen:pause` 只改 `paused`（在 `waitGenTurn` 的 250ms 分片等待与张间间隔里生效，暂停不计入间隔）；`gen:cancel` 置 `cancelled` 并 abort 在飞请求，`electron/lib/nai-api.ts` 的 `callApi`（`generateBuilt` 经它发请求）兼容外部 `signal`（与既有超时信号合并）；取消时已落盘的张仍按原逻辑写成一条记录并在返回值带 `cancelled:true`、跳过余额刷新；一张都没有则抛「已停止生成」。非流式请求若底层网络栈不响应中止信号，主进程会在响应返回后丢弃、不落盘（该次扣费可能已发生）。
- 界面：`GenView` 工具条进度徽标显示「队列 x/y · 已暂停 · 进度」，`src/styles/chrome.css` 的 `.gen-queue-*` 样式沿用既有令牌；面板只在队列活跃时出现，结束/失败/停止后消失并清零统计。

### 历史图片备份导出：按勾选序号、去元数据、原图不动（2026-12-19）

**目标与形态**：历史页（顶部「历史」与画布模块「历史与素材」）多选图片后提供两个出口：「导出备份 ZIP」与「导出到文件夹」。导出副本统一命名为 `001.png`、`002.png`…，编号顺序 = 勾选先后顺序（取消再勾选会排到末尾）；只读原图字节，原始 `data/` 图片与 `generate/history.json` 不做任何修改。

**去元数据（唯一实现 `electron/lib/image-sanitize.ts`，纯字节模块）**：PNG 只保留 `IHDR/PLTE/IDAT/IEND/tRNS`，其余辅助块（`tEXt/zTXt/iTXt/eXIf/tIME/iCCP` 等，含 NovelAI 提示词/参数与软件名）全部剔除，块字节原样拷贝（CRC 无需重算、像素无损）；JPEG 去掉 `APP1..APP15` 与 `COM` 段、保留 `APP0` 与熵编码数据；WebP 去掉 `EXIF` / `XMP ` 块并重写 RIFF 长度。**为什么不复用 `png-metadata.ts`**：它只读取文本块用于解析提示词，不做通用块过滤、不处理 JPEG/WebP，也没有「输出无损副本」职责；新模块不改读取逻辑。**为什么不做 canvas 重编码**：重编码会改变体积/损失像素，无法保证「备份 = 原图像素」。

**IPC 与写盘（主进程 `gen:backup-export`）**：渲染层只传 `{ id, file }[]`（按勾选顺序）与 `mode: 'zip' | 'folder'`；主进程按 `history.json#files` 校验归属并限定在 `generate/` 根下，去重后读取原图 → 去元数据 → `zipWriter.makeZip`（复用既有 ZIP 写入器）或逐个写入所选目录。文件夹已有同名序号文件时先弹确认覆盖（默认取消），提示原图不受影响。渲染层不出网、不碰 fs；原有 `gen:export-zip` 保留（整批按分组导出，不去元数据）。

**界面复用**：顶部「历史」沿用既有 `picking/picked` 多选（Set 插入序即编号序）；「历史与素材」新增同形态勾选模式（取消再勾选重排到末尾，换筛选自动退出多选，卡片左上角显示序号），两处共用同一个 IPC 与主进程实现，不为两个出口各写一套导出。

### 图片创作：导出前文件名 + 打码白/黑横杠与右键退出（2026-12-19）

**导出文件名（`ImageWorkbench.tsx`）**：图片工具右栏底部导出区新增「文件名」行（`comic-export-name`）——可编辑名称 + 固定后缀 `-001.png`，完整展示导出名；名称与序号存本地 `localStorage['image-tool-export-naming']` 跨会话沿用，名称非法字符（`\ / : * ? " < > |`）在失焦与导出前清洗，空名回落默认「图片创作」。点击「导出 PNG」时用当前名称锁定 `preview.fileName`（导出预览副标题同步显示），**每次实际点击「下载 PNG」后序号加一**；取消预览不计数。文件名逻辑只服务图片工具，卡片导出仍沿用各自固定名。

**打码方式（`MosaicBrush.tsx` + `scene.ts#SceneMark.kind` + `mosaic.ts#paintMarks`）**：`SceneMark` 增加可选 `kind: 'mosaic' | 'bar-white' | 'bar-black'`（缺省按 `mosaic`，兼容旧卡片数据与渲染克隆 `render.ts`）；打码面板新增「画笔 / 白横杠 / 黑横杠」三选一。画笔保持原马赛克涂抹；白/黑横杠在画布上按住左右拖动：落笔点固定 y，只跟手改终点 x，粗细沿用「笔刷粗细」滑杆（改显示为「横杠粗细」），预览与导出统一走 `mosaic.ts#paintMarks`（连续画笔合批调 `paintStrokes`，横杠 `paintBar` 直接盖 `#ffffff` / `#000000` 实心条，按笔迹先后叠放，`paint.ts` 是唯一调用方）。**右键退出**：`CanvasStage` 在 `painting` 状态忽略非左键落笔，`onContextMenu` 阻止菜单、丢弃当前草稿并调 `onEndPainting`（三处工具都传 `marksHook.end` 置回 `brushing=false`），已画笔迹保留。

### 图片创作：生成历史点选切换 + 「添加」才入画（2026-12-19）

**交互**：图片工具左栏「生成历史」的缩略图点击不再直接叠图/追加，而是切换点选态——点一次选中（按点选顺序在缩略图右上角标 `1/2/3…`），再点取消；点「添加」才把已选文件按顺序读成图片加入画面。空画布时第一张作底图、其余按当前 `compose` 叠成覆盖层或拼接；已有图片时按 `compose === 'overlay'` 作为覆盖层（居中阶梯偏移）追加，或 `stitch` 追加到拼接末尾，加入后清空点选并复位缩放位置。**只有按下「添加」才会进入多图 / 叠图模式**，单纯点缩略图不再改变画面。

**复用**：`HistoryList` 新增可选 `picked?: string[]`（缺省时漫画卡 / 文字卡照旧直接 `onPick`）；只有图片创作传入，缩略图加 `.is-picked` 与序号徽标 `.comic-history-pick`。数据仍走原有 `historyImageDataUrl`，不改历史数据与导出链路。

### 图片创作合并为一个工作台 + 导出序号可编辑（2026-12-19）

**目标与形态**：用户要求「整个图片创作进行一次合并，切换页面只是切换中间模板，其他功能不变，免得每次改错」。三个模板（漫画动态卡片 / 图片工具 / 文字卡片）合并进单一 `ComicCardView.tsx`，原独立实现的 `ImageWorkbench.tsx`、`TextCardView.tsx` 已删除；顶部 `nav.comic-subnav` 只切 `tool`，下方同一个 `ComicWorkbench` 三栏外壳，左栏素材（上传、已选图片、生成历史）、右栏页签与固定导出区、文字图层 / 打码 / 直播 / 画布视图状态全部共用一份。

**共用状态（唯一来源）**：`tool`、`pictures: StitchedPicture[]`、`textLayers`（`useTextLayers`）、`marksHook`（`useBrushMarks`）、`liveHook`（`useLiveOverlay`）、`stageView`（`useStageView`）、`selectedImage`、`cropTarget`、`multiplier`、`exportNaming`（`{ base, seq }`，`localStorage['image-tool-export-naming']`）。切换模板走 `switchTool(next)`：只改 `tool` 并清掉临时态（`cropTarget`、`selectedImage`、`textLayers.editingId(null)`），已上传图片 / 文字 / 打码 / 直播 / 导出名原样带入下一个模板。三个派生 Scene 仍在 `scene.ts` / `paintScene` 唯一链路里：`cardScene`（漫画卡）、`createScene`（图片工具）、`textCardScene`（文字卡），导出分别走 `renderComicCard` / `renderImageScene` / `renderTextCard`，不新增渲染入口。

**导出文件名共用 + 序号可编辑**：右栏底部导出区对三个模板都显示「文件名」行（`.comic-export-name`）：名称输入 + 短横线 + **可编辑的序号输入**（`input.comic-export-name-number`，`inputMode="numeric"`，宽度按位数由内联 `ch` 给出，`comic.css` 里 `.comic-export-name-field input.comic-export-name-number` 去掉边框/背景使其内嵌在 `.png` 前）+ `.png`。`seqDraft` 是编辑中间态：聚焦填入当前数字、失焦或回车 `commitSeqDraft` 写回 `exportNaming.seq`（最小 1、最多 6 位）；`openPreview` 与 `exportBatch` 取 `seqDraft ?? exportNaming.seq`；实际点「下载 PNG」后 `advanceExportSeq()` 加一；批量导出每下载一张 `seq += 1`。系列漫画可保持同一名称、手动改序号到下一话或依赖自动递增。旧节里「文件名逻辑只服务图片工具」的描述已被本节取代。

**图片工具生成历史：添加开关**（取代前节「只有按添加才入画」）：左栏生成历史区提供「添加」开关按钮（`addMode`，默认 `true`，开启时 `.is-on` 高亮）；开启状态下点击历史图直接 `addOrToggleHistoryImage`——未加入则按当前 `compose` 添加（空画布／`overlay` 作覆盖层、`stitch` 追加末尾、首张作底图；记录 `historyFile` 便于再点移出），已加入则移出；关闭「添加」后点击只 `switchBaseHistoryImage`（替换第一张／底图，其余叠加层保留），实现「关闭添加后只切换底图」。`HistoryList` 用 `picked={addedHistoryFiles}` 标出当前已入画的图（`.is-picked` + 序号徽标）。未新增 IPC、未改历史数据结构与导出链路。


### 漫画动态卡片与文字卡片合并为一份内容（2026-12-25）

**形态**：顶部「漫画动态卡片 / 文字卡片」两个入口保留，只作同一份内容的竖版 / 横版切换；确认口径为横版右侧（正文与点赞行下方）显示同一批评论，预览与导出都带评论。

**唯一内容源**：`ComicCardView` 删除 `textAvatar / textUsername / textBody / textLikedBy / textHistoryTarget / bodyDraft` 等第二份内容状态，统一读写 `card`（`ComicCardState`）；文字卡只留配图视图参数 `textFit / textScale / textPos`（与图片工具 `imageScale / imagePos` 同级）。右栏「内容」页签两版式共用发布者与互动，批量合成仅漫画卡显示；发布者头像上传 / 拖入 / 历史图都汇到 `cropPublisherAvatar`，标题 / 正文 / 发布者名共用 `inlineEdit` 就地编辑；`chooseTextHistoryImage` 与 `chooseComicHistoryImage` 共用 `historyTarget` 判断头像落点。

**评论区唯一实现**：`components/comic/ComicComments.tsx`（头像 fallback 抽到 `ComicAvatar.tsx`），内聚评论草稿、就地编辑条、回复 / 删除 / 换人物 / 换头像 / 历史图落点，只读写 `card.comments`；两版式渲染同一个 `commentsPanel`，切换模板组件卸载收起临时编辑态而评论不丢，`switchTool` 同步清 `inlineEdit`。

**渲染一条链路**：`render.ts` 抽 `measureComments / commentBlockHeight / paintComments` 供 `renderComicCard` 与 `renderTextCard` 共用（一级无底色、二级回复浅蓝底、评论 `||…||` 打码受 `ExportExclude.marks` 门控）；`TextCardData` 补 `title? / comments?`，`layoutTextCard` 按标题 → 正文 → 点赞 → 评论量高，直播开启时评论收掉。`comic.css` 给 `.text-card-side` 覆写评论边距、标题与头像拖入样式。未新增 IPC、未改落盘数据契约。

### 图片工具改为自由摆放画布 + 非破坏裁剪（2026-12-27）

**目标与形态**：用户要求从头梳理裁剪与画布，并明确「默认动作是切换图片（整张替换当前画面），叠加是主动打开的显式模式；自由拼接只属于图片工具，漫画动态卡片与文字卡片固定版式；裁剪只需要裁取一部分，原图保留可撤销」。`freeLayout` 不再是一个可变开关，直接由模板决定（`tool === 'image'`）；卡片不再有「自由拼接」开关，也没有覆盖叠加 / 并排拼接的切换 UI。

**非破坏取景**：`ComicPicture` 去掉 `original`，保留 `src`（始终是原图）+ `crop?: CropRect`（原图像素取景框）+ `transform?`。`usePictureEditor.ts` 只保留 `cropImage(src, rect)`（头像烘焙：`renderImageDoc` → `paintScene`）、`isCropped`、`undoCrop`。`scene.ts#pictureSourceSize` 按取景框宽高给出有效尺寸，`pictureRects` 的 cover / contain / 拼接 / 自由摆放全部用有效尺寸排版；`paint.ts#paintScene` 用 `drawImage(im, crop.x, crop.y, crop.w, crop.h, box.x, box.y, box.w, box.h)` 按源矩形出图。`renderImageDoc` 精简为「单张按矩形烘焙」（头像用）；`cardScene` / `textCardScene` 都将 `crop` 透传进 Scene。

**画布与摆放（仅图片工具）**：`canvasSize` 是显式状态（首图 / 切换图片 / 自动排列 / 手动改宽高才变；裁剪、排序、删层不改）。进入图片工具时用 `freeDefaultBox` + `transformFromBox` 把每层缺失的 `transform` 固化成显式摆放框（中心 x / y、宽高百分比、旋转），之后排序不跳。`changeCanvasSize` 按 `pictureRects` 的像素框换算百分比（改画布不缩放图层）；`resetCanvasToBase` 把画布设为首图当前取景尺寸；`arrangePictures('vertical' | 'horizontal')` 按左栏顺序、各层当前取景尺寸与间距拼成一列 / 一行并重定画布。右栏「画面」页签改为「画布 / 裁剪 / 自动排列」；左栏图层列表用 5 个 `NumberInput` 直接调 `transform`（x / y / w / h / rotate）。

**裁剪**：`applyCropAt(rect)` 只写 `crop`：图片工具按「旧取景 → 旧摆放框」同一比例把摆放框收紧到新取景块（`transformFromBox`，不拉伸、画布不动）；卡片只换/清取景框，由各自固定版式按新取景比例重排。`undoAllCrop` 卡片只清 `crop`，图片工具按同一比例把摆放框扩回整张原图。裁剪弹窗源图直接给 `src`（原图），初始框给 `crop`。

**导入 / 历史 / 发送**：图片工具默认导入或点生成历史 = 整张切换当前画面（`replaceImagePicture`：只留这一张，并把画布设为该图原始尺寸）；左栏「叠加图片」开关（`addMode`，默认 `false`）打开后才把新图 / 历史图追加为图层（`appendImagePictures` 立即写入显式 `transform`；叠加模式下再点已在画面的历史图 = 移出）。「用作漫画主图 / 用作文字卡片配图」把当前画布这一帧按干净画面（不含文字图层）烘成一张新图，把目标模板的图片列表替换为这一张（漫画卡重置 `scale / x / y`），不再把合成结果追加到原图层后造成重复。

**不变边界**：渲染仍是 `scene.ts#pictureRects` → `paint.ts#paintScene` → `render.ts` 单链路；`CanvasStage` 自由摆放分支（拖动 / 四角缩放 / 旋转 / 滚轮缩放、吸附）复用 `onTransformPicture`，图片工具不再传旧的 `onScaleImage` / `onMoveImage`；`Scene.compose` / `overlay` 分支仅保留兼容旧数据；未改 IPC、落盘字段契约与导出命名；只跑 `typecheck` + `build` 验收。

### 画布窗口标签组合（2026-12-28）

**形态**：模块窗口像浏览器一样组合。整窗拖到另一个窗口上松手 → 合并成一个窗口，标题栏变成标签条（逐标签显示模块色点 + 标题 + 关闭 `×`，点标签切换）；多标签窗口里把标签拖到别的窗口上合并、拖出窗口松手拆回独立窗口、在本条内左右拖调整顺序；窗口级的折叠 / 最小化 / 最大化 / 关闭仍管整组（关闭整个窗口 = 关掉所有标签），标签上的 `×` 只关那一页。单标签窗口外观与操作不变（标题栏拖动即整窗移动，拖到别的窗口上合并整窗）。

**数据与唯一性**：`CanvasWindow` 保留 `module`（当前激活标签）并新增 `tabs: CanvasModuleId[]`（标签条顺序，含激活项）；单标签窗口 `tabs = [module]`，旧存档缺省由 `normalizeCanvas` 补成单标签，别名迁移（`output` / `gallery` → `preview`、`reference` → `vibe`）不变。同一模块全局唯一：`normalizeCanvas`、`addModule` 与主进程 `gen:save` 校验都在窗口之间和标签之间去重；`settings.json#canvasLayout#windows[]` 多出 `tabs` 字段，`electron/main.ts` 的 `gen:save` 必须保留它，否则标签保存后会散掉。无新 IPC、无新浮层、组件模块本身不改。

**纯函数**（`lib/canvas-layout.ts`，无 React 依赖）：`windowTabs` / `windowHasModule` / `findWindowByModule`、`activateTab`、`focusModule`（切到模块所在标签并置顶）、`mergeTab`、`mergeWindows`、`detachTab`、`closeTab`（关最后一个标签才关整窗，否则激活相邻标签）、`moveTab`；合并走 `fitTabsWindow`（目标窗最小尺寸按全部标签取最大值，折叠窗自动展开）。

**交互与保活**（`CanvasWorkbench.tsx`）：标签拖拽与整窗合并都用指针事件。整窗拖动时 `.cw-window.is-dragging` 设 `pointer-events: none`，`elementFromPoint` 穿透到下面的窗口作为合并目标（`.is-drop-target` 高亮）；标签拖动的幽灵 `.cw-tab-ghost` 只在拖动中直接改 DOM 的 `left / top`，不逐步重渲染。一个窗口里的各标签正文都挂载、只显示当前标签（`.cw-win-body[hidden] { display: none; }`，与壳层页签 keep-alive 同规则），切标签不丢草稿与滚动位置。`GenView` 的 `closePreview` / `revealPreview` / `revealModule` / `fitPreview` 均改为 `findWindowByModule` / `focusModule` / `closeTab`，模块藏在后台标签时也能切回。

### 文字图层：样式跟随人物 + 右栏四段面板（2026-12-29）

**目标**：用户要「文字像创建人物一样」——同一人物（如角色 A）的字色 / 字号 / 描边 / 气泡等样式存一次、以后重置；同一人物下可建多个文字框共用这套样式；面板按「文字图层 / 字体与排版 / 外观与效果 / 漫画气泡预设」四段重排。左栏历史与画布不动。

- **数据**：`PersonField.tsx#ComicPerson` 增加 `text?: ComicTextStyle`（存 `localStorage['comic-characters']`，`useComicShared#upsertPerson` 保留 / 合并 `text`，改名同步 `layer.person`）。`scene.ts#SceneText` 补 `opacity / letterSpacing / lineHeight / shadow / shadowBlur / shadowOffset / fill('solid'|'gradient') / align('left'|'center'|'right'|'justify') / person?`；默认值、`textStyleOf()`、`TEXT_STYLE_DEFAULTS`、`TEXT_ALIGN_OPTIONS`、`BUBBLE_PRESETS`（无气泡 / 椭圆对话 / 尖刺爆鸣 / 矩形旁白 / 手写吐槽虚线框 / 渐变字）都只在 `scene.ts` 定义；`newTextLayer(canvasWidth, seed?)` 接 `person` / `align` / `vertical` / 样式片段。
- **量字与绘制同源**：`textRowWidth(ctx,row,spacing)`、`textLineHeight(size, ratio)`、`textLetterSpacing` 由 `measureTextRect` 与 `paint.ts#drawText` 共用；`paintTextGlyphs` 分两遍画（先全部描边、再填充带阴影），填充按 `fill === 'gradient'` 走 `mixHex(亮→本色)` 的逐行渐变；`globalAlpha` 乘 `opacity`；竖排步进 `size*1.12 + spacing`，横排行距 `size * lineHeight`；`center` / `right` 相对最宽行对齐，`justify` 只对非末行做字间均分。预览（`CanvasStage` → `paintScene`）与导出（`render.ts`）自动一致。
- **唯一实现 `useTextPersonStyles`（`TextLayers.tsx`）**：`patchStyle(id, patch)` 有 `person` 就写进人物样式并同步该人物全部文字框，未归属才写本框；`bindPerson(id, name)` 绑定 / 解绑（解绑清归属不删框，首次绑定把当前框样式存给人物）；`createPerson(name, layerId)` 新建人物并绑定；`removePerson` 删除人物并把它的框归还「不归属」；`addBox(person?)` 以人物样式为 seed 新建同人物文字框（偏移排布）；`resize(id, fontSize, vertical)` 供画布上的缩放 / 拖动把手回写。`ComicCardView`（漫画卡 / 图片工具 / 文字卡）与 `ComicLayoutEditor`（漫画分镜）共用这一份，不得另写第二套同步逻辑。
- **面板**：`TextLayerPanel` 文字图层按人物分组（`.comic-text-group` 组头：人物图标、框数、改名 / 删除、「＋文字框」），未归属的框单列「未归属」；每框卡片有横排 / 竖排切换、块内四向对齐（`AlignLeft / Center / Right / Justify`）、复制、删除、`FreeTextarea`、`人物` 下拉（不归属 / 人物列表 / ＋新建人物…）。选中框后才展开后面三段：字体与排版（字体、粗体、字号、字距、行高、旋转）、外观与效果（填充色 + 不透明度、描边色 + 粗细、阴影 + 模糊 + 偏移）、漫画气泡预设 6 张卡（`.comic-bubble-preset/.comic-bubble-sample`，点选同时写 `bubble` 与 `fill`）。样式都随人物保存，未归属的框样式存框自身。
- 未改 IPC、落盘卡片字段与 `SceneText` 位置语义（仍为画幅百分比）；`typecheck` + `build` 通过，待用户目检。

### 画布提示词窗口：拼接顺序条 / 方格条 + 单行头手风琴分段（2026-12-29；双栏已撤掉）

**目标（用户确认）**：用户有很多固定提示词段，每次只在对应的格子里粘贴更换场景；左右双栏让卡片变窄变高、还打乱 1→2→3 的扫描顺序，反而更难用。最终形态：**单列按拼接顺序 + 头部单行 + 一次只展开一段**，并由独立按钮切换到「方格条」视图（折叠箭头不参与切模式），固定提示词多时一屏放得下、不用滚动找格子。

- **撤销左右双栏**：`PromptSegment.col`、`format.ts#normalizeSegments` 与 `electron/main.ts#normalizeSegmentList` 的 `col` 透传、`PromptSegments#columns` 与 `GenParams` 的 `columns={onlyModule === 'prompts'}`、段头「左 / 右」按钮、顺序条「左 / 右」小标、`GenView#makeSegmentOps.split` 的 `col` 继承、`prompt-workspace.css` 的 `.pseg-col` / `.pseg-col-toggle` 全部删除（旧存档里的 `col` 字段读入时被忽略）。`PromptSegments` 单列 `segments.map(renderSegment)`。
- **头部单行（2026-12-29 二改）**：`prompt-workspace.css` 把 `.pseg-head` 定成 `flex-wrap: nowrap`，`.pseg-meta`（词条数 + 启用 + 7 个工具按钮）与 `NameSuggest` 名称框同行，收起态不再渲染 `.pseg-preview` 内容预览行；`.pseg-tool` 缩到 16×16、容器 <300px（或方格条 <380px）隐藏「启用」二字与词条计数文字，保住整行不溢出。收起的 `<section>` 挂 `data-pseg-select` / `data-pseg-field` / `data-pseg-text`，`InputContextMenu#onTextContextMenu` 用 `closest('[data-pseg-select]')` 找到它：**复制这一段**复制正文而非头部 UI 文字，**全选这段**仍派发 `pseg:select-all` → `PromptSegments` 退出方格条并展开该段、`pendingLocate` 全选正文（`locateTag`），随后 Ctrl+V 整段覆盖。
- **手风琴（一次只展开一段）**：`PromptSegments` 用 `expandedId: string | null`（会话内视觉状态，不落盘），默认全收。**点收起卡片的空白 / 标题区就原位展开它**（`section.onClick`，命中 `button / input / textarea / select / a / label` 时不触发，点名称改名、勾启用、工具按钮照旧）；手动点开的格子经 `focusOnOpen` 把光标放进正文框末尾（`focus({ preventScroll: true })`），即可直接粘贴 / 打字。「＋ 添加分段」新增的唯一空段自动展开（`knownIds` 检测）；拆分出的新段有内容，不动当前展开；中文对照点词条 `locateFromZh` 与顺序条 `jumpToSegment` 都设 `setExpandedId(该段)`，复用 `pendingLocate`。页脚「全部展开 / 全部收起」已删除。
- **折叠两态 + 独立方格视图（2026-12-29 三改）**：`.pseg-fold` 只管展开 ∨ / 收起 ﹥（`toggleOpen`），不再切模式；方格视图由 `.pseg-order-title` 右侧独立按钮 `.pseg-rail-toggle`（`LayoutGrid`）切换 `railMode`（`toggleRail`），位置常驻、点它进/出都成立。方格条渲染在 `.pseg-body.is-rail` 左侧（顶部返回箭头 `ChevronLeft` + 竖排 26×26 编号小方格 `.pseg-rail-cell`，`::after` 画细连接线，当前段朱砂框 `.is-active`，停用段 `.is-off`）；右侧 `pseg-list` 只渲染 `railActiveId` 那一段的展开编辑框（复用 `renderSegment`，编号 `index + 1` 仍是全局拼接序号）。点任意方格切换并展开对应段（`selectRail`，拖完 350ms 内忽略 click；点已选中方格把光标放进正文，不退出模式），点返回箭头或顶部方格按钮 `exitRail()` 回到普通手风琴。方格条复用 `useRowDrag#axis: 'y'`（阈值 5px、松手才写回）调整顺序；顶部顺序条在方格视图下仍显示，拖动排序与导航照旧。当前段被删掉时 `railActiveId` 退到第一段，保证右侧始终有卡。
- **一条 bar 兼任导航**：`.pseg-order` 是「最终拼接顺序（发给生图模型）」（序号 + 名称，`segments.length > 1` 时显示），单击展开并跳到该段（`scrollBodyTo` 偏移用实测条高 `--pseg-bar-h`）、按住拖动排序（`useRowDrag#axis: 'any'` 适配折行，阈值 5px），标题行右端是独立的方格视图按钮。`position: sticky; top: 0`，`ResizeObserver` 量条高写 `--pseg-bar-h`，右侧 `.pzh` 的 `top` 跟随（`calc(var(--pseg-bar-h, 40px) + 8px)`）。没有任何左右栏切换入口。
- **窗口自动适配（只留中文对照）**：`GenView#fitPromptsWidth()` 只改提示词窗宽度不挪位置；`GenParams#onZhOpenChange`（`useEffect` 跟 `showZh`）打开中文对照时把窗加到 `PROMPTS_ZH_FIT_W = 740`（容器内宽 > 560 才会「分段列 + 译文栏」并排），关闭时还原加宽前宽度（仅当用户期间没手动改过宽度）。启动时不再自动加宽提示词窗。`canvas-layout.ts#CANVAS_MODULES.prompts` 320×360；`buildPreset` 左栏宽度 classic 0.26（240..320）/ focus 0.22（220..290）/ prompt 三窗等分。
- 未改请求拼接、IPC、预设结构；`typecheck` + `build` 通过，待用户目检。

### 画师串抽卡：推荐搭配卡片（2026-12-29）

**目标**：用户要求把「画师串抽卡 · 推荐搭配」当**现有抽卡的优化**（不另设第二种模式）：主界面只留抽卡常调的三项，结果做成上图下词的推荐卡片。

- **头部**：`ArtistDraw.tsx` 顶部 `.artist-draw-head`：标题「画师串抽卡 · 推荐搭配」+ `候选组数`、`权重范围`（最低–最高，两个 `NumberInput` 并排）、`开始抽卡` 主按钮（`.artist-draw-quick`）；画师串输入保留在主区，固定提示词 / 对照 Seed / 保留手写权重 / 顺序随机 / 模型宽高步数 CFG 采样器收进 `<details class="artist-draw-more">` 更多设置（原字段一个不少，仅折叠）。
- **结果**：`.artist-draw-list` 自适应网格（默认窗口为两列），每张 `.artist-draw-card` 是 `3:4` 图位（`.artist-draw-shot`：无图时显示等待 / 生成中 / 失败状态胶囊，序号角标）→ 画师词与权重胶囊（取 `candidate.tags`，权重用 `Math.round(w*100)/100` 显示，hover 给完整词 + 权重）→ 底部 `应用到 N 画师串`（N = 这组候选的 Tag 数，仍调 `onApply` 放回原串画师串位置）+ 复制 / 重试 / 收藏小按钮。批量「生成这一批（N 张）」与「停止」仍在结果上方。
- 抽卡逻辑、`lib/artist-draw.ts`、`onGenerate` 参数与 IPC 全部不变；`gen.css` 对应块同步重写（`.artist-draw-head / quick / num / range / more / shot / tags / tag / apply`）。`typecheck` + `build` 通过，待用户目检。

### 图片创作：图层条改版 + 图层显隐（2026-12-29）

- **图层条**（`PictureStrip.tsx`，三工具共用）：头行「已选图片 + N 层·拖拽调整顺序」+ 选中层操作组（上移 / 下移 / 置顶 / 裁剪图标 / 显示隐藏（仅图片工具）/ 删除）+ 折叠按钮；图层卡改为 `L1..Ln` 角标缩略图 + 右上角 × 移除，图片工具末尾多一张虚线「+ 叠加」卡（专用 `overlayRef` 文件框，直接走 `appendImagePictures` 追加，不改左栏 addMode）。图片工具参数行 `X / Y / W / H / 旋转 + 宽高比锁（localStorage 记住）+ 重置位置`；漫画卡多图仍是左右偏移滑杆。图片工具上移 = 数组下标 +1（盖到更上层），置顶 = 最上层（列表末尾）；卡片拼接上移 = 下标 -1（顺序前移），置顶 = 第 1 张。
- **显隐**：`ScenePicture.hidden`（缺省可见）；`paint.ts` 绘制循环与选中把手跳过隐藏层，`renderImageScene` 把 `hidden` 传进场景，`CanvasStage` 命中 / 缩放手柄 / 滚轮缩放跳过隐藏层；`canvasContentEdges` 不算隐藏层。`switchTool` 换模板时清掉 `hidden`（它只是图片工具的图层视图状态）。`IPC`、导出格式不变。

### 右栏「文字」页签改版（2026-12-29）

- **头部 + 筛选**：`TextLayers.tsx#TextLayerPanel` 标题 `文字图层 (N)` + 「+ 新建角色」（新建角色后宿主 `onCreatePerson` + `onAdd` 自动落一个文本框）；下方筛选胶囊「全部 / 各角色（色点 + 数量）/ 未归属」+「+ 添加筛选」（小菜单列所有人物，可选到暂时没文本框的角色，给空组直接加框）。
- **角色组卡**：`TextGroupCard`（按人物分组，左侧色条 + 色点由名字哈希取固定色板 `personColor`，不落盘）可折叠；组头「角色名 + N 个文本框 + 文本框 + 改名 / 删除」。文本框卡「台词 N（组内序号）」可折叠：展开态显示横排 / 竖排、对齐、复制、删除与折起箭头、文本框、底部「同步样式到「X」全部 N 个文本框」（复用 `onPatchStyle(layer.id, textStyleOf(layer))`，样式本就随角色同步）+ 角色归属 select；收起态显示标题 + 内容预览。同角色内用 `useRowDrag`（`RowDragHandle`）改文本框顺序：`onReorderLayers(fromId, toId)` 由宿主 `moveItem` 整条移动。原先选中态与 `selectedId` 双向同步：外部选中会自动展开该框并展开所属组。
- `useTextLayers` / `useTextPersonStyles` 的数据规则未改；字体 / 外观 / 气泡字段沿用原有三个 section。
