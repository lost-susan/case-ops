/* CASE-OPS app, wired to the real API. DOM is built only with createElement/append (text nodes), never from markup
   strings, so file names and extracted evidence text cannot inject HTML or script.
   PRD rule: every insight on screen carries a source line id; clicking it loads the raw proof from the server. */
(() => {
  'use strict';

  const Core = window.CaseOpsCore;
  const Adapt = window.CaseOpsAdapt;
  const { createApi, ApiError } = window.CaseOpsApi;
  const api = createApi({ onUnauthorized: () => location.replace('./') });

  const MAX_BYTES = 100 * 1024 * 1024;
  const MAX_QUEUE = 50;
  const POLL_MS = 1500;
  const POLL_LIMIT_MS = 5 * 60 * 1000;
  const WAVE = [28, 44, 62, 35, 80, 92, 54, 40, 72, 88, 60, 48, 95, 76, 52, 66, 84, 42, 38, 70, 90, 64, 50, 78, 86, 46, 36, 68, 82, 58, 42, 74, 60, 48, 32, 24];
  const SECTIONS = ['intake', 'timeline', 'conflicts', 'deadlines'];
  const LAST_CASE_KEY = 'caseops.lastCase';

  /* ---------- helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const h = (tag, attrs, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) n.setAttribute(k, v === true ? '' : v);
    for (const kid of kids.flat()) if (kid != null) n.append(kid);
    return n;
  };
  const badge = (tone, text) => h('span', { class: 'badge ' + tone }, text);
  const fmtSec = (s) => { const t = Math.max(0, Math.floor(s)); return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0'); };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const STATUS = { conflict: ['err', 'Conflict'], verified: ['ok', 'Verified'], pending: ['warn', 'Pending review'] };
  const store = {
    get() { try { return localStorage.getItem(LAST_CASE_KEY); } catch { return null; } },
    set(v) { try { localStorage.setItem(LAST_CASE_KEY, v); } catch { /* storage unavailable: fine */ } },
  };

  const state = {
    user: null, cases: [], caseId: null, title: '', docket: '', tz: 'America/New_York',
    summary: null, files: [], events: [], contras: [], deadlines: [], audit: [], hits: [],
    view: 'all', tl: 'all', q: '', zoom: 1,
    activeLine: null, proof: null, sel: null, pins: [], dlLine: null,
    queue: [], running: false, done: false, gen: 0,
  };
  const fmtAt = (iso) => Core.formatInZone(iso, state.tz);
  const hasCase = () => state.caseId !== null;

  const el = {
    sidebar: $('#sidebar'), topbar: $('#topbar'), main: $('#main'), stream: $('#stream'),
    proof: $('#proof'), scrim: $('#scrim'), menuBtn: $('#menu-btn'), proofClose: $('#proof-close'),
    dlg: $('#upload-dlg'), docLines: $('#doc-lines'), wave: $('#wave'), banner: $('#banner'),
  };
  const dockedMQ = matchMedia('(min-width: 1280px)');
  const wideMQ = matchMedia('(min-width: 1024px)');

  /* ---------- notices ---------- */
  let bannerTimer = null;
  function notify(msg, tone = 'err') {
    clearTimeout(bannerTimer);
    el.banner.textContent = msg;
    el.banner.className = 'banner' + (tone === 'ok' ? ' ok' : '');
    el.banner.hidden = false;
    if (tone === 'ok') bannerTimer = setTimeout(() => { el.banner.hidden = true; }, 6000);
  }
  const clearNotice = () => { clearTimeout(bannerTimer); el.banner.hidden = true; };
  const errText = (e) => (e instanceof ApiError ? (e.status === 403 ? 'You do not have permission to do that in this case.' : e.detail) : 'Something went wrong.');
  function fail(e) {
    if (e && e.name === 'AbortError') return;
    console.error(e);
    notify(errText(e));
  }

  /* ---------- derived data ---------- */
  const locFor = (proof, line) => {
    const cls = Adapt.mediaClass(proof.doc.kind);
    if (cls === 'pdf') return 'p. ' + proof.raw.page;
    if (cls === 'audio') return line.sec != null ? fmtSec(line.sec) : 'audio';
    return 'line ' + (line.idx + 1);
  };

  function insightFor(lineId) {
    const ev = state.events.find((e) => e.source.line_id === lineId);
    if (ev) return 'Timeline event: ' + ev.title;
    const c = state.contras.find((x) => x.claim_a.line_id === lineId || x.claim_b.line_id === lineId);
    if (c) return 'Contradiction: ' + c.title;
    const d = state.deadlines.find((x) => x.source.line_id === lineId);
    if (d) return 'Deadline trigger: ' + d.title;
    return 'Source line (not yet linked to an insight)';
  }

  function deadlineList() {
    const today = Core.todayIn(state.tz);
    return { today, list: state.deadlines.map((d) => Adapt.deadlineView(d, today, Core)).sort((a, b) => a.left - b.left) };
  }

  const has = (q, ...parts) => !q || parts.some((s) => String(s).toLowerCase().includes(q));
  const lineLink = (id) => ({ 'data-line': id });

  /* ---------- render ---------- */
  function renderChrome() {
    $('#case-title').textContent = hasCase() ? state.title : 'No case selected';
    $('#case-docket').textContent = state.docket;
    $('#audit-docket').textContent = state.docket;
    document.title = hasCase() ? `CASE-OPS — ${state.title} • ${state.docket}` : 'CASE-OPS';
    const n = state.summary ? state.summary.indexed_files : state.files.length;
    $('#intake-count').textContent = `${n} indexed files`;
    $('#custody-count').textContent = `${state.files.length} files on record`;
    $('#nav-badge').replaceChildren(String(state.summary ? state.summary.conflicts : 0), h('span', { class: 'sr' }, ' open conflicts'));
    $('#conflict-count').textContent = `${state.contras.length} active conflicts`;
    $('#upload-btn').disabled = !hasCase();
    $('#drop').disabled = !hasCase();
    $('#scan-btn').disabled = !hasCase();
  }

  function renderCaseSelect() {
    const sel = $('#case-select');
    sel.replaceChildren(...(state.cases.length
      ? state.cases.map((c) => h('option', { value: c.id }, `${c.title} • ${c.docket}`))
      : [h('option', { value: '' }, 'No cases yet')]));
    sel.value = state.caseId || '';
    sel.disabled = state.cases.length === 0;
  }

  function renderMetrics() {
    const mean = state.summary ? state.summary.mean_confidence : null;
    $('#m-conf').textContent = mean == null ? '—' : mean.toFixed(1) + '%';
    $('#m-conflicts').textContent = String(state.summary ? state.summary.conflicts : 0);
    const next = deadlineList().list.find((d) => d.left >= 0);
    $('#m-next').textContent = next ? `${next.left}d left` : '—';
    $('#m-next-sub').textContent = next ? `${next.citation} ${next.title}` : 'No open deadlines';
  }

  function renderFiles() {
    const rows = state.files.filter((f) => has(state.q, f.name, f.status));
    $('#files').replaceChildren(...(rows.length ? rows.map((f) => h('li', { class: 'file' },
      h('span', {}, h('span', { class: 'mono accent small' }, f.type), h('span', { class: 'name mono', title: f.name }, f.name)),
      badge(f.tone, f.status))) : [h('li', { class: 'empty muted small' }, hasCase() ? 'No files yet. Upload evidence to begin.' : 'Create a case to begin.')]));
    return rows.length;
  }

  function renderTimeline() {
    const rows = state.events
      .filter((e) => (state.tl === 'all' || e.status === state.tl) &&
        has(state.q, e.title, e.actors.join(' '), e.source.filename, e.source.locator, e.source.quote))
      .sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at));
    $('#timeline').replaceChildren(...(rows.length ? rows.map((e) => {
      const [tone, label] = STATUS[e.status] || STATUS.pending;
      return h('li', {},
        h('button', { type: 'button', class: 'ev', ...lineLink(e.source.line_id) },
          h('span', { class: 'ev-top' },
            h('span', {}, h('span', { class: 'mono accent small' }, fmtAt(e.occurred_at)), badge(tone, label)),
            h('span', { class: 'mono src' }, Adapt.sourceLabel(e.source))),
          h('span', { class: 'etitle' }, e.title),
          h('span', { class: 'muted small' }, 'Actors: ' + (e.actors.length ? e.actors.join(', ') : 'not identified'))));
    }) : [h('li', { class: 'empty' }, 'No timeline events match.')]));
    return rows.length;
  }

  function renderConflicts() {
    const rows = state.contras.filter((c) => has(state.q, c.title, c.summary, c.claim_a.quote, c.claim_b.quote));
    const claim = (label, tone, ref) => h('button', { type: 'button', class: 'claim', ...lineLink(ref.line_id) },
      h('span', { class: 'label ' + tone }, label + ' • click to verify'),
      h('span', { class: 'quote' }, '“' + ref.quote + '”'),
      h('span', { class: 'mono ref' }, Adapt.sourceLabel(ref)));
    const status = (c) => (c.review_state === 'confirmed' ? badge('err', 'Confirmed conflict')
      : c.origin === 'ai' ? badge('warn', 'AI proposal • unreviewed') : badge('warn', 'Unreviewed'));
    $('#conflicts').replaceChildren(...(rows.length ? rows.map((c) => h('article', { class: 'card conflict' },
      h('header', {}, h('h3', {}, c.title), status(c)),
      h('div', { class: 'claims' }, claim('Claim A', 'accent', c.claim_a), claim('Claim B', 'err-text', c.claim_b)),
      h('p', { class: 'discrepancy' }, h('strong', {}, 'Discrepancy: '), c.summary),
      c.review_state === 'unreviewed' ? h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'btn ghost', 'data-review': 'confirm', 'data-cid': c.id }, 'Confirm'),
        h('button', { type: 'button', class: 'btn ghost', 'data-review': 'dismiss', 'data-cid': c.id }, 'Dismiss')) : null)) :
      [h('p', { class: 'empty' }, hasCase() ? 'No contradictions recorded.' : 'Create a case to begin.')]));
    return rows.length;
  }

  function renderTray() {
    const [a, b] = state.pins;
    $('#claim-tray').hidden = state.pins.length === 0;
    $('#pin-a').textContent = a ? `${a.label} — “${a.quote.slice(0, 80)}”` : '—';
    $('#pin-b').textContent = b ? `${b.label} — “${b.quote.slice(0, 80)}”` : 'Open another source line and pin it';
    $('#c-save').disabled = state.pins.length !== 2;
  }

  function renderDeadlines() {
    const { today, list } = deadlineList();
    $('#dl-asof').textContent = `As of ${today} (${state.tz})`;
    const tone = { Overdue: 'err', Urgent: 'warn', Active: 'info', Upcoming: 'ok' };
    const txt = { err: 'err-text', warn: 'warn-text', info: 'accent', ok: 'ok-text' };
    $('#deadlines').replaceChildren(...(list.length ? list.map((d) => {
      const t = tone[d.urgency];
      return h('article', { class: 'card dl' },
        h('div', { class: 'dl-body' },
          h('div', { class: 'dl-top' },
            h('span', { class: `mono big ${txt[t]}` }, d.left < 0 ? `${-d.left}d overdue` : `${d.left}d left`),
            badge(t, d.urgency)),
          h('h3', {}, d.title),
          h('p', { class: 'mono accent small' }, d.citation),
          h('p', { class: 'mono muted small' }, d.formula),
          d.rule_verified ? null : h('p', { class: 'small dl-flag' }, 'Rule not verified by counsel')),
        h('footer', {},
          h('span', { class: 'mono muted small' }, `${d.trigger_label} (${d.trigger_date})`),
          h('button', { type: 'button', class: 'link-btn', ...lineLink(d.source.line_id), 'aria-label': `Inspect trigger for ${d.title}` }, 'Inspect trigger')));
    }) : [h('p', { class: 'empty' }, 'No deadlines yet.')]));
  }

  function renderLedger() {
    $('#ledger').replaceChildren(...state.audit.map((r) => h('tr', {},
      h('td', { class: 'muted' }, fmtAt(r.created_at)), h('td', {}, r.action), h('td', { class: 'accent', title: r.entry_hash }, Core.shortHash(r.entry_hash)))));
  }

  function renderHits(total) {
    const on = state.q.length >= 2;
    $('#search-sec').hidden = !on;
    if (!on) return;
    $('#search-count').textContent = total == null ? 'Searching…' : `${total} matching line${total === 1 ? '' : 's'}${total > state.hits.length ? ` (showing ${state.hits.length})` : ''}`;
    $('#hits').replaceChildren(...(state.hits.length ? state.hits.map((x) => h('li', {},
      h('button', { type: 'button', class: 'hit-btn', ...lineLink(x.source.line_id) },
        h('span', { class: 'mono accent small' }, Adapt.sourceLabel(x.source)),
        h('span', { class: 'small' }, x.snippet)))) : [h('li', { class: 'empty muted small' }, total == null ? '' : 'No source line contains all of those words.')]));
  }

  function renderAll() {
    renderChrome(); renderCaseSelect(); renderMetrics(); renderFiles(); renderTimeline(); renderConflicts(); renderTray();
    renderDeadlines(); renderLedger(); markActive();
  }

  function markActive() {
    $$('.ev[data-line], .claim[data-line], .hit-btn[data-line]').forEach((b) => {
      if (state.activeLine && b.dataset.line === state.activeLine) b.setAttribute('aria-current', 'true');
      else b.removeAttribute('aria-current');
    });
  }

  /* ---------- loading ---------- */
  async function loadCase(id) {
    const g = ++state.gen;
    state.caseId = id; closeProofData();
    state.pins = [];
    const c = state.cases.find((x) => x.id === id);
    if (c) { state.title = c.title; state.docket = c.docket; state.tz = c.timezone; store.set(id); }
    try {
      const [summary, docs, events, contras, deadlines, audit] = await Promise.all([
        api.summary(id), api.documents(id), api.timeline(id), api.contradictions(id), api.deadlines(id), api.audit(id, { limit: 200 }),
      ]);
      if (g !== state.gen) return;
      Object.assign(state, { summary, files: docs.map(Adapt.fileRow), events, contras, deadlines, audit });
      clearNotice();
    } catch (e) { if (g === state.gen) fail(e); }
    if (g !== state.gen) return;
    renderAll();
    schedulePoll();
  }

  async function refreshData(parts) {
    const id = state.caseId;
    if (!id) return;
    const jobs = {
      summary: () => api.summary(id), files: () => api.documents(id), events: () => api.timeline(id),
      contras: () => api.contradictions(id), deadlines: () => api.deadlines(id), audit: () => api.audit(id, { limit: 200 }),
    };
    try {
      const out = await Promise.all(parts.map((p) => jobs[p]()));
      if (id !== state.caseId) return;
      parts.forEach((p, i) => { state[p] = p === 'files' ? out[i].map(Adapt.fileRow) : out[i]; });
    } catch (e) { fail(e); }
    renderAll();
  }

  /* Documents are ingested in the background on the server; follow any that are still in flight. */
  let pollTimer = null;
  function schedulePoll() {
    clearTimeout(pollTimer);
    if (!state.files.some((f) => Adapt.isInFlight(f.raw))) return;
    pollTimer = setTimeout(async () => {
      await refreshData(['files']);
      if (!state.files.some((f) => Adapt.isInFlight(f.raw))) await refreshData(['summary', 'events', 'audit']);
      schedulePoll();
    }, 3000);
  }

  /* ---------- navigation / overlays ---------- */
  function setView(v, user = false) {
    state.view = v;
    const show = v === 'all' ? SECTIONS : [v];
    $$('[data-sec]').forEach((s) => { s.hidden = !show.includes(s.dataset.sec); });
    $$('[data-view]').forEach((b) => {
      const on = b.dataset.view === v;
      if (b.classList.contains('nav-btn')) { if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
      else b.setAttribute('aria-pressed', String(on));
    });
    if (user) { el.stream.scrollTo({ top: 0 }); window.scrollTo({ top: 0 }); }
  }

  let overlay = null;
  let returnFocus = null;

  function openOverlay(kind) {
    if (overlay === kind) return;
    if (overlay) closeOverlay(false);
    overlay = kind;
    returnFocus = document.activeElement;
    el.scrim.hidden = false;
    document.documentElement.classList.add('lock');
    if (kind === 'drawer') {
      el.sidebar.classList.add('open');
      el.main.inert = true;
      el.menuBtn.setAttribute('aria-expanded', 'true');
      $('.nav-btn', el.sidebar).focus();
    } else {
      el.proof.classList.add('open');
      el.proof.setAttribute('role', 'dialog');
      el.proof.setAttribute('aria-modal', 'true');
      [el.sidebar, el.topbar, el.stream].forEach((n) => { n.inert = true; });
      el.proofClose.focus();
    }
  }

  function closeOverlay(restore = true) {
    if (!overlay) return;
    el.sidebar.classList.remove('open');
    el.proof.classList.remove('open');
    el.proof.removeAttribute('role');
    el.proof.removeAttribute('aria-modal');
    el.menuBtn.setAttribute('aria-expanded', 'false');
    [el.sidebar, el.topbar, el.stream, el.main].forEach((n) => { n.inert = false; });
    el.scrim.hidden = true;
    document.documentElement.classList.remove('lock');
    overlay = null;
    if (restore && returnFocus && returnFocus.isConnected) returnFocus.focus();
    returnFocus = null;
  }

  /* ---------- source proof canvas ---------- */
  let proofToken = 0;

  function closeProofData() {
    proofToken++;
    state.proof = null; state.sel = null; state.activeLine = null;
    stopAudio();
    $('#proof-tools').hidden = true;
    $('#proof-file').textContent = '—';
    $('#proof-meta').textContent = '';
    $('#proof-insight').textContent = hasCase() ? 'Select any insight to see the raw source behind it.' : '';
    $('#proof-conf').textContent = '';
    el.docLines.replaceChildren();
    $('#img-wrap').hidden = true;
    $('#doc-view').hidden = false;
    $('#audio-view').hidden = true;
    $('#doc-bbox').textContent = '—'; $('#doc-exhibit').textContent = ''; $('#doc-page').textContent = '';
  }

  async function selectProof(lineId, { open = true } = {}) {
    if (!hasCase() || !lineId) return;
    const token = ++proofToken;
    state.activeLine = lineId;
    markActive();
    if (open && !dockedMQ.matches) openOverlay('sheet');
    $('#proof-insight').textContent = 'Loading source…';
    let raw;
    try { raw = await api.proof(state.caseId, lineId); }
    catch (e) {
      if (token !== proofToken) return;
      $('#proof-insight').textContent = 'The source could not be loaded.';
      fail(e);
      return;
    }
    if (token !== proofToken) return; // a newer click won
    state.proof = { raw, doc: raw.document, view: Adapt.proofView(raw, lineId) };
    state.sel = lineId;
    drawProof();
  }

  function selLine() {
    const p = state.proof;
    return p ? p.view.lines.find((l) => l.id === state.sel) || p.view.lines[p.view.hit] || null : null;
  }

  function drawProof() {
    stopAudio();
    const p = state.proof;
    const { cls, lines, hit, confidence } = p.view;
    const isAudio = cls === 'audio';
    const line = selLine();
    $('#proof-tools').hidden = false;
    $('#dl-link').href = api.downloadUrl(state.caseId, p.doc.id);
    $('#dl-link').setAttribute('download', p.doc.filename);
    $('#proof-file').textContent = p.doc.filename;
    $('#proof-insight').textContent = 'Linked: ' + insightFor(state.activeLine);
    $('#proof-conf').textContent = confidence != null ? `${Adapt.confKind(cls)} ${confidence.toFixed(1)}%` : 'No confidence score';
    $('#proof-icon').textContent = isAudio ? 'graphic_eq' : 'description';
    $('#doc-view').hidden = isAudio;
    $('#audio-view').hidden = !isAudio;
    ['#zoom-in', '#zoom-out', '#zoom-readout'].forEach((s) => { $(s).hidden = isAudio; });
    $('#pin-btn').disabled = state.pins.length >= 2;

    if (isAudio) {
      $('#proof-meta').textContent = line && line.sec != null ? `Cited at ${fmtSec(line.sec)} • ${p.doc.filename}` : p.doc.filename;
      buildAudio(lines, hit, api.downloadUrl(state.caseId, p.doc.id));
    } else {
      $('#doc-exhibit').textContent = 'SHA-256 ' + p.doc.sha256.slice(0, 16) + '…';
      $('#doc-page').textContent = Adapt.pageLabel(p.raw);
      const img = $('#doc-img');
      if (cls === 'image') {
        $('#img-wrap').hidden = false;
        img.alt = 'Original: ' + p.doc.filename;
        img.onload = paintBox;
        img.src = api.downloadUrl(state.caseId, p.doc.id);
      } else { $('#img-wrap').hidden = true; img.onload = null; img.removeAttribute('src'); }
      paintLines();
    }
    markActive();
    const mark = $('.ln.hit', el.docLines);
    if (!isAudio && mark) mark.scrollIntoView({ block: 'nearest' });
  }

  function paintLines() {
    const p = state.proof;
    const { lines, hit } = p.view;
    el.docLines.replaceChildren(...lines.map((l, i) => h('button', {
      type: 'button', class: 'ln' + (i === hit ? ' hit' : ''), 'data-id': l.id, 'aria-pressed': String(l.id === state.sel),
    }, l.t)));
    const line = selLine();
    const box = line && line.bbox;
    $('#doc-bbox').textContent = box ? `[x1: ${box[0]}, y1: ${box[1]}, x2: ${box[2]}, y2: ${box[3]}]` : 'None (no position recorded)';
    $('#proof-meta').textContent = `${Adapt.pageLabel(p.raw)}${box ? ' • BBox [' + box.join(', ') + ']' : ''}`;
    paintBox();
  }

  function paintBox() {
    const img = $('#doc-img');
    const box = $('#img-box');
    const line = state.proof && selLine();
    const bb = line && line.bbox;
    if ($('#img-wrap').hidden || !bb || !img.naturalWidth) { box.hidden = true; return; }
    const [x0, y0, x1, y1] = bb;
    box.style.left = (x0 / img.naturalWidth * 100) + '%';
    box.style.top = (y0 / img.naturalHeight * 100) + '%';
    box.style.width = (Math.max(0, x1 - x0) / img.naturalWidth * 100) + '%';
    box.style.height = (Math.max(0, y1 - y0) / img.naturalHeight * 100) + '%';
    box.hidden = false;
  }

  function setZoom(z) {
    state.zoom = Math.min(1.6, Math.max(0.8, Math.round(z * 10) / 10));
    $('#doc-lines').style.setProperty('--z', String(state.zoom));
    $('#zoom-readout').textContent = Math.round(state.zoom * 100) + '%';
    $('#zoom-in').disabled = state.zoom >= 1.6;
    $('#zoom-out').disabled = state.zoom <= 0.8;
  }

  /* ---------- audio: the real recording, served by the API (supports Range) ---------- */
  const media = new Audio();
  media.preload = 'metadata';
  const audio = { dur: 0, lines: [], pending: 0, bound: false };
  const cur = () => (media.readyState > 0 ? media.currentTime : audio.pending);

  function paintPlayBtn() {
    const playing = !media.paused && !media.ended;
    $('#play-icon').textContent = playing ? 'pause' : 'play_arrow';
    $('#play-label').textContent = playing ? 'Pause' : 'Play clip';
  }
  function stopAudio() {
    media.pause();
    if (media.getAttribute('src')) { media.removeAttribute('src'); media.load(); }
    audio.dur = 0; audio.lines = []; audio.pending = 0;
    paintPlayBtn();
  }
  function buildAudio(lines, li, url) {
    audio.lines = lines;
    const startAt = lines[li] && lines[li].sec != null ? lines[li].sec : 0;
    const lastSec = Math.max(0, ...lines.map((l) => l.sec || 0));
    audio.dur = Math.ceil(lastSec + 10); // estimate until the file reports its real length
    audio.pending = startAt;
    $('#audio-note').textContent = 'Playing the original recording.';
    media.src = url;
    el.wave.replaceChildren(...WAVE.map((ht) => { const b = h('i'); b.style.height = ht + '%'; return b; }));
    $('#transcript').replaceChildren(...lines.map((l, i) => h('button', { type: 'button', class: 'tline', 'data-sec': l.sec != null ? String(l.sec) : null, disabled: l.sec == null },
      h('span', { class: 'mono accent small' }, l.sec != null ? fmtSec(l.sec) : '—'),
      h('span', {}, l.t),
      i === li ? badge('info', 'Cited') : null)));
    paintAudio();
  }
  function paintAudio() {
    const c = cur();
    const dur = audio.dur || 1;
    el.wave.setAttribute('aria-valuemax', String(audio.dur));
    const idx = Math.min(WAVE.length - 1, Math.floor((c / dur) * WAVE.length));
    [...el.wave.children].forEach((b, i) => b.classList.toggle('on', i <= idx));
    $('#audio-time').textContent = `${fmtSec(c)} / ${fmtSec(audio.dur)}`;
    el.wave.setAttribute('aria-valuenow', String(Math.floor(c)));
    el.wave.setAttribute('aria-valuetext', `${fmtSec(c)} of ${fmtSec(audio.dur)}`);
    let now = -1;
    audio.lines.forEach((l, i) => { if (l.sec != null && l.sec <= c) now = i; });
    $$('.tline').forEach((b, i) => {
      b.classList.toggle('now', i === now);
      if (i === now) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
  }
  function seek(sec) {
    const to = Math.min(audio.dur, Math.max(0, sec));
    if (media.readyState > 0) { try { media.currentTime = to; } catch { audio.pending = to; } } else audio.pending = to;
    paintAudio();
  }
  media.addEventListener('loadedmetadata', () => {
    if (Number.isFinite(media.duration) && media.duration > 0) audio.dur = Math.ceil(media.duration);
    if (audio.pending > 0) { try { media.currentTime = audio.pending; } catch { /* not seekable */ } }
    paintAudio();
  });
  ['timeupdate', 'seeked'].forEach((t) => media.addEventListener(t, paintAudio));
  ['play', 'pause', 'ended'].forEach((t) => media.addEventListener(t, paintPlayBtn));
  media.addEventListener('error', () => {
    if (media.getAttribute('src')) $('#audio-note').textContent = 'This recording could not be played in your browser. The transcript is still available; use “Download original”.';
  });

  /* ---------- upload (real, with server-side extraction polling) ---------- */
  function openUpload() {
    if (!hasCase()) { notify('Create or select a case first.'); return; }
    if (!el.dlg.open) el.dlg.showModal();
    renderQueue();
  }

  function addToQueue(fileList) {
    if (state.running) return;
    if (state.done) { state.queue = []; state.done = false; }
    for (const f of fileList) {
      if (state.queue.some((q) => q.file.name === f.name && q.file.size === f.size && q.file.lastModified === f.lastModified)) continue;
      if (state.queue.length >= MAX_QUEUE) { state.queue.push({ file: f, state: 'rejected', reason: `Queue limit (${MAX_QUEUE} files)` }); continue; }
      const v = Core.validateFile(f, MAX_BYTES);
      state.queue.push(v.ok ? { file: f, state: 'ready', type: v.type } : { file: f, state: 'rejected', reason: v.reason });
    }
    openUpload();
  }

  function qStatus(q) {
    switch (q.state) {
      case 'ready': return h('span', { class: 'muted' }, Core.fmtBytes(q.file.size) + ' · Ready');
      case 'rejected': return h('span', { class: 'err-text' }, q.reason);
      case 'uploading': return h('span', { class: 'muted' }, h('progress', { 'aria-label': 'Uploading ' + q.file.name }), ' Uploading');
      case 'processing': return h('span', { class: 'muted' }, h('progress', { 'aria-label': 'Extracting ' + q.file.name }), ' Extracting');
      case 'done': return h('span', { class: q.tone === 'warn' ? 'warn-text' : 'ok-text' }, q.note);
      default: return h('span', { class: 'err-text' }, q.reason || 'Failed');
    }
  }

  function renderQueue() {
    $('#queue').replaceChildren(...state.queue.map((q) => h('li', { class: 'qrow' },
      h('span', { class: 'mono accent' }, q.type || '—'),
      h('span', { class: 'qname mono', title: q.file.name }, q.file.name),
      qStatus(q))));
    const run = $('#run-btn');
    const ready = state.queue.some((q) => q.state === 'ready');
    if (state.done) { run.textContent = 'View in timeline'; run.disabled = false; }
    else { run.textContent = state.running ? 'Processing…' : 'Run ingestion'; run.disabled = state.running || !ready; }
  }

  async function ingestOne(q, caseId) {
    q.state = 'uploading'; renderQueue();
    let doc = await api.upload(caseId, q.file);
    q.state = 'processing'; renderQueue();
    const end = Date.now() + POLL_LIMIT_MS;
    while (Adapt.isInFlight(doc.status) && Date.now() < end) {
      await sleep(POLL_MS);
      doc = await api.document(caseId, doc.id);
    }
    const [label, tone] = Adapt.docStatus(doc.status);
    if (doc.status === 'failed') { q.state = 'error'; q.reason = 'No readable content could be extracted'; }
    else if (Adapt.isInFlight(doc.status)) { q.state = 'done'; q.note = 'Still processing on the server'; q.tone = 'warn'; }
    else { q.state = 'done'; q.note = label; q.tone = tone === 'warn' ? 'warn' : 'ok'; }
  }

  async function runIngestion() {
    if (state.done) { el.dlg.close(); setView('timeline', true); return; }
    const caseId = state.caseId;
    state.running = true;
    renderQueue();
    for (const q of state.queue.filter((x) => x.state === 'ready')) {
      try { await ingestOne(q, caseId); }
      catch (err) { q.state = 'error'; q.reason = errText(err); if (!(err instanceof ApiError)) console.error(err); }
      renderQueue();
    }
    state.running = false;
    state.done = state.queue.some((x) => x.state === 'done');
    renderQueue();
    if (caseId === state.caseId) await refreshData(['summary', 'files', 'events', 'audit']);
    const ok = state.queue.filter((x) => x.state === 'done').length;
    $('#queue-status').textContent = `${ok} of ${state.queue.length} files ingested.`;
    schedulePoll();
  }

  function wireDrop(node) {
    node.addEventListener('dragenter', (e) => { e.preventDefault(); node.classList.add('drag'); });
    node.addEventListener('dragover', (e) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; node.classList.add('drag'); });
    node.addEventListener('dragleave', (e) => { if (!node.contains(e.relatedTarget)) node.classList.remove('drag'); });
    node.addEventListener('drop', (e) => { e.preventDefault(); node.classList.remove('drag'); if (e.dataTransfer) addToQueue(e.dataTransfer.files); });
  }

  /* ---------- search (server-side, grounded) ---------- */
  let searchTimer = null;
  let searchAbort = null;
  function onSearchInput(value) {
    state.q = value.trim().toLowerCase();
    const n = renderTimeline(); const c = renderConflicts(); const f = renderFiles();
    markActive();
    clearTimeout(searchTimer);
    if (searchAbort) searchAbort.abort();
    state.hits = [];
    if (state.q.length < 2 || !hasCase()) { renderHits(); $('#search-status').textContent = ''; return; }
    renderHits(null);
    $('#search-status').textContent = `${n} events, ${c} contradictions, ${f} files match.`;
    searchTimer = setTimeout(async () => {
      searchAbort = new AbortController();
      try {
        const r = await api.search(state.caseId, value.trim(), { signal: searchAbort.signal });
        if (value.trim().toLowerCase() !== state.q) return;
        state.hits = r.hits; renderHits(r.total);
      } catch (e) {
        if (e && e.name === 'AbortError') return;
        state.hits = []; renderHits(0);
        if (!(e instanceof ApiError && e.status === 422)) fail(e);
      }
    }, 300);
  }

  /* ---------- contradictions, deadlines, cases ---------- */
  function pinSelected() {
    const p = state.proof; const line = selLine();
    if (!p || !line) return;
    if (state.pins.length >= 2) { notify('Two claims are already pinned. Save or clear them first.'); return; }
    if (state.pins.some((x) => x.id === line.id)) { notify('That line is already pinned. Pin a different line as Claim B.'); return; }
    state.pins.push({ id: line.id, label: `${p.doc.filename} • ${locFor(p, line)}`, quote: line.t });
    renderTray();
    $('#pin-btn').disabled = state.pins.length >= 2;
    notify(state.pins.length === 1 ? 'Claim A pinned. Open the conflicting line and pin it as Claim B.' : 'Both claims pinned. Add a title and explanation under Contradictions.', 'ok');
    if (state.pins.length === 2) { setView('conflicts', true); if (overlay === 'sheet') closeOverlay(false); }
  }

  async function saveContradiction(e) {
    e.preventDefault();
    const title = $('#c-title').value.trim(); const summary = $('#c-summary').value.trim();
    if (state.pins.length !== 2 || !title || !summary) { notify('Pin two lines and fill in a title and explanation.'); return; }
    $('#c-save').disabled = true;
    try {
      await api.createContradiction(state.caseId, { title, summary, line_a_id: state.pins[0].id, line_b_id: state.pins[1].id });
      state.pins = []; $('#c-title').value = ''; $('#c-summary').value = '';
      await refreshData(['contras', 'summary', 'audit']);
      notify('Contradiction recorded as unreviewed.', 'ok');
    } catch (err) { fail(err); }
    renderTray();
  }

  async function reviewContradiction(id, decision) {
    try {
      await api.reviewContradiction(state.caseId, id, decision);
      await refreshData(['contras', 'summary', 'events', 'audit']);
    } catch (err) { fail(err); }
  }

  async function scanContradictions() {
    if (!confirm('Scan with AI sends text from this case’s documents to the configured language-model provider. Continue only if your confidentiality and privilege obligations allow it. Proposals stay unreviewed until you confirm them.')) return;
    try {
      await api.scanContradictions(state.caseId);
      notify('Scan queued. Proposals will appear as “AI proposal • unreviewed”.', 'ok');
      [5000, 15000, 40000].forEach((ms) => setTimeout(() => refreshData(['contras', 'summary']), ms));
    } catch (err) { fail(err); }
  }

  function openDeadlineDialog() {
    const p = state.proof; const line = selLine();
    if (!p || !line) { notify('Open the source line that triggers the deadline first.'); return; }
    state.dlLine = line.id;
    $('#dl-src').textContent = `${p.doc.filename} • ${locFor(p, line)} — “${line.t.slice(0, 120)}”`;
    $('#d-err').hidden = true;
    $('#dl-dlg').showModal();
  }

  async function saveDeadline(e) {
    e.preventDefault();
    const n = Number($('#d-n').value);
    const body = {
      title: $('#d-title').value.trim(), citation: $('#d-cite').value.trim(), trigger_label: $('#d-trig').value.trim(),
      trigger_date: $('#d-date').value, trigger_line_id: state.dlLine,
    };
    body[$('#d-unit').value === 'months' ? 'rule_months' : 'rule_days'] = n;
    const err = $('#d-err');
    if (!body.title || !body.citation || !body.trigger_label || !body.trigger_date || !Number.isInteger(n) || n < 1) {
      err.textContent = 'Fill in every field; the period must be a whole number.'; err.hidden = false; return;
    }
    $('#dl-save').disabled = true;
    try {
      await api.createDeadline(state.caseId, body);
      $('#dl-dlg').close(); $('#dl-form').reset();
      await refreshData(['deadlines', 'summary', 'audit']);
      setView('deadlines', true);
      notify('Deadline saved. It is marked “rule not verified” until counsel confirms it.', 'ok');
    } catch (ex) { err.textContent = errText(ex); err.hidden = false; }
    $('#dl-save').disabled = false;
  }

  function openCaseDialog() {
    const list = $('#tz-list');
    if (!list.children.length && Intl.supportedValuesOf) list.replaceChildren(...Intl.supportedValuesOf('timeZone').map((z) => h('option', { value: z })));
    if (!$('#nc-tz').value) $('#nc-tz').value = 'America/New_York';
    $('#nc-err').hidden = true;
    $('#case-dlg').showModal();
  }

  async function saveCase(e) {
    e.preventDefault();
    const err = $('#nc-err');
    $('#case-save').disabled = true;
    try {
      const c = await api.createCase({ title: $('#nc-title').value.trim(), docket: $('#nc-docket').value.trim(), timezone: $('#nc-tz').value.trim() });
      $('#case-dlg').close(); $('#case-form').reset();
      state.cases = await api.cases();
      await loadCase(c.id);
      notify('Case created.', 'ok');
    } catch (ex) { err.textContent = errText(ex); err.hidden = false; }
    $('#case-save').disabled = false;
  }

  async function verifyLedger(btn, out) {
    btn.disabled = true; out.textContent = 'Verifying…';
    try {
      const r = await api.verifyAudit(state.caseId);
      out.textContent = r.valid ? `Chain intact (${r.checked} entries verified)` : `CHAIN BROKEN at entry ${r.first_bad_seq}`;
      out.className = 'mono small ' + (r.valid ? 'ok-text' : 'err-text');
    } catch (ex) { out.textContent = ''; fail(ex); }
    btn.disabled = false;
  }

  /* ---------- events ---------- */
  document.addEventListener('click', (e) => {
    if (!(e.target instanceof Element)) return;
    const t = e.target;
    const view = t.closest('[data-view]');
    if (view) { setView(view.dataset.view, true); if (overlay === 'drawer') closeOverlay(); return; }
    const tl = t.closest('[data-tl]');
    if (tl) {
      state.tl = tl.dataset.tl;
      $$('[data-tl]').forEach((b) => b.setAttribute('aria-pressed', String(b === tl)));
      renderTimeline(); markActive();
      return;
    }
    const rv = t.closest('[data-review]');
    if (rv) { reviewContradiction(rv.dataset.cid, rv.dataset.review); return; }
    const ln = t.closest('.ln');
    if (ln) { state.sel = ln.dataset.id; paintLines(); return; }
    const pf = t.closest('[data-line]');
    if (pf) { selectProof(pf.dataset.line); return; }
    const tline = t.closest('.tline');
    if (tline && tline.dataset.sec !== undefined) seek(Number(tline.dataset.sec));
  });

  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && overlay) { e.preventDefault(); closeOverlay(); } });

  el.menuBtn.addEventListener('click', () => openOverlay('drawer'));
  $('#drawer-close').addEventListener('click', () => closeOverlay());
  el.proofClose.addEventListener('click', () => closeOverlay());
  el.scrim.addEventListener('click', () => closeOverlay());
  dockedMQ.addEventListener('change', () => { if (overlay === 'sheet') closeOverlay(false); });
  wideMQ.addEventListener('change', () => { if (overlay === 'drawer') closeOverlay(false); });

  $('#zoom-in').addEventListener('click', () => setZoom(state.zoom + 0.1));
  $('#zoom-out').addEventListener('click', () => setZoom(state.zoom - 0.1));

  $('#play').addEventListener('click', () => {
    if (!media.getAttribute('src')) return;
    if (!media.paused && !media.ended) { media.pause(); return; }
    if (media.ended) media.currentTime = 0;
    media.play().catch(() => { $('#audio-note').textContent = 'Playback was blocked or the file could not be decoded.'; });
  });
  el.wave.addEventListener('pointerdown', (e) => {
    const r = el.wave.getBoundingClientRect();
    if (r.width) seek(((e.clientX - r.left) / r.width) * audio.dur);
  });
  el.wave.addEventListener('keydown', (e) => {
    let to = null;
    switch (e.key) {
      case 'ArrowLeft': to = cur() - 5; break;
      case 'ArrowRight': to = cur() + 5; break;
      case 'PageDown': to = cur() - 15; break;
      case 'PageUp': to = cur() + 15; break;
      case 'Home': to = 0; break;
      case 'End': to = audio.dur; break;
      default: return;
    }
    e.preventDefault();
    seek(to);
  });

  $('#search-form').addEventListener('submit', (e) => e.preventDefault());
  $('#q').addEventListener('input', (e) => onSearchInput(e.target.value));

  $('#upload-btn').addEventListener('click', openUpload);
  $('#drop').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (e) => { addToQueue(e.target.files); e.target.value = ''; });
  $('#run-btn').addEventListener('click', runIngestion);
  $('#dlg-close').addEventListener('click', () => el.dlg.close());
  $('#dlg-cancel').addEventListener('click', () => el.dlg.close());
  el.dlg.addEventListener('click', (e) => { if (e.target === el.dlg) el.dlg.close(); });
  el.dlg.addEventListener('close', () => { if (!state.running) { state.queue = []; state.done = false; renderQueue(); } });
  wireDrop($('#drop'));
  wireDrop($('#dlg-drop'));
  ['dragover', 'drop'].forEach((type) => window.addEventListener(type, (e) => {
    if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault();
  }));

  $('#pin-btn').addEventListener('click', pinSelected);
  $('#dl-btn').addEventListener('click', openDeadlineDialog);
  $('#claim-tray').addEventListener('submit', saveContradiction);
  $('#c-clear').addEventListener('click', () => { state.pins = []; renderTray(); if (state.proof) $('#pin-btn').disabled = false; });
  $('#scan-btn').addEventListener('click', scanContradictions);
  $('#dl-form').addEventListener('submit', saveDeadline);
  $('#dl-x').addEventListener('click', () => $('#dl-dlg').close());
  $('#dl-cancel').addEventListener('click', () => $('#dl-dlg').close());
  $('#new-case-btn').addEventListener('click', openCaseDialog);
  $('#case-form').addEventListener('submit', saveCase);
  $('#case-x').addEventListener('click', () => $('#case-dlg').close());
  $('#case-cancel').addEventListener('click', () => $('#case-dlg').close());
  $('#case-select').addEventListener('change', (e) => { if (e.target.value && e.target.value !== state.caseId) loadCase(e.target.value); });

  document.addEventListener('visibilitychange', () => { if (!document.hidden) { renderDeadlines(); renderMetrics(); } });
  window.addEventListener('pagehide', stopAudio);

  /* ---------- boot ---------- */
  async function boot() {
    let session;
    try { session = await api.me(); }
    catch (e) {
      if (e instanceof ApiError && e.status === 401) { location.replace('./'); return; }
      $('#shell').hidden = false; fail(e); return;
    }
    state.user = session.user;
    $('#user-email').textContent = session.user.email;
    $('#new-case-btn').hidden = !['admin', 'attorney'].includes(session.user.role);
    $('#signout-btn').addEventListener('click', async () => { try { await api.logout(); } catch { /* cookie is cleared server-side or already invalid */ } location.replace('./'); });

    const ah = $('#h-audit').closest('.sec-head');
    const vbtn = h('button', { type: 'button', class: 'btn ghost' }, 'Verify chain');
    const vout = h('span', { class: 'mono small', role: 'status' });
    vbtn.addEventListener('click', () => verifyLedger(vbtn, vout));
    ah.append(h('span', {}, vout, ' ', vbtn));

    $('#shell').hidden = false;
    setView('all');
    setZoom(1);
    closeProofData();
    try { state.cases = await api.cases(); } catch (e) { fail(e); }
    const want = store.get();
    const first = state.cases.find((c) => c.id === want) || state.cases[0];
    if (first) await loadCase(first.id); else { renderAll(); }
  }

  boot();
})();
