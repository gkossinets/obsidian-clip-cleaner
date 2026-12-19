# Clip Cleaner

An Obsidian plugin for cleaning up clipped web pages one note at a time: page chrome, broken image embeds, share buttons, newsletter prompts and capture artifacts go; the article, bylines, author bios, comments and related-article lists stay.

![The review dialog: blocks marked for removal are struck through, each tagged with the reason](screenshot.png)

## What it works on

- **Current clippings** from the official [Obsidian Web Clipper](https://obsidian.md/clipper) or the MarkSnip Chrome extension, with metadata in frontmatter. These are usually clean, but sometimes page boilerplate sneaks in.
- **Old clippings** imported from other tools, e.g. notes converted from Evernote or Google Keep, with metadata in a `Created:` / `Source:` / `Tags:` footer. These may contain captured page chrome and broken image embeds.

**Your own comments are safe.** Blocks starting with `//`, the convention for personal notes at the top of a clipping, are never removed, never sent to Gemini, and are locked in the review dialog. A `---` separator directly after them is kept too. Optionally, the leading comment can be moved into a `comment` frontmatter property (see Settings).

## Using it

1. Open a clipping and run **Clip Cleaner: Clean up current clipping** (assign a hotkey in Settings → Hotkeys; the command is also in the file's right-click menu).
2. The review dialog lists every block of the note. Blocks marked for removal are struck through with the reason; click any block to keep or remove it.
3. Optional controls: **Ask Gemini** (finds remaining page chrome), the toggle to **remove all images** (an image on its own line with a short caption under it, up to 25 words, goes with its caption; images inside longer text or headings are removed and the text stays, tagged "images removed"), the filter icon (show only changes), and the link icon (**open the source page**, for notes better reclipped than repaired).
4. **Apply.** If the note is open in the editor, the whole cleanup is one undo step (Cmd+Z). Otherwise the file is rewritten and Obsidian's File recovery keeps the previous version.

The second command, **Clean up current clipping (with Gemini)**, opens the dialog with the Gemini pass already run.

## Settings

- **Gemini API key** (Google AI Studio). Stored in plain text in this plugin's `data.json` inside the vault, as is usual for Obsidian plugins; keep that in mind if your vault syncs to a shared or cloud folder.
- **Model**, default `gemini-3.6-flash`; "List models" shows the Flash models your key can call.
- **Ask Gemini automatically** when the dialog opens (off by default).
- **Keep related-article lists** (off by default): when on, mangled related-article cards are rebuilt as a plain link list and "Related" / "Read next" sections are kept. Sponsored and advertising sections are removed either way.
- **Move legacy footer into frontmatter** (on by default): a trailing footer of `Created`, `Updated`, `Modified`, `Revised`, `Source`/`URL`, `Author` or `Tags` lines (any order, any subset, with or without a `---`/`----` line above) becomes frontmatter properties. Other `Key: value` lines in the footer (e.g. `Also see:`) stay at the end of the body. Without a separator, a footer is recognized only if it has a `Source:` URL; a non-URL `Source:` line (a citation) is always left in the body. Existing frontmatter keys are never overwritten.
- **Move leading // comments into frontmatter** (off by default): the leading `//` comment and the `---` after it become a `comment` property. `//` comments elsewhere in the note always stay in place.
- **Site boilerplate index**: rebuilt on demand.

## Design

**Text is never rewritten.** A note is split into blocks (paragraphs, headings, lists, images). Blocks are kept or removed; the only edits inside a block are mechanical (removing a broken embed or an empty link, stripping resize and rendering parameters such as `?w=300&h=223` or `?quality=80&strip=all` from image URLs, dedenting tab-indented prose, collapsing a doubled title). Gemini receives numbered blocks and returns block IDs to remove, as JSON; it cannot change wording. Gemini is not allowed to remove a paragraph over 50 words on its own: such blocks are flagged in orange and kept until you click them.

**What is sent to Gemini.** Only when you click Ask Gemini (or use the Gemini command, or turn on Ask Gemini automatically): the note's title, source URL and the start of each remaining block (up to 220 characters, `//` comments excluded) go to Google's Gemini API with your key. Nothing is sent otherwise.

Rules, in order:

1. **Note type.** Legacy clipping (footer with `Source:`), Web Clipper note (`source:` in frontmatter), or neither (the dialog warns that it may be your own note).
2. **Related-article cards** mangled by old clippers (Psyche's cards, NYT "More about…" boxes) are rebuilt as a plain `- [Title](url)` list from the titles and URLs already in the note.
3. **Broken embeds**: image embeds whose file is nowhere in the vault, `embedded.N.svg` icons, `[[#|]]`, comment-count anchors, empty links.
   Image URLs lose CDN resize and rendering parameters (`w`, `h`, `width`, `height`, `resize`, `fit`, `crop`, `quality`, `strip`, `ssl`, `zoom`, as in WordPress's `?w=300&h=223` or `?quality=80&strip=all`), so the full image shows instead of a thumbnail; other query parameters stay.
4. **Page chrome**: blocks that are only menu/share/like/reply words, share or login buttons, newsletter/donation prompts (a prompt heading takes up to three short following blocks with it), and fragments with no real text.
5. **Site boilerplate**: lines that recur across many clippings from the same site (the index needs at least four clippings per site). It helps when a vault has many clippings captured the same way from one site, and does little when they were captured inconsistently; Gemini covers the rest.
6. **Duplicates and pull quotes**: a block identical to the one before it, and a short block whose text appears verbatim inside a longer paragraph.
7. **Safeguards**: short lines repeated 3+ times in a note (interview speaker labels, section markers) are never treated as boilerplate or duplicates, and those with a letter in them (e.g. `Q:` / `A:`) are not fragments; date-only lines are not fragments.

## Files

- `main.js`: what Obsidian loads (built from `src/`; committed so the plugin can be installed by copying).
- `manifest.json`, `styles.css`: plugin metadata and dialog styles.
- `src/clean.js`: all cleaning logic, no Obsidian dependency.
- `src/main.src.js`: commands, dialog, settings, Gemini call.
- `src/build.py`: inlines `clean.js` into `main.src.js` and writes `main.js` next to `src/`.
- `src/dry-run.js`: dry-run report for any notes; prints what would be removed or edited, and the cleaned text with `SHOW=1`.
- `test/`: unit tests for `clean.js`, with small invented fixture notes.

## Install and develop

Install into a vault by copying `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/clip-cleaner/`, then enable Clip Cleaner under Settings → Community plugins (refresh the installed list or restart Obsidian if it doesn't appear).

After editing `src/`:

```
python3 src/build.py
npm test
VAULT=/path/to/your/vault node src/dry-run.js "path/to/note.md"
```

`npm test` runs the unit tests with Node's built-in test runner (Node 18 or later). The dry-run script indexes the vault (for missing-image checks and site boilerplate), so `VAULT` must point at it when running from this repository. No npm dependencies or build tools are needed; the plugin is plain CommonJS.

The plugin's `data.json` (settings, including the Gemini API key) lives only in the vault and is ignored by git.

## Known limits

- Pull quotes that don't repeat the body text verbatim are not caught by rules; Gemini may catch them.
- Navigation link rows (e.g. a site's section links at the top) are left to Gemini.
- Notes where most of the page is chrome may be better reclipped with the Web Clipper; use the source-link button.

## License

MIT. See [LICENSE](LICENSE).
