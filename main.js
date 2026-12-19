'use strict';
const { Plugin, Modal, Notice, PluginSettingTab, Setting, requestUrl, MarkdownView, TFile } = require('obsidian');
const C = (function () { const module = { exports: {} }; 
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
 return module.exports; })();

const DEFAULTS = { apiKey: '', model: 'gemini-3.6-flash', convertFooter: true, autoGemini: false, keepRelated: false, commentsToFrontmatter: false,
  index: null, indexBuiltAt: 0 };

class ClipCleanerPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.addCommand({ id: 'clean-current', name: 'Clean up current clipping',
      checkCallback: c => this.withFile(c, f => this.run(f, false)) });
    this.addCommand({ id: 'clean-current-gemini', name: 'Clean up current clipping (with Gemini)',
      checkCallback: c => this.withFile(c, f => this.run(f, true)) });
    this.addCommand({ id: 'rebuild-index', name: 'Rebuild site boilerplate index',
      callback: () => this.buildIndex(true) });
    this.registerEvent(this.app.workspace.on('file-menu', (menu, file) => {
      if (file instanceof TFile && file.extension === 'md')
        menu.addItem(i => i.setTitle('Clean up clipping').setIcon('eraser').onClick(() => this.run(file, false)));
    }));
    this.addSettingTab(new ClipCleanerSettings(this.app, this));
  }

  withFile(checking, fn) {
    const f = this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') return false;
    if (!checking) fn(f);
    return true;
  }

  async save() { await this.saveData(this.settings); }

  existsFn() {
    const names = new Set(this.app.vault.getFiles().map(f => f.name));
    return p => names.has(String(p).split('/').pop());
  }

  async buildIndex(force) {
    if (this.settings.index && !force) return this.settings.index;
    const n = new Notice('Clip Cleaner: indexing site boilerplate…', 0);
    const entries = [];
    try {
      for (const f of this.app.vault.getMarkdownFiles()) {
        const t = await this.app.vault.cachedRead(f);
        const p = C.parseNote(t); const d = C.domainOf(p.source);
        if (d) entries.push({ domain: d, body: p.body });
      }
      this.settings.index = C.buildIndex(entries);
      this.settings.indexBuiltAt = Date.now();
      await this.save();
    } finally { n.hide(); }
    if (force) new Notice(`Clip Cleaner: indexed ${entries.length} clippings; ${Object.keys(this.settings.index).length} sites have recurring boilerplate.`);
    return this.settings.index;
  }

  currentText(file) {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    if (view && view.file && view.file.path === file.path && view.getMode() === 'source') return { view, text: view.editor.getValue() };
    return { view: null, text: null };
  }

  async run(file, withGemini) {
    const index = await this.buildIndex(false);
    let { view, text } = this.currentText(file);
    if (text === null) text = await this.app.vault.read(file);
    const res = C.analyze(text, { exists: this.existsFn(), index, keepRelated: this.settings.keepRelated });
    const m = new CleanModal(this.app, this, file, text, res);
    m.open();
    if (withGemini || this.settings.autoGemini) m.askGemini();
  }

  async callGemini(prompt) {
    const key = this.settings.apiKey.trim();
    if (!key) throw new Error('No Gemini API key set (Settings → Clip Cleaner).');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.settings.model.trim())}:generateContent`;
    const r = await requestUrl({ url, method: 'POST', throw: false,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json' } }) });
    if (r.status !== 200) {
      let msg = ''; try { msg = r.json.error.message; } catch (e) { msg = String(r.text).slice(0, 200); }
      if (r.status === 404) msg += ' (check the model name in settings)';
      throw new Error(`Gemini ${r.status}: ${msg}`);
    }
    const parts = (((r.json.candidates || [])[0] || {}).content || {}).parts || [];
    const out = parts.map(p => p.text || '').join('').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    return JSON.parse(out);
  }

  async listModels() {
    const key = this.settings.apiKey.trim();
    if (!key) throw new Error('No Gemini API key set.');
    const names = []; let token = '';
    for (let page = 0; page < 10; page++) {
      const url = 'https://generativelanguage.googleapis.com/v1beta/models' + (token ? '?pageToken=' + encodeURIComponent(token) : '');
      const r = await requestUrl({ url, headers: { 'x-goog-api-key': key }, throw: false });
      if (r.status !== 200) {
        let msg = ''; try { msg = r.json.error.message; } catch (e) { msg = String(r.text || '').slice(0, 200); }
        throw new Error(`Gemini ${r.status}: ${msg}`);
      }
      for (const m of (r.json.models || []))
        if ((m.supportedGenerationMethods || []).includes('generateContent')) names.push(m.name.replace(/^models\//, ''));
      token = r.json.nextPageToken; if (!token) break;
    }
    return names.filter(n => /flash/.test(n));
  }

  async apply(file, original, newText) {
    const { view, text } = this.currentText(file);
    if (view && text === original) {
      const ed = view.editor; const last = ed.lastLine();
      ed.replaceRange(newText, { line: 0, ch: 0 }, { line: last, ch: ed.getLine(last).length });
      return 'editor';
    }
    let changed = false;
    await this.app.vault.process(file, cur => { if (cur !== original) { changed = true; return cur; } return newText; });
    if (changed) throw new Error('The note changed while the dialog was open; nothing was written. Run the cleanup again.');
    return 'file';
  }
}

class CleanModal extends Modal {
  constructor(app, plugin, file, original, res) {
    super(app); this.plugin = plugin; this.file = file; this.original = original; this.res = res;
    this.stripImages = false; this.onlyChanges = false; this.busy = false;
  }
  onOpen() {
    this.modalEl.addClass('clip-cleaner-modal');
    this.titleEl.setText('Clean up: ' + this.file.basename);
    const c = this.contentEl; c.empty();
    const kindLabel = { legacy: 'Legacy clipping (footer metadata)', clipper: 'Web Clipper note', other: 'Not recognized as a clipping' }[this.res.kind];
    const info = c.createDiv({ cls: 'cc-info' });
    info.createSpan({ text: kindLabel + (this.res.domain ? ' · ' + this.res.domain : '') });
    if (this.res.kind === 'other')
      c.createDiv({ cls: 'cc-warn', text: 'This note has no source URL; it may be your own writing. Review carefully before applying.' });
    this.summaryEl = c.createDiv({ cls: 'cc-summary' });
    this.statusEl = c.createDiv({ cls: 'cc-status' });
    const bar = c.createDiv({ cls: 'cc-bar' });
    new Setting(bar).setClass('cc-inline')
      .addButton(b => { this.geminiBtn = b; b.setButtonText('Ask Gemini').onClick(() => this.askGemini()); })
      .addToggle(t => t.setTooltip('Remove all images').setValue(false).onChange(v => { this.stripImages = v; this.render(); }))
      .addExtraButton(e => e.setIcon('filter').setTooltip('Show only blocks being removed or edited').onClick(() => { this.onlyChanges = !this.onlyChanges; this.render(); }))
      .addExtraButton(e => e.setIcon('external-link').setTooltip('Open source page (to reclip)').onClick(() => {
        if (this.res.source) window.open(this.res.source); else new Notice('No source URL in this note.'); }));
    bar.createSpan({ cls: 'cc-hint', text: 'Toggle: remove all images · click a block to keep/remove it' });
    this.listEl = c.createDiv({ cls: 'cc-list' });
    const foot = c.createDiv({ cls: 'cc-foot' });
    new Setting(foot)
      .addButton(b => b.setButtonText('Cancel').onClick(() => this.close()))
      .addButton(b => b.setButtonText('Apply').setCta().onClick(() => this.doApply()));
    this.render();
  }
  // Blocks the image switch removes whole: images only, or an image with a short caption.
  isImg(b) { return !b.mine && ['drop', 'caption'].includes(C.imageEffect(b.text)); }
  // Blocks where the image switch removes images but keeps the text (headings with icons, longer paragraphs).
  imgEdited(b) { return this.stripImages && !b.mine && !b.drop && C.imageEffect(b.text) === 'edit'; }
  isLeading(b) { for (const x of this.res.blocks) { if (x === b) return true; if (!x.mine && !x.drop) return false; } return false; }
  effectiveDrop(b) { return b.drop || (this.stripImages && this.isImg(b)); }
  render() {
    const blocks = this.res.blocks;
    const drops = blocks.filter(b => this.effectiveDrop(b) && !b.rebuilt);
    const keptChars = C.assemble(this.res, { convertFooter: this.plugin.settings.convertFooter, commentsToFrontmatter: this.plugin.settings.commentsToFrontmatter, stripImages: this.stripImages }).length;
    this.summaryEl.setText(`Removing ${drops.length} of ${blocks.filter(b => !b.rebuilt).length} blocks · ${this.original.length.toLocaleString()} → ${keptChars.toLocaleString()} characters`
      + (blocks.some(b => b.suggested && !b.drop) ? ' · Gemini flagged long paragraphs (kept; click to remove)' : ''));
    const l = this.listEl; l.empty();
    for (const b of blocks) {
      const dropped = this.effectiveDrop(b);
      const imgEdit = this.imgEdited(b);
      if (this.onlyChanges && !dropped && !b.edits.length && !b.suggested && !imgEdit) continue;
      const row = l.createDiv({ cls: 'cc-block' + (dropped ? ' cc-drop' : '') + (b.rebuilt ? ' cc-rebuilt' : '') + (b.suggested && !b.drop ? ' cc-suggest' : '') });
      const meta = row.createDiv({ cls: 'cc-meta' });
      if (b.mine) meta.createSpan({ cls: 'cc-tag cc-tag-mine', text: b.sep ? 'separator after your comment' : (this.plugin.settings.commentsToFrontmatter && this.isLeading(b) ? 'your comment → comment property' : 'your comment (protected)') });
      else if (dropped) meta.createSpan({ cls: 'cc-tag cc-tag-drop', text: b.drop ? b.reason : C.imageEffect(b.text) === 'caption' ? 'image and caption removed' : 'all images removed' });
      else if (b.suggested) meta.createSpan({ cls: 'cc-tag cc-tag-suggest', text: (b.suggestReason || 'Gemini') + ' (kept)' });
      for (const e of b.edits) meta.createSpan({ cls: 'cc-tag', text: e });
      if (imgEdit) meta.createSpan({ cls: 'cc-tag', text: 'images removed' });
      const shown = (dropped && b.raw ? b.raw : imgEdit ? C.stripImages(b.text) : b.text) || '';
      row.createDiv({ cls: 'cc-text', text: shown.length > 600 ? shown.slice(0, 600) + ' …' : shown });
      if (b.mine) { row.addClass('cc-mine'); continue; }
      row.onclick = () => {
        if (b.drop) { b.drop = false; b.prevReason = b.reason; b.reason = null; b.userKept = true; }
        else { b.drop = true; b.reason = b.suggested ? (b.suggestReason || 'removed by you') : (b.prevReason || 'removed by you'); }
        this.render();
      };
    }
  }
  async askGemini() {
    if (this.busy) return; this.busy = true;
    this.geminiBtn && this.geminiBtn.setDisabled(true);
    this.statusEl.setText('Asking Gemini…');
    try {
      const json = await this.plugin.callGemini(C.buildPrompt(this.res, this.file.basename));
      const before = this.res.blocks.filter(b => b.userKept).map(b => b.id);
      const n = C.applyLLM(this.res, json);
      // blocks you kept by hand stay kept
      for (const b of this.res.blocks) if (before.includes(b.id) && b.drop && b.reason.startsWith('Gemini')) { b.drop = false; b.reason = null; }
      const s = this.res.blocks.filter(b => b.suggested && !b.drop).length;
      this.statusEl.setText(`Gemini marked ${n} more block${n === 1 ? '' : 's'} as page chrome` + (s ? `; ${s} long paragraph${s === 1 ? '' : 's'} flagged but kept.` : '.'));
    } catch (e) {
      this.statusEl.setText(String(e.message || e)); console.error('Clip Cleaner', e);
    } finally { this.busy = false; this.geminiBtn && this.geminiBtn.setDisabled(false); this.render(); }
  }
  async doApply() {
    const out = C.assemble(this.res, { convertFooter: this.plugin.settings.convertFooter, commentsToFrontmatter: this.plugin.settings.commentsToFrontmatter, stripImages: this.stripImages });
    if (out === this.original) { new Notice('Nothing to change.'); this.close(); return; }
    try {
      const where = await this.plugin.apply(this.file, this.original, out);
      new Notice(`Cleaned ${this.file.basename}` + (where === 'editor' ? ' (Cmd+Z to undo)' : ' (File recovery has the previous version)'));
      this.close();
    } catch (e) { this.statusEl.setText(String(e.message || e)); }
  }
  onClose() { this.contentEl.empty(); }
}

class ClipCleanerSettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const c = this.containerEl; c.empty(); const s = this.plugin.settings;
    new Setting(c).setName('Gemini API key').setDesc('From Google AI Studio. Stored in this plugin\'s data.json inside your vault.')
      .addText(t => { t.inputEl.type = 'password'; t.setValue(s.apiKey).onChange(async v => { s.apiKey = v; await this.plugin.save(); }); });
    new Setting(c).setName('Model').setDesc('Gemini model id. "List models" shows the Flash models your key can use.')
      .addText(t => t.setValue(s.model).onChange(async v => { s.model = v; await this.plugin.save(); }))
      .addButton(b => b.setButtonText('List models').onClick(async () => {
        try { const ms = await this.plugin.listModels(); new Notice(ms.length ? ms.join('\n') : 'No Flash models found', 15000); }
        catch (e) { new Notice(String(e.message || e), 15000); } }));
    new Setting(c).setName('Ask Gemini automatically').setDesc('Run the Gemini pass every time the cleanup dialog opens.')
      .addToggle(t => t.setValue(s.autoGemini).onChange(async v => { s.autoGemini = v; await this.plugin.save(); }));
    new Setting(c).setName('Keep related-article lists').setDesc('Off: "related", "more stories" and recommendation sections are removed. On: mangled related-article cards are rebuilt as a plain link list and related sections are left alone. Sponsored and advertising sections are removed either way.')
      .addToggle(t => t.setValue(s.keepRelated).onChange(async v => { s.keepRelated = v; await this.plugin.save(); }));
    new Setting(c).setName('Move leading // comments into frontmatter').setDesc('Off: your // comments stay at the top of the note, untouched. On: the leading comment (and the --- separator after it) becomes a "comment" property. Comments elsewhere in the note always stay in place.')
      .addToggle(t => t.setValue(s.commentsToFrontmatter).onChange(async v => { s.commentsToFrontmatter = v; await this.plugin.save(); }));
    new Setting(c).setName('Move legacy footer into frontmatter').setDesc('Turns the "Created / Updated / Source" footer into source, created and updated properties.')
      .addToggle(t => t.setValue(s.convertFooter).onChange(async v => { s.convertFooter = v; await this.plugin.save(); }));
    const n = s.index ? Object.keys(s.index).length : 0;
    new Setting(c).setName('Site boilerplate index')
      .setDesc(s.indexBuiltAt ? `${n} sites with recurring boilerplate · built ${new Date(s.indexBuiltAt).toLocaleDateString()}` : 'Not built yet; builds on first use.')
      .addButton(b => b.setButtonText('Rebuild').onClick(async () => { await this.plugin.buildIndex(true); this.display(); }));
  }
}

module.exports = ClipCleanerPlugin;
