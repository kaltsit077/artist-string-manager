# Architecture

## Runtime

The application is a single-window Electron desktop program. The renderer is plain JavaScript and HTML; Electron owns native dialogs, clipboard access, filesystem operations, and window-level settings.

```text
UI event
  -> app_electron/renderer.js
  -> window.artistApp API from app_electron/preload.cjs
  -> validated IPC handler in app_electron/main.cjs
  -> JSON files / images / operating-system capability
```

The renderer must not access Node APIs directly. Extend the preload API narrowly and validate paths in the main process before file operations. The long tag list is virtualized in the renderer; keep work proportional to visible cards.

## Persistence contract

- The data root is `app.getPath('userData')/data`, i.e. `%APPDATA%\artist-string-manager\data` once packaged, so repackaging cannot delete the library. Development runs use `app_electron/.dev-data/` instead.
- On first launch, when the data root has no `artist_group_tags.json`, `migrateLegacyData()` copies the legacy store and `images/` from the packaged exe folder, `artist_manager/`, or `app_electron/data`, leaving the source untouched.
- `artist_group_tags.json` is the canonical group and tag store.
- `artist_combo_history.json` stores saved output snapshots.
- `prompt_imports.json` stores one record per prompt import: raw text, counts, and category breakdown.
- Image paths in tags remain relative to the app data root and point inside `images/`.
- Existing Python data is read in place when present; imported JSON may include an adjacent image path, which is copied into the managed image tree.
- Never replace a corrupt data file with an empty store without first preserving a backup. Category renames run once at load and leave an `artist_group_tags.json.before-<timestamp>.bak` snapshot.

## Groups and categories

- A group is `{ prefix, suffix, sort_mode, dir, tags, category?, layout?, parent?, label? }`.
- Child categories are keyed as `父分类/子分类` and carry `parent`; the child's own `dir` is kept, so moving `2D` under `画师` does not move its images.
- `category: true` marks a prompt-library category. `layout: 'cards'` keeps the image-card view (画师 children, 整合串); `layout: 'compact'` renders dense chips for text-only categories.
- `migrateSchema()` in `main.cjs` is idempotent: it renames old groups (`质量标签`→`画质`, `动作姿势`→`动作与姿势`), merges split ones (`构图`+`镜头`→`构图与镜头`, `外貌和身体`→`人物与角色`), moves `2D`/`油画` under `画师`, and creates any missing default category.

## Prompt import

`prompt-parser.cjs` is a pure module with no filesystem access:

1. `splitTopLevel` splits on top-level separators: `,`, `\n`, `\r`, plus the full-width/small comma variants `，`/`、`/`﹐`/`﹑`; list prefixes (`-`, `*`, `•`, `1.`, `1)`) are stripped. Separators inside `()`, `{}`, `[]`, `<>` and their full-width forms, and inside a `w::…::` block that has a closing `::`, are left intact and preserved verbatim. A `：：` weight block written with an IME colon is normalized to `::`.
2. `parseToken` strips leading `<段落>` markers and one layer of NAI weight syntax (`0.8::text::`), keeping inner parentheses and nesting verbatim. Weight is stored as a number, not rewritten.
3. `classify` first honours the section marker (which stays in effect until the next marker), then scores keyword rules; when a marker and a keyword disagree, the keyword category is attached as `alt` so the review UI can show the conflict and switch it with one click. `Negative prompt:` / 负面提示词 onward never auto-classifies. No rule hit means "unmatched" and the UI requires the user to pick a category. Nothing is auto-discarded.
4. `prompt:parse` / `prompt:commit` IPC handlers perform classification and storage; `commit` writes confirmed entries into their categories and always appends the full raw prompt to `整合串`.

## Modules

- `main.cjs`: app lifecycle, persistence, schema migration, safe filesystem operations, dialogs, clipboard, external links, always-on-top, and the prompt import IPC handlers.
- `prompt-parser.cjs`: prompt tokenizer, weight/section parsing, and keyword classification rules.
- `preload.cjs`: minimal renderer capability bridge.
- `renderer.js`: app state, dialogs, virtualized cards and compact chips, prompt import review, search, combination composition, and UI events.
- `index.html` / `style.css`: structure and visual system.
- `artist_manager/`: historical Python implementation kept for fallback and reference.

## Generated files

`node_modules/`, Electron caches, Python environments, build output, user data, and release directories are local artifacts and must stay out of Git.
