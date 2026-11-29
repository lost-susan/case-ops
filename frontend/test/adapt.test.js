const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../public/adapt.js');
const C = require('../public/core.js');

test('document status and kind mapping', () => {
  assert.deepEqual(A.docStatus('parsed'), ['OCR Parsed', 'info']);
  assert.deepEqual(A.docStatus('awaiting_extraction'), ['Awaiting extraction', 'warn']);
  assert.deepEqual(A.docStatus('weird'), ['weird', 'warn']);
  assert.ok(A.isInFlight('queued') && A.isInFlight('processing') && !A.isInFlight('parsed'));
  assert.deepEqual(['wav', 'mp3', 'jpg', 'png', 'pdf', 'txt'].map(A.mediaClass), ['audio', 'audio', 'image', 'image', 'pdf', 'text']);
  assert.equal(A.fileRow({ id: '1', filename: 'a.pdf', kind: 'pdf', status: 'parsed' }).type, 'PDF');
});

test('proof view finds the cited line by id, falling back to highlight_index', () => {
  const proof = { document: { kind: 'txt' }, page: 1, highlight_index: 5, confidence: null,
    lines: [{ id: 'a', idx: 4, text: 'x', bbox: null, start_sec: null }, { id: 'b', idx: 5, text: 'y', bbox: null, start_sec: null }] };
  assert.equal(A.proofView(proof, 'a').hit, 0);
  assert.equal(A.proofView(proof, 'zzz').hit, 1);
  assert.equal(A.pageLabel(proof), 'LINES 5–6');
  const audio = { document: { kind: 'wav' }, page: 1, highlight_index: 0, confidence: -0.2, lines: [{ id: 'a', idx: 0, text: 'x', bbox: null, start_sec: 3.2 }] };
  assert.equal(A.proofView(audio, 'a').lines[0].sec, 3.2);
});

test('deadline view recomputes days left from the due date', () => {
  const v = A.deadlineView({ due_date: '2026-11-28', title: 't' }, '2026-11-24', C);
  assert.deepEqual([v.left, v.urgency], [4, 'Urgent']);
  assert.equal(A.deadlineView({ due_date: '2026-11-20' }, '2026-11-24', C).urgency, 'Overdue');
});
