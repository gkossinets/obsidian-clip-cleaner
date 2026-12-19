'use strict';
// Clip Cleaner core: pure functions, no Obsidian dependency (testable with node).
// Principle: text is never rewritten. Blocks are kept or dropped; the only edits
// are mechanical removals (broken embeds, empty links, image resize parameters) and formatting repairs.

const RE_FM = /^---\n([\s\S]*?)\n---\n?/;
const RE_IMG_MD = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g;
const RE_IMG_WIKI = /!\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/g;
const RE_IMG_SPACES = /!\[([^\]]*)\]\(\s*((?!<|[a-z][a-z0-9+.-]*:)[^)<>\n]*? [^)<>\n]*?\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?|heic|avif|pdf))\s*\)/gi;
// Size and rendering parameters of image CDNs (WordPress Photon and similar); none of them pick the image.
const RE_RESIZE_PARAM = /^(w|h|width|height|resize|fit|crop|quality|strip|ssl|zoom)=/i;
const RE_EMPTY_WIKI = /\[\[#?\|?\]\]/g;
const RE_COMMENT_ANCHOR = /\[[^\]]*\]\([^)]*#comments?[a-z]*\)/gi;
const RE_EMPTY_LINK = /(?<!!)\[\s*\]\([^)]*\)/g;
const RE_HR = /^\s*([-*_])(\s*\1){2,}\s*$/;
const JUNK = new Set(['menu','measure','advertisement','skip to content','skip to main content',
  'share','share this article','tweet','like','reply','print','save','close','loading...',
  'continue reading','email','related','related articles','related stories','sponsored','sponsored content','promoted','paid content','ad','ads','recommended','most popular','most read','trending','read more','read next','up next','more stories','see more','facebook','twitter','linkedin','open menu','close menu','search','subscribe','sign in','log in','credit']);

const PROMPTS = [
  /^(sign[- ]?up|subscribe|join)\b.{0,40}\b(newsletter|mailing list|inbox|updates)/,
  /newsletter (privacy|terms)/, /emails? may include promotional content/, /you (may|can) (opt out|unsubscribe)/,
  /\bi'?d like to donate\b/, /\breader donations\b/, /^support (us|our journalism|[a-z]+)$/,
  /^(already a subscriber|create (a )?free account|log in to continue)/, /^order reprints$/,
];
const RE_SHARE_URL = /sharer|intent\/tweet|share\?|mailto:|pinterest\.com\/pin|linkedin\.com\/(share|cws)|reddit\.com\/submit|whatsapp|addtoany|\/login\?|\/auth\/login/i;
function isShareBlock(raw) {
  const urls = [...raw.matchAll(/\]\(([^)\s]+)\)/g)].map(m => m[1]);
  if (!urls.length) return /^share$/i.test(raw.trim());
  const rest = normalize(raw).replace(/\b(save for later|share|save|facebook|twitter|email|linkedin|pinterest|reddit|whatsapp|print|log in|[a-z])\b/g, '').replace(/[\s|,.:]/g, '');
  return urls.every(u => RE_SHARE_URL.test(u)) && rest.length < 6;
}
const RE_RELATED = /^(related( (articles?|stories|posts|content|reading|links|coverage|topics))?|more (stories|articles|reading|from|in|on|about|like this|to (read|explore))\b.*|you (may|might) (also )?(like|enjoy|be interested)\b.*|recommended( for you| reading| stories| articles)?|read (next|more|this next)|what to read next|keep reading|most (popular|read|viewed|shared)\b.*|trending( now| stories)?|popular (now|stories|posts|articles)|editors'? picks|up next|latest (stories|articles|news)|around the web|from (our|the) (partners|sponsors)|sponsored( content| links| stories)?|advertisement)$/;
const isPrompt = n => n.length < 400 && PROMPTS.some(r => r.test(n));
// Ad-like section names match RE_RELATED too, but they are not "related articles" a user asked to keep.
const RE_AD_SECTION = /^(sponsored\b.*|advertisement|promoted|around the web|from (our|the) (partners|sponsors))$/;

function splitFrontmatter(text) {
  const m = text.match(RE_FM);
  if (!m) return { fm: null, body: text };
  return { fm: m[1], body: text.slice(m[0].length) };
}

function fmSource(fm) {
  if (!fm) return null;
  const m = fm.match(/^(?:source|url):\s*["']?(https?:\/\/[^"'\s]+)/mi);
  return m ? m[1] : null;
}

function domainOf(url) {
  const m = url && url.match(/^https?:\/\/(?:www\.)?([^\/?#:]+)/i);
  return m ? m[1].toLowerCase() : null;
}

// Trailing metadata footer written by older clippers/exporters: "Key: value" lines, in any order and
// any subset, optionally preceded by a --- or ---- line (blank lines allowed). Known fields (Created,
// Updated, Modified, Revised, Source/URL, Author, Tags) are metadata; other "Key: value" lines in the
// footer (e.g. "Also see: ...") stay in the body. Without the separator, the lines count as a footer
// only if one of them is a source URL. A non-URL "Source:" (a citation) is never treated as metadata.
const FOOTER_KEYS = /^(created|updated|modified|revised|source|url|author|tags):\s*(.*?)\s*$/i;
const FOOTER_ANY = /^[A-Z][A-Za-z ]{0,20}:\s*\S/;
function parseFooter(body) {
  const lines = body.replace(/\s+$/, '').split('\n');
  const meta = {}; const extra = []; let i = lines.length - 1; let known = 0;
  for (; i >= 0; i--) {
    const l = lines[i];
    if (/^\s*$/.test(l)) continue;
    const m = l.match(FOOTER_KEYS);
    if (m) { const k = m[1].toLowerCase() === 'url' ? 'source' : m[1].toLowerCase(); if (!(k in meta)) meta[k] = m[2]; known++; continue; }
    if (FOOTER_ANY.test(l) && !/^https?:/i.test(l)) { extra.unshift(l); continue; }
    break;
  }
  if (!known) return null;
  let start = i + 1; let sep = false;
  if (i >= 0 && /^\s*-{3,}\s*$/.test(lines[i])) { sep = true; start = i; }
  if (meta.source !== undefined && !/^https?:\/\//.test(meta.source)) return null;
  if (!sep && !meta.source) return null;
  return { meta, extra, rest: lines.slice(0, start).join('\n') + (extra.length ? '\n\n' + extra.join('\n') : ''),
    raw: '\n' + lines.slice(start).join('\n') };
}

// Identify note type and separate metadata from body.
function parseNote(text) {
  const { fm, body } = splitFrontmatter(text);
  const f = parseFooter(body);
  if (f && f.rest.trim()) {
    const src = f.meta.source || fmSource(fm);
    return { kind: src ? 'legacy' : 'other', fm, body: f.rest, meta: f.meta,
      footerRaw: f.raw, source: src || null };
  }
  const src = fmSource(fm);
  return { kind: src ? 'clipper' : 'other', fm, body, meta: null, footerRaw: '', source: src };
}

function splitBlocks(body) {
  const lines = body.split('\n');
  const blocks = []; let cur = []; let fence = null;
  const flush = () => { if (cur.length) { blocks.push(cur.join('\n')); cur = []; } };
  for (const line of lines) {
    const fm = line.match(/^\s*(```|~~~)/);
    if (fence) { cur.push(line); if (fm && fm[1] === fence) fence = null; continue; }
    if (fm) { fence = fm[1]; cur.push(line); continue; }
    if (/^\s*$/.test(line)) flush(); else cur.push(line);
  }
  flush();
  return blocks.map((raw, i) => ({ id: i, raw, text: raw, drop: false, reason: null,
    edits: [], rebuilt: false, suggested: false }));
}

function normalize(s) {
  return s.replace(RE_IMG_MD, ' ').replace(RE_IMG_WIKI, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '').replace(/[#*_`>\\]/g, '')
    .replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}
const words = s => (normalize(s).match(/\S+/g) || []).length;
const isHeading = s => /^#{1,6}\s/.test(s.trim()) && !s.trim().includes('\n');
const isImageOnly = s => /!\[/.test(s) && s.replace(/^\s*[-*+]\s*/gm, '').replace(RE_IMG_MD, '').replace(RE_IMG_WIKI, '').replace(/\[\s*\]\([^)]*\)/g, '').replace(/[\[\]]/g, '').trim() === '';

function slug(s) {
  return normalize(s).replace(/['"]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

// Related-article "cards" mangled by the clipper: rebuild as a clean link list
// from titles and URLs already present (no model involved).
function rebuildCards(blocks, keepRelated) {
  const matches = [];
  const used = new Set();
  blocks.forEach((b, i) => {
    if (b.raw.length > 400 || b.mine) return;
    const re = /(?:\]\(|^<)(https?:\/\/[^)\s>]+)[)>]/gm; let m;
    while ((m = re.exec(b.raw))) {
      const url = m[1];
      const seg = url.replace(/[?#].*$/, '').replace(/\/$/, '').split('/').pop() || '';
      const us = slug(decodeURIComponent(seg).replace(/\.html?$/, ''));
      // NYT-style card: bare autolink, then (image), then a headline heading
      if (/^</.test(m[0]) && m.index === 0 && seg.length >= 5) {
        let paired = false;
        for (let h = i + 1; h <= Math.min(blocks.length - 1, i + 2); h++) if (/^#{3,6}\s/.test(blocks[h].raw) && isHeading(blocks[h].raw) && !used.has(h)) {
          if (!matches.some(x => x.url === url)) matches.push({ t: h, u: i, title: normalizeTitle(blocks[h].raw), url, author: null });
          used.add(h); paired = true; break; }
        if (paired) continue;
      }
      if (us.length < 12 || !us.includes('-')) continue;
      const order = []; for (let j = i; j >= Math.max(0, i - 6); j--) order.push(j);
      for (let j = i + 1; j <= Math.min(blocks.length - 1, i + 3); j++) order.push(j);
      for (const j of order) {
        if (used.has(j)) continue;
        const cand = blocks[j].raw.split('\n').find(l => {
          const n = normalize(l); if (n.length < 10 || n.length > 200 || /\]\(|^<http/.test(l)) return false;
          const ls = slug(l); if (ls.length < 8) return false;
          return ls === us || (us.startsWith(ls) && ls.length / us.length >= 0.6) ||
                 (ls.startsWith(us) && us.length / ls.length >= 0.6);
        });
        if (cand) {
          let author = null;
          const nb = blocks[j + 1];
          if (nb && /^by\s+\S/i.test(nb.raw.trim()) && nb.raw.length < 80) author = nb.raw.trim();
          if (matches.some(m => m.url === url)) break;
          matches.push({ t: j, u: i, title: normalizeTitle(cand), url, author });
          used.add(j); break;
        }
      }
    }
  });
  if (matches.length < 2) return blocks;
  // group into runs
  const runs = []; let run = [matches[0]];
  for (let k = 1; k < matches.length; k++) {
    const prev = run[run.length - 1];
    if (Math.min(matches[k].t, matches[k].u) - Math.max(prev.t, prev.u) <= 8) run.push(matches[k]);
    else { runs.push(run); run = [matches[k]]; }
  }
  runs.push(run);
  const out = blocks.slice(); let offset = 0;
  for (const r of runs) {
    if (r.length < 2) continue;
    const start = Math.min(...r.map(m => Math.min(m.t, m.u)));
    let end = Math.max(...r.map(m => Math.max(m.t, m.u)));
    // absorb the trailing teaser / share-button blocks of the last card
    while (end + 1 < blocks.length && end - Math.max(...r.map(m => Math.max(m.t, m.u))) < 3 &&
           !isHeading(blocks[end + 1].raw) && (blocks[end + 1].raw.length < 300 || isShareBlock(blocks[end + 1].raw)) &&
           (/^share$/i.test(blocks[end + 1].raw.trim()) || /sharer|intent\/tweet|mailto:/.test(blocks[end + 1].raw) ||
            words(blocks[end + 1].raw) < 30)) end++;
    // cards whose URL slug doesn't match their headline (e.g. ".../10corner.html"): pair an autolink with the next heading
    for (let k = start; k <= end; k++) {
      const am = blocks[k].raw.match(/^<(https?:\/\/[^>\s]+)>/m);
      if (!am || r.some(m => m.url === am[1])) continue;
      for (let h = k + 1; h <= Math.min(end, k + 2); h++) if (isHeading(blocks[h].raw)) {
        r.push({ t: h, u: k, title: normalizeTitle(blocks[h].raw), url: am[1], author: null }); break; }
    }
    r.sort((a, b) => Math.min(a.t, a.u) - Math.min(b.t, b.u));
    const titles = new Set(r.map(m => m.t));
    if (blocks.slice(start, end + 1).some(b => b.mine)) continue;
    if (blocks.slice(start, end + 1).some((b, k) => (b.raw.length > 400 && !isShareBlock(b.raw)) || (isHeading(b.raw) && !titles.has(start + k)))) continue;
    for (let k = start; k <= end; k++) { blocks[k].drop = true; blocks[k].reason = keepRelated ? 'rebuilt as link list' : 'related articles'; }
    if (!keepRelated) continue;
    const text = r.map(m => `- [${m.title}](${m.url})` + (m.author ? ` (${m.author})` : '')).join('\n');
    out.splice(start + offset, 0, { id: 'L' + start, raw: '', text, drop: false, reason: null,
      edits: ['rebuilt from mangled link cards'], rebuilt: true, suggested: false });
    offset++;
  }
  return out;
}
function normalizeTitle(l) { return l.replace(/[*_#]/g, '').replace(/\s+/g, ' ').trim(); }

// Mechanical edits inside a block.
function cleanText(text, exists) {
  const edits = []; let t = text;
  const before = t;
  // Local image paths with spaces don't render as ![](...) in Obsidian; convert them to ![[...]]
  // first, so the missing-file check below sees the real path.
  t = t.replace(RE_IMG_SPACES, (all, alt, p) => {
    let path = p.trim(); try { path = decodeURIComponent(path); } catch (e) { /* keep as is */ }
    edits.push('image link fixed');
    return `![[${path}]]`;
  });
  // CDN resize parameters (WordPress "?w=300&h=223") clip a thumbnail; drop them, and other rendering
  // parameters ("quality=80&strip=all"), to get the original image.
  t = t.replace(RE_IMG_MD, (all, p) => {
    const m = /^(https?:[^?#]+)\?([^#]*)(#.*)?$/i.exec(p);
    if (!m) return all;
    const params = m[2].split('&');
    const kept = params.filter(q => !RE_RESIZE_PARAM.test(q));
    if (kept.length === params.length) return all;
    edits.push('image size removed');
    const url = m[1] + (kept.length ? '?' + kept.join('&') : '') + (m[3] || '');
    const at = all.lastIndexOf(p); // the URL, not alt text that happens to repeat it
    return all.slice(0, at) + url + all.slice(at + p.length);
  });
  t = t.replace(RE_IMG_MD, (all, p) => {
    if (/^https?:/i.test(p)) return all;
    let path; try { path = decodeURIComponent(p); } catch (e) { path = p; }
    if (/embedded\.\d+\.svg$/i.test(path) || !exists(path)) { edits.push('missing image'); return ''; }
    return all;
  });
  t = t.replace(RE_IMG_WIKI, (all, p) => (exists(p.trim()) ? all : (edits.push('missing image'), '')));
  t = t.replace(/(!\[[^\]|]*)\|\d+(?:x\d+)?\]\(/g, (all, a) => (edits.push('image size removed'), a + ']('));
  t = t.replace(RE_EMPTY_WIKI, () => (edits.push('empty link'), ''));
  t = t.replace(RE_COMMENT_ANCHOR, () => (edits.push('comment anchor'), ''));
  t = t.replace(RE_EMPTY_LINK, () => (edits.push('empty link'), ''));
  // Tab-indented prose renders as a code block; dedent it.
  const ls = t.split('\n');
  if (!/^\s*(```|~~~)/.test(t) && ls.some(l => /^\t+\S/.test(l))) {
    const prose = ls.filter(l => l.trim()).every(l => !/[;{}]\s*$/.test(l));
    if (prose) { t = ls.map(l => l.replace(/^\t+/, '')).join('\n'); edits.push('dedented'); }
  }
  t = t.split('\n').filter(l => l.trim() !== '' || false).join('\n');
  // Doubled heading text ("TitleTitle")
  t = t.replace(/^(#{1,6}\s+)(.+)$/gm, (all, h, s) => {
    const n = s.length; if (n % 2 === 0 && n > 10 && s.slice(0, n / 2) === s.slice(n / 2)) {
      edits.push('doubled title'); return h + s.slice(0, n / 2); }
    return all;
  });
  return { text: t, edits: t === before ? [] : [...new Set(edits)] };
}

// Boilerplate index: lines that recur across many clippings from one domain.
function buildIndex(entries, opts = {}) {
  const minNotes = opts.minNotes || 4, ratio = opts.ratio || 0.3, minCount = opts.minCount || 3;
  const byDomain = {};
  for (const e of entries) { if (!e.domain) continue; (byDomain[e.domain] = byDomain[e.domain] || []).push(e.body); }
  const index = {};
  for (const [d, bodies] of Object.entries(byDomain)) {
    if (bodies.length < minNotes) continue;
    const counts = new Map();
    for (const b of bodies) {
      const seen = new Set(b.split('\n').map(normalize).filter(l => l.length >= 2));
      for (const l of seen) counts.set(l, (counts.get(l) || 0) + 1);
    }
    const thr = Math.max(minCount, Math.ceil(ratio * bodies.length));
    const lines = [...counts].filter(([, c]) => c >= thr).map(([l]) => l);
    if (lines.length) index[d] = { n: bodies.length, lines };
  }
  return index;
}

function analyze(text, opts = {}) {
  const exists = opts.exists || (() => true);
  const note = parseNote(text);
  const domain = domainOf(note.source);
  const bp = new Set((opts.index && domain && opts.index[domain] && opts.index[domain].lines) || []);
  let blocks = splitBlocks(note.body);
  // Your own "// comment" blocks are never touched, never sent to Gemini, and locked in the dialog.
  for (const b of blocks) if (/^\s*\/\//.test(b.raw)) b.mine = true;
  { const first = blocks.findIndex(b => !b.mine);
    if (first > 0 && RE_HR.test(blocks[first].raw)) { blocks[first].mine = true; blocks[first].sep = true; } }
  blocks = rebuildCards(blocks, !!opts.keepRelated);
  const freq = new Map();
  for (const b of blocks) { const k = normalize(b.raw); if (k) freq.set(k, (freq.get(k) || 0) + 1); }
  const structural = t => (freq.get(normalize(t)) || 0) >= 3 && words(t) <= 4 && !JUNK.has(normalize(t));
  const mark = (b, r) => { if (!b.drop) { b.drop = true; b.reason = r; } };
  const label = n => n.replace(/[.:!]+$/, '');
  // With keepRelated, a "Related articles" heading stays with the list it introduces.
  const keptRelatedHeading = (b, n) => !!opts.keepRelated && isHeading(b.text) &&
    RE_RELATED.test(label(n)) && !RE_AD_SECTION.test(label(n));
  for (const b of blocks) {
    if (b.rebuilt || b.drop || b.mine) continue;
    const c = cleanText(b.raw, exists); b.text = c.text; b.edits = c.edits;
    const n = normalize(b.text);
    if (!b.text.trim()) mark(b, b.edits.length ? 'broken embeds only' : 'empty');
    else if (RE_HR.test(b.text)) continue;
    // A repeated short line with a letter in it is a label (an interview's "Q:" / "A:"), not a fragment.
    else if (!isImageOnly(b.text) && !(structural(b.raw) && /\p{L}/u.test(n)) && (n.match(/\p{L}/gu) || []).length <= 1 && (n.match(/\d/g) || []).length <= 1 && n.length < 20) mark(b, 'fragment');
    else if (JUNK.has(label(n)) && !keptRelatedHeading(b, n)) mark(b, 'page chrome');
    else if (isPrompt(n)) mark(b, 'subscription/donation prompt');
    else if (isShareBlock(b.text)) mark(b, 'share/login buttons');
    else if (bp.size) {
      const ls = b.text.split('\n').map(normalize).filter(Boolean);
      if (ls.length && ls.every(l => bp.has(l)) && !structural(b.raw)) { b.bp = true; mark(b, 'site boilerplate'); }
    }
  }
  // A recurring heading that introduces unique content (e.g. "About the authors") stays.
  blocks.forEach((b, i) => {
    if (b.bp && isHeading(b.text)) {
      const nx = blocks.slice(i + 1).find(x => !(x.drop && x.reason !== 'site boilerplate'));
      if (nx && !nx.drop) { b.drop = false; b.reason = null; }
    }
  });
  // Related/recommended sections: the heading and what follows, up to the next heading of the same
  // or higher level or a substantial paragraph (40+ words). With keepRelated, only sponsored/ad
  // sections go: the user asked to keep related articles, not advertising.
  blocks.forEach((b, i) => {
    if (b.rebuilt || !isHeading(b.raw)) return;
    const h = label(normalize(b.raw));
    if (!RE_RELATED.test(h)) return;
    if (opts.keepRelated && !RE_AD_SECTION.test(h)) return;
    const reason = opts.keepRelated ? 'sponsored section' : 'related section';
    const lvl = b.raw.trim().match(/^#+/)[0].length;
    if (!b.drop || b.reason !== 'related articles') { b.drop = true; b.reason = reason; }
    for (let k = i + 1, c = 0; k < blocks.length && c < 40; k++, c++) {
      const x = blocks[k]; if (x.rebuilt) continue;
      const m = x.raw.trim().match(/^(#{1,6})\s/);
      if (m && m[1].length <= lvl) break;
      if (!m && words(x.text) >= 40 && !isShareBlock(x.raw)) break;
      if (!x.drop) { x.drop = true; x.reason = reason; }
    }
  });
  // A dropped prompt heading takes its short blurb with it (max 3 blocks, stops at long text or a heading).
  blocks.forEach((b, i) => {
    if (!(b.drop && b.reason === 'subscription/donation prompt' && isHeading(b.text))) return;
    for (let k = i + 1, c = 0; k < blocks.length && c < 3; k++) {
      const x = blocks[k]; if (x.rebuilt) continue;
      if (isHeading(x.text) || words(x.text) >= 40) break;
      if (!x.drop) { x.drop = true; x.reason = 'follows dropped prompt'; } c++;
    }
  });
  // Duplicates within a short window, and pull quotes.
  const kept = blocks.filter(b => !b.drop);
  kept.forEach((b, i) => {
    const n = normalize(b.text); if (!n && !isImageOnly(b.text)) return;
    if (RE_HR.test(b.text) || structural(b.raw) || (words(b.text) < 3 && !isImageOnly(b.text))) return;
    const prev = kept.slice(0, i).reverse().find(x => !x.drop);
    if (prev && (isImageOnly(b.text) ? prev.text.trim() === b.text.trim() : normalize(prev.text) === n)) mark(b, 'duplicate');
  });
  const longs = blocks.filter(b => !b.drop && words(b.text) > 45 && !isHeading(b.text)).map(b => normalize(b.text));
  for (const b of blocks) {
    if (b.drop || isHeading(b.text) || /^\s*([-*+]|\d+\.)\s/.test(b.text) || isImageOnly(b.text)) continue;
    const w = words(b.text);
    if (w >= 6 && w <= 45) { const n = normalize(b.text); if (longs.some(L => L.length > n.length * 1.5 && L.includes(n))) mark(b, 'pull quote'); }
  }
  for (const b of blocks) if (b.mine) { b.drop = false; b.reason = null; b.edits = []; b.text = b.raw; }
  return { ...note, domain, blocks };
}

function stripImages(t) {
  return t.replace(/\[(!\[[^\]]*\]\([^)]*\))\]\([^)]*\)/g, '$1').replace(RE_IMG_MD, '').replace(RE_IMG_WIKI, '')
    .split('\n').filter(l => l.trim() && !/^\s*[-*+]\s*$/.test(l)).join('\n');
}
// What "remove all images" does to a block: 'drop' (nothing but images), 'caption' (an image
// followed by a short caption: both go), 'edit' (images removed, text stays), or null (no images).
// A caption sits on the lines after an image that has a line to itself. Text on the image's own
// line is something else (a drop cap, a list icon, an avatar before a name), so it stays.
// The word limit is low because a headshot followed by an author bio (30+ words) should stay.
const CAPTION_MAX_WORDS = 25;
function imageEffect(text) {
  if (!/!\[/.test(text)) return null;
  if (isImageOnly(text)) return 'drop';
  const s = stripImages(text);
  if (!s.trim()) return 'drop';
  if (s === text) return null;
  const firstLine = text.split('\n')[0];
  if (isImageOnly(firstLine) && !isHeading(s) && words(s) <= CAPTION_MAX_WORDS) return 'caption';
  return 'edit';
}
const yq = v => /^[\w\-:. ]*$/.test(v) && v.trim() === v ? v : JSON.stringify(v);

function assemble(res, opts = {}) {
  const convert = opts.convertFooter !== false;
  let kept = res.blocks.filter(b => !b.drop);
  const add = [];
  // Optionally move the leading "// comment" (and its separator) into a `comment` property.
  if (opts.commentsToFrontmatter && !(res.fm && /^comment:/m.test(res.fm))) {
    const lead = [];
    for (const b of kept) { if (b.mine) lead.push(b); else break; }
    const notes = lead.filter(b => !b.sep);
    if (notes.length) {
      const lines = notes.map(b => b.raw.split('\n').map(l => l.replace(/^\s*\/\/\s?/, '').trimEnd()).join('\n')).join('\n').split('\n');
      add.push(lines.length === 1 ? `comment: ${JSON.stringify(lines[0])}` : 'comment: |-\n' + lines.map(l => '  ' + l).join('\n'));
      kept = kept.slice(lead.length);
    }
  }
  let parts = kept.map(b => b.text);
  if (opts.stripImages) parts = parts.map((t, i) => kept[i].mine ? t : imageEffect(t) === 'caption' ? '' : stripImages(t)).filter(t => t.trim());
  // Items of one list that the clipper separated with blank lines are joined back together.
  const isList = t => { const ls = t.split('\n').filter(l => l.trim());
    return ls.length > 0 && /^\s*([-*+]|\d+[.)])\s+\S/.test(ls[0]) && ls.every(l => /^\s*([-*+]|\d+[.)])\s+\S/.test(l) || /^\s+\S/.test(l)); };
  let body = '';
  parts.forEach((t, i) => { body += i === 0 ? t : ((isList(parts[i - 1]) && isList(t)) ? '\n' : '\n\n') + t; });
  body = body.trim() + '\n';
  let footer = '';
  if (res.meta) {
    if (convert) {
      const keys = ['source', 'created', 'updated', 'modified', 'revised', 'author', 'tags'].filter(k => k in res.meta && res.meta[k] !== '');
      for (const k of keys) if (!(res.fm && new RegExp('^' + k + ':', 'm').test(res.fm))) add.push(`${k}: ${yq(res.meta[k])}`);
    } else footer = res.footerRaw + '\n';
  }
  const fmLines = [res.fm, ...add].filter(x => x !== null && x !== undefined && x !== '');
  const head = fmLines.length ? `---\n${fmLines.join('\n')}\n---\n` : '';
  return head + (footer ? body.trimEnd() + '\n' + footer : body);
}

// ---- LLM step: the model returns block IDs only. ----
function buildPrompt(res, title) {
  const list = res.blocks.filter(b => !b.drop && !b.mine).map(b => {
    const t = b.text.replace(/\s+/g, ' ');
    return `[${b.id}] (${words(b.text)}w) ${t.length > 220 ? t.slice(0, 220) + '…' : t}`;
  }).join('\n');
  return `You are cleaning a web page that was clipped into a Markdown note.
Title: ${title}
Source: ${res.source || 'unknown'}

Below are the note's blocks, each with an ID, a word count, and the start of its text.
Identify blocks that are not part of the article and should be removed. Be thorough:
navigation, menus, section labels and kickers; subscription, newsletter, membership and donation
prompts; advertisements, sponsored or promoted content, affiliate and product promos; "related",
"recommended", "more stories", "more in this series", "most popular", "trending" and "read next"
lists or teasers of other articles; cookie, privacy and legal notices; site-wide footers;
social sharing, like, save, print and login buttons; comment-form boilerplate (posting rules,
"write a comment"); image credits for decorative images; and leftover UI fragments.

KEEP (do not list): the article itself, including its title, standfirst, headings, captions,
quotations, lists, tables and footnotes; the byline and date; author bios; and the text of
reader comments. If a block mixes article text with chrome, keep it.

Return JSON only: {"drop":[{"id":<id>,"reason":"<3-6 words>"}]}

Blocks:
${list}`;
}

function applyLLM(res, json) {
  const out = (json && Array.isArray(json.drop)) ? json.drop : [];
  let n = 0;
  for (const d of out) {
    const b = res.blocks.find(x => String(x.id) === String(d.id));
    if (!b || b.drop || b.mine) continue;
    const reason = 'Gemini: ' + String(d.reason || 'chrome').slice(0, 60);
    // Safety: never auto-drop a substantial paragraph; mark it for the user to decide.
    if (words(b.text) > 50) { b.suggested = true; b.suggestReason = reason; continue; }
    b.drop = true; b.reason = reason; n++;
  }
  return n;
}

module.exports = { parseNote, splitBlocks, cleanText, buildIndex, analyze, assemble,
  buildPrompt, applyLLM, normalize, words, domainOf, isImageOnly, stripImages, imageEffect };
