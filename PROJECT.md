# Clip Cleaner — project notes

Plans, progress and decisions. See README.md for usage and design, CLAUDE.md (if present) for coding rules.

## Scope

Clip Cleaner cleans up web clippings in an Obsidian vault, one note at a time, through a review dialog. It handles:

- **Current clippings** from the official Obsidian Web Clipper or the MarkSnip Chrome extension (metadata in frontmatter). Usually clean, but sometimes page boilerplate sneaks in.
- **Old clippings** imported from other tools, e.g. notes converted from Evernote or Google Keep (metadata in a `Created:` / `Source:` / `Tags:` footer). These may contain captured page chrome and broken image embeds.

**Personal comments are respected.** Blocks starting with `//` (the convention for your own notes at the top of a clipping) are never removed, never sent to Gemini, and are locked in the dialog. A `---` separator directly after them is kept too. Optionally (setting "Move leading // comments into frontmatter", off by default), the leading `//` comment is moved into a `comment` property; `//` comments elsewhere in the note always stay in place.

## Status

- **2026-11-26: v0.1.0 released** on GitHub: https://github.com/gkossinets/obsidian-clip-cleaner/releases/tag/0.1.0
  - Tag is `0.1.0` (no `v`) to match `manifest.json`, as Obsidian's plugin directory and BRAT expect; release title is "v0.1.0".
  - Assets: `main.js`, `manifest.json`, `styles.css`.
  - Built from `8ea2d8b`, which includes two fixes after the initial commit: image links with spaces converted to wikilink embeds, and metadata footers parsed in any order and subset.
- **2026-11-28: v0.1.1 released**: https://github.com/gkossinets/obsidian-clip-cleaner/releases/tag/0.1.1 (the fixes below).
- **2026-11-28, after 0.1.1**: the "Remove all images" switch now shows blocks where images share a block with text (an "images removed" tag and the text without images). Before, only image-only blocks were struck through, so in about a third of clippings with images the switch seemed to do nothing, though Apply did remove the images. An image on its own line followed by a short caption (up to 25 words, not a heading) is now removed with its caption. 25 is low on purpose, so a headshot with an author bio (often 30+ words) keeps the bio; text on the image's own line (drop caps, list icons, avatars) is never treated as a caption. In the owner's vault, 233 blocks are captioned images by this rule. Not yet released.
- **2026-11-28: presentability pass** (branch `presentability`): MIT LICENSE; `npm test` runs `node:test` unit tests on invented fixtures in `test/fixtures/`; `src/test.js` renamed to `src/dry-run.js`; README generalized and now says what goes to Gemini; `versions.json` added; repeated `Q:` / `A:` interview labels are no longer dropped as fragments; with "Keep related-article lists" on, a related-section heading now stays with its list (sponsored and advertising sections are still dropped whole). Default model `gemini-3.6-flash` is still listed as Stable by Google (newest Flash is `gemini-3.8-flash`).
- Repo is public, with a description and topics `obsidian-plugin`, `web-clipper`, `obsidian`, `markdown`.

## Release checklist

1. `python3 src/build.py` and confirm `main.js` has no uncommitted diff.
2. `npm test`, then `VAULT=... node src/dry-run.js` on sample notes.
3. Bump `version` in `manifest.json` (and add `versions.json` if submitting to the community directory).
4. `gh release create <version> main.js manifest.json styles.css --title "v<version>"`.

## Next steps

- Consider submitting to the Obsidian community plugin directory (needs `versions.json` and a PR to `obsidianmd/obsidian-releases`).
- Screenshot of the review dialog for the README (needs a run in a real vault with a fixture note).
- "Remove all images" misses HTML `<img>` tags and image URLs containing parentheses; an angle-bracket image link with spaces (`![](<a b.jpg>)`) is dropped as a "fragment" even with the switch off.
- Known limits are listed in README.md (pull quotes that are not verbatim, navigation link rows).
