'use strict';
// Unit tests for src/clean.js. Fixtures in test/fixtures/ are invented text, not real clippings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../src/clean.js');

const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
// Files named "missing…" stand in for images that are nowhere in the vault.
const exists = p => !/missing/.test(p);
const dropped = res => res.blocks.filter(b => b.drop && !b.rebuilt);
const textOf = b => b.text.split('\n')[0];

test('Web Clipper note: share buttons, newsletter prompt and its blurb, and a bare "Share" are dropped', () => {
  const res = C.analyze(fixture('clipper-share-newsletter.md'), { exists });
  assert.equal(res.kind, 'clipper');
  assert.equal(res.domain, 'example.com');
  assert.deepEqual(dropped(res).map(b => [textOf(b).slice(0, 20), b.reason]), [
    ['[Facebook](https://w', 'share/login buttons'],
    ['## Sign up for our w', 'subscription/donation prompt'],
    ['Get the best essays ', 'follows dropped prompt'],
    ['Share', 'page chrome'],
  ]);
  const kept = res.blocks.filter(b => !b.drop).map(textOf);
  assert.ok(kept.includes('# The Quiet Life of Moss'));
  assert.ok(kept.includes('By Ada Fernwood'), 'byline stays');
  assert.equal(kept.filter(t => t.startsWith('Moss has') || t.startsWith('Walkers')).length, 2, 'both article paragraphs stay');
});

test('legacy note: broken embeds and empty wikilinks are dropped, footer becomes frontmatter', () => {
  const res = C.analyze(fixture('legacy-evernote.md'), { exists });
  assert.equal(res.kind, 'legacy');
  assert.equal(res.source, 'https://example.org/history/lighthouse-keeping');
  assert.deepEqual(dropped(res).map(b => b.reason), ['broken embeds only', 'broken embeds only', 'broken embeds only']);
  const out = C.assemble(res);
  assert.match(out, /^---\nsource: "https:\/\/example\.org\/history\/lighthouse-keeping"\ncreated: 2019-05-02 10:15\nupdated: 2019-05-03 08:00\ntags: "history, sea"\n---\n# Notes on Lighthouse Keeping\n/);
  assert.doesNotMatch(out, /Source:|Created:|embedded\.1\.svg|missing-photo|\[\[#\|\]\]/);
});

test('legacy footer is kept in place when footer conversion is off', () => {
  const out = C.assemble(C.analyze(fixture('legacy-evernote.md'), { exists }), { convertFooter: false });
  assert.doesNotMatch(out, /^---\n/);
  assert.match(out, /\n---\nCreated: 2019-05-02 10:15\nUpdated: 2019-05-03 08:00\nSource: https:\/\/example\.org\/history\/lighthouse-keeping\nTags: history, sea\n$/);
});

test('footer-to-frontmatter never overwrites existing frontmatter keys', () => {
  const note = '---\nsource: https://example.org/original\ntitle: Kept\n---\n' +
    'Body paragraph with enough words to stand on its own.\n\n---\n' +
    'Created: 2020-01-01\nSource: https://example.org/footer\n';
  const res = C.analyze(note);
  assert.equal(res.kind, 'legacy');
  const out = C.assemble(res);
  assert.match(out, /^---\nsource: https:\/\/example\.org\/original\ntitle: Kept\ncreated: 2020-01-01\n---\n/);
  assert.doesNotMatch(out, /example\.org\/footer/);
});

test('a non-URL Source: line is a citation, not a footer', () => {
  const res = C.analyze('Paragraph one with some words.\n\nSource: Field Guide to Ferns, p. 12\n');
  assert.equal(res.kind, 'other');
  assert.match(C.assemble(res), /Source: Field Guide to Ferns, p\. 12\n$/);
});

test('// comments are protected wherever they are, with the separator after the leading one', () => {
  const res = C.analyze(fixture('comments.md'), { exists });
  const mine = res.blocks.filter(b => b.mine);
  assert.deepEqual(mine.map(textOf), [
    '// Try the cold overnight proof next weekend.',
    '---',
    '// Note to self: this part about steam matters most.',
  ]);
  assert.ok(mine.every(b => !b.drop && b.text === b.raw && b.edits.length === 0));
  assert.ok(mine[1].sep, 'the --- after the leading comment is marked as its separator');
  assert.deepEqual(dropped(res).map(b => b.reason), ['page chrome'], 'only the "Share" line goes');
  const out = C.assemble(res);
  assert.ok(out.includes('// Try the cold overnight proof next weekend.\n// Compare with the recipe in the green notebook.\n\n---\n\n# Why Bread Rises'));
  assert.ok(out.includes('// Note to self: this part about steam matters most.'));
});

test('// comments are never sent to Gemini and Gemini cannot drop them', () => {
  const res = C.analyze(fixture('comments.md'), { exists });
  const prompt = C.buildPrompt(res, 'Why Bread Rises');
  assert.doesNotMatch(prompt, /\/\/ Try the cold|\/\/ Note to self/);
  const mineIds = res.blocks.filter(b => b.mine).map(b => b.id);
  assert.equal(C.applyLLM(res, { drop: mineIds.map(id => ({ id, reason: 'chrome' })) }), 0);
  assert.ok(res.blocks.filter(b => b.mine).every(b => !b.drop));
});

test('leading // comment moves into a comment property only when asked; later comments stay in place', () => {
  const res = C.analyze(fixture('comments.md'), { exists });
  const out = C.assemble(res, { commentsToFrontmatter: true });
  assert.match(out, /^---\ntitle: "Why Bread Rises"\nsource: "https:\/\/example\.net\/kitchen\/why-bread-rises"\ncomment: \|-\n  Try the cold overnight proof next weekend\.\n  Compare with the recipe in the green notebook\.\n---\n# Why Bread Rises\n/);
  assert.ok(out.includes('\n// Note to self: this part about steam matters most.\n'));
});

test('speaker labels repeated 3+ times survive even when they are in the site boilerplate index', () => {
  const index = { 'example.com': { n: 10, lines: ['interviewer', 'marta lind'] } };
  const res = C.analyze(fixture('interview.md'), { exists, index });
  assert.deepEqual(dropped(res), []);
  assert.equal(res.blocks.filter(b => b.text === 'INTERVIEWER').length, 3);
  assert.equal(res.blocks.filter(b => b.text === 'MARTA LIND').length, 3);
  // Control: the same label used once is dropped as boilerplate, so the safeguard is what keeps it above.
  const once = C.analyze('---\nsource: https://example.com/x\n---\nINTERVIEWER\n\nOne answer with several real words in it.\n', { index });
  assert.equal(once.blocks[0].reason, 'site boilerplate');
});

test('single-letter speaker labels (Q:, A:) repeated 3+ times are not dropped as fragments', () => {
  const res = C.analyze(fixture('interview-qa.md'), { exists });
  assert.deepEqual(dropped(res), []);
  assert.equal(res.blocks.filter(b => b.text === 'Q:').length, 3);
  assert.equal(res.blocks.filter(b => b.text === 'A:').length, 3);
  // Control: a one-off label-like fragment is still dropped.
  const once = C.analyze('Q:\n\nSome real text with several words in it.\n');
  assert.equal(once.blocks[0].reason, 'fragment');
});

test('a related-articles section is dropped, or kept with keepRelated', () => {
  const res = C.analyze(fixture('related-cards.md'), { exists });
  assert.deepEqual(dropped(res).map(b => [textOf(b), b.reason]), [
    ['## Related articles', 'related section'],
    ['- [Why the Sea Is Salty](https://example.com/science/why-the-sea-is-salty)', 'related section'],
  ]);
  const kept = C.analyze(fixture('related-cards.md'), { exists, keepRelated: true });
  assert.ok(kept.blocks.some(b => !b.drop && b.text.startsWith('- [Why the Sea Is Salty]')));
  assert.deepEqual(dropped(kept), [], 'the section heading stays with its list');
});

test('with keepRelated, a sponsored section is still dropped whole, up to the next heading', () => {
  const note = '---\nsource: https://example.com/x\n---\nAn article paragraph with enough words to count.\n\n' +
    '## Sponsored\n\n- [Buy a Kettle](https://ads.example.com/kettle)\n\n## Afterword\n\nThe article goes on here.\n';
  const res = C.analyze(note, { keepRelated: true });
  assert.deepEqual(dropped(res).map(b => [textOf(b), b.reason]), [
    ['## Sponsored', 'sponsored section'],
    ['- [Buy a Kettle](https://ads.example.com/kettle)', 'sponsored section'],
  ]);
});

test('mangled related-article cards are rebuilt as a link list from titles and URLs already in the note', () => {
  const res = C.analyze(fixture('mangled-cards.md'), { exists, keepRelated: true });
  const rebuilt = res.blocks.filter(b => b.rebuilt);
  assert.equal(rebuilt.length, 1);
  assert.equal(rebuilt[0].text,
    '- [How Glaciers Carve Valleys](https://example.com/geo/how-glaciers-carve-valleys)\n' +
    '- [The Hidden Life of Estuaries](https://example.com/geo/the-hidden-life-of-estuaries)');
  assert.ok(dropped(res).every(b => b.reason === 'rebuilt as link list'));
  const without = C.analyze(fixture('mangled-cards.md'), { exists });
  assert.equal(without.blocks.filter(b => b.rebuilt).length, 0);
  assert.equal(dropped(without).length, 6);
  assert.ok(dropped(without).every(b => b.reason === 'related articles'));
});

test('Gemini may not drop a paragraph over 50 words on its own; it is flagged instead', () => {
  const res = C.analyze(fixture('clipper-share-newsletter.md'), { exists });
  const long = res.blocks.find(b => b.text.startsWith('Moss has'));
  const byline = res.blocks.find(b => b.text === 'By Ada Fernwood');
  assert.ok(C.words(long.text) > 50);
  const n = C.applyLLM(res, { drop: [{ id: long.id, reason: 'promo' }, { id: byline.id, reason: 'author box' }, { id: 999 }] });
  assert.equal(n, 1);
  assert.ok(!long.drop && long.suggested);
  assert.ok(byline.drop && byline.reason === 'Gemini: author box');
});

test('assemble() never alters the text of kept blocks', () => {
  for (const name of fs.readdirSync(path.join(__dirname, 'fixtures'))) {
    const original = fixture(name);
    for (const opts of [{}, { keepRelated: true }]) {
      const res = C.analyze(original, { exists, ...opts });
      const out = C.assemble(res);
      for (const b of res.blocks.filter(x => !x.drop)) {
        assert.ok(out.includes(b.text), `${name}: kept block ${b.id} appears verbatim`);
        // Kept blocks that were not rebuilt or mechanically edited must be byte-identical to the source.
        if (!b.rebuilt && !b.edits.length) assert.ok(original.includes(b.text), `${name}: block ${b.id} is unchanged source text`);
      }
    }
  }
});

test('imageEffect() says what "remove all images" does to a block: drop it, drop it with its caption, edit it, or nothing', () => {
  assert.equal(C.imageEffect('![](https://example.com/a.jpg)'), 'drop');
  assert.equal(C.imageEffect('- ![](a.jpg)\n- ![](b.jpg)'), 'drop');
  assert.equal(C.imageEffect('[![](https://example.com/a.jpg)](https://example.com/page)'), 'drop');
  // An image followed by a short caption goes with its caption.
  assert.equal(C.imageEffect('![](a.jpg)\nA heron on the riverbank at dawn. Photo: J. Doe'), 'caption');
  assert.equal(C.imageEffect('[![](a.jpg)](https://example.com/page)\nA heron on the riverbank at dawn.'), 'caption');
  // Text on the image's own line is not a caption: a drop cap, a list icon, an avatar before a name.
  assert.equal(C.imageEffect('![](illum-I.jpg)n an interview about rivers, the author said little.'), 'edit');
  assert.equal(C.imageEffect('* ![](icon.png) This article incorporates text from a public domain source.'), 'edit');
  // Longer text, headings and text before the image stay; only the image goes.
  const bio = 'Mira Holt is a professor of hydrology at a small northern college and the author, most recently, of a book about rivers, floods and the towns that live beside them.';
  assert.ok(C.words(bio) > 25);
  assert.equal(C.imageEffect('![](headshot.jpg)\n' + bio), 'edit');
  assert.equal(C.imageEffect('# ![](icon.png) A Heading'), 'edit');
  assert.equal(C.imageEffect('Some text before the picture.\n![](a.jpg)'), 'edit');
  assert.equal(C.imageEffect('Plain text with no images.'), null);
});

test('assemble() with stripImages drops captioned images whole and keeps text around other images', () => {
  const note = 'Intro paragraph with several words.\n\n![](a.jpg)\nA heron on the riverbank at dawn.\n\n' +
    'Some text before the picture.\n![](b.jpg)\n';
  const res = C.analyze(note);
  assert.equal(C.assemble(res, { stripImages: true }), 'Intro paragraph with several words.\n\nSome text before the picture.\n');
  assert.equal(C.assemble(res), note, 'without the switch nothing changes');
});

test('resize and rendering parameters are stripped from remote image URLs, other query parameters stay', () => {
  const note = 'Intro paragraph with several words.\n\n' +
    '[![mill](https://example.files.wordpress.com/2015/08/mill.jpg?w=300&h=223)](https://example.files.wordpress.com/2015/08/mill.jpg)\n\n' +
    '![](https://cdn.example.com/a.png?id=7&w=640)\n\n' +
    '![](https://cdn.example.com/b.png?id=7)\n\n' +
    '![](https://qz.files.wordpress.com/2018/01/window.jpg?quality=80&strip=all&ssl=1&zoom=2&w=1600)\n';
  const res = C.analyze(note, { exists });
  const texts = res.blocks.map(b => b.text);
  assert.ok(texts.includes('[![mill](https://example.files.wordpress.com/2015/08/mill.jpg)](https://example.files.wordpress.com/2015/08/mill.jpg)'));
  assert.ok(texts.includes('![](https://cdn.example.com/a.png?id=7)'));
  assert.ok(texts.includes('![](https://cdn.example.com/b.png?id=7)'), 'non-size parameters are untouched');
  assert.ok(texts.includes('![](https://qz.files.wordpress.com/2018/01/window.jpg)'), 'rendering parameters go too');
  assert.deepEqual(res.blocks.find(b => b.text.includes('mill.jpg')).edits, ['image size removed']);
  assert.deepEqual(res.blocks.find(b => b.text.includes('b.png')).edits, []);
});
