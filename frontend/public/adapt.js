/* Pure mapping from API payloads to what the screens show. No DOM, so it is unit-tested in Node. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CaseOpsAdapt = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const DOC_STATUS = {
    parsed: ['OCR Parsed', 'info'],
    transcribed: ['Transcribed', 'ok'],
    awaiting_extraction: ['Awaiting extraction', 'warn'],
    queued: ['Queued', 'info'],
    processing: ['Processing', 'info'],
    failed: ['Failed', 'err'],
  };
  const IN_FLIGHT = new Set(['queued', 'processing']);

  const docStatus = (s) => DOC_STATUS[s] || [String(s), 'warn'];
  const isInFlight = (s) => IN_FLIGHT.has(s);

  /** 'audio' | 'image' | 'pdf' | 'text' from the server's document kind. */
  function mediaClass(kind) {
    if (kind === 'wav' || kind === 'mp3') return 'audio';
    if (kind === 'jpg' || kind === 'png') return 'image';
    if (kind === 'pdf') return 'pdf';
    return 'text';
  }

  function fileRow(doc) {
    const [status, tone] = docStatus(doc.status);
    return { id: doc.id, name: doc.filename, type: String(doc.kind).toUpperCase(), status, tone, raw: doc.status };
  }

  const confKind = (cls) => (cls === 'audio' ? 'ASR' : cls === 'text' ? 'Text' : 'OCR');

  /** Heading for the proof canvas stamp row. */
  function pageLabel(proof) {
    const cls = mediaClass(proof.document.kind);
    if (cls === 'pdf') return 'PAGE ' + proof.page;
    if (cls === 'image') return 'IMAGE';
    if (cls === 'audio') return 'AUDIO';
    const nums = proof.lines.map((l) => l.idx + 1);
    return nums.length ? `LINES ${Math.min(...nums)}–${Math.max(...nums)}` : 'TEXT';
  }

  const sourceLabel = (ref) => `${ref.filename} • ${ref.locator}`;

  /** Proof lines in the shape the canvas draws; the cited line is matched by its id, never by position. */
  function proofView(proof, lineId) {
    const cls = mediaClass(proof.document.kind);
    const lines = proof.lines.map((l) => ({ id: l.id, idx: l.idx, t: l.text, bbox: l.bbox || null, sec: typeof l.start_sec === 'number' ? l.start_sec : null }));
    let hit = lines.findIndex((l) => l.id === lineId);
    if (hit < 0) hit = lines.findIndex((l) => l.idx === proof.highlight_index);
    return { cls, lines, hit, confidence: typeof proof.confidence === 'number' ? proof.confidence : null };
  }

  /** Days left and urgency are recomputed from the due date in the court's timezone so a long-open tab stays right. */
  function deadlineView(d, today, Core) {
    const left = Core.daysBetween(today, d.due_date);
    return { ...d, left, urgency: Core.urgency(left) };
  }

  return { docStatus, isInFlight, mediaClass, fileRow, confKind, pageLabel, sourceLabel, proofView, deadlineView };
});
