'use strict';
const { Plugin, Modal, Notice, PluginSettingTab, Setting, requestUrl, MarkdownView, TFile } = require('obsidian');
const C = (function () { const module = { exports: {} }; /*__CLEAN__*/ return module.exports; })();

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
