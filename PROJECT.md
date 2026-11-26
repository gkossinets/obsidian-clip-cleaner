# Clip Cleaner — project notes

Plans, progress and decisions. See README.md for usage and design, CLAUDE.md (if present) for coding rules.

## Scope

Clip Cleaner cleans up web clippings in an Obsidian vault, one note at a time, through a review dialog. It handles:

- **Current clippings** from the official Obsidian Web Clipper or the MarkSnip Chrome extension (metadata in frontmatter). Usually clean, but sometimes a lot of page boilerplate sneaks in.
- **Old clippings** imported from other tools, e.g. notes converted from Evernote or Google Keep (metadata in a `Created:` / `Source:` / `Tags:` footer). These often contain captured page chrome, and Evernote imports in particular often contain broken image embeds.

**Personal comments are respected.** Blocks starting with `//` (the convention for your own notes at the top of a clipping) are never removed, never sent to Gemini, and are locked in the dialog. A `---` separator directly after them is kept too. Optionally (setting "Move leading // comments into frontmatter", off by default), the leading `//` comment is moved into a `comment` property; `//` comments elsewhere in the note always stay in place.

## Status

- **2026-11-26: v0.1.0 released** on GitHub: https://github.com/gkossinets/obsidian-clip-cleaner/releases/tag/0.1.0
  - Tag is `0.1.0` (no `v`) to match `manifest.json`, as Obsidian's plugin directory and BRAT expect; release title is "v0.1.0".
  - Assets: `main.js`, `manifest.json`, `styles.css`.
  - Built from `8ea2d8b`, which includes two fixes after the initial commit: image links with spaces converted to wikilink embeds, and metadata footers parsed in any order and subset.
- Repo is public, with a description and topics `obsidian-plugin`, `web-clipper`, `obsidian`, `markdown`.

## Release checklist

1. `python3 src/build.py` and confirm `main.js` has no uncommitted diff.
2. Run `VAULT=... node src/test.js` on sample notes.
3. Bump `version` in `manifest.json` (and add `versions.json` if submitting to the community directory).
4. `gh release create <version> main.js manifest.json styles.css --title "v<version>"`.

## Next steps

- Consider submitting to the Obsidian community plugin directory (needs `versions.json`, a LICENSE, and a PR to `obsidianmd/obsidian-releases`).
- Known limits are listed in README.md (pull quotes that are not verbatim, navigation link rows).
