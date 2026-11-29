/* CASE-OPS API client. Same-origin (the nginx proxy serves the site and /api/ from one domain), so the httpOnly
   session cookie is sent automatically. The CSRF token lives only in memory: after a reload call me() to get it again.
   Pure of DOM so it runs in the browser (window.CaseOpsApi) and in Node tests. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CaseOpsApi = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  class ApiError extends Error {
    constructor(status, detail, retryAfter) {
      super(detail || 'Request failed');
      this.name = 'ApiError';
      this.status = status;
      this.detail = detail || 'Request failed';
      this.retryAfter = retryAfter || null; // seconds, from Retry-After on 429
    }
  }

  /** FastAPI sends {detail: "text"} or, for validation errors, {detail: [{msg, loc}]}. Never echoes raw bodies. */
  function messageOf(detail) {
    if (typeof detail === 'string') return detail.slice(0, 300);
    if (Array.isArray(detail) && detail.length && detail[0] && typeof detail[0].msg === 'string') {
      const loc = Array.isArray(detail[0].loc) ? detail[0].loc.filter((x) => x !== 'body').join('.') : '';
      return (loc ? loc + ': ' : '') + detail[0].msg.replace(/^Value error, /, '').slice(0, 300);
    }
    return 'Request failed';
  }

  const seg = (v) => encodeURIComponent(String(v));

  function createApi({ fetchImpl, base = '/api/v1', onUnauthorized } = {}) {
    const doFetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    let csrf = null;

    async function request(method, path, { body, form, query, signal, auth = true } = {}) {
      const headers = { Accept: 'application/json' };
      if (method !== 'GET' && csrf) headers['X-CSRF-Token'] = csrf;
      let payload;
      if (form) payload = form; // the browser sets the multipart boundary itself
      else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      let url = base + path;
      if (query) {
        const qs = new URLSearchParams();
        for (const [k, v] of Object.entries(query)) if (v != null && v !== '') qs.set(k, String(v));
        const s = qs.toString();
        if (s) url += '?' + s;
      }
      let res;
      try {
        res = await doFetch(url, { method, headers, body: payload, credentials: 'include', cache: 'no-store', redirect: 'error', signal });
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.');
      }
      if (res.status === 204) return null;
      let data = null;
      const ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
      if (ct.includes('json')) { try { data = await res.json(); } catch { data = null; } }
      if (!res.ok) {
        const ra = Number(res.headers && res.headers.get && res.headers.get('retry-after'));
        const err = new ApiError(res.status, messageOf(data && data.detail), Number.isFinite(ra) && ra > 0 ? ra : null);
        if (res.status === 401 && auth && onUnauthorized) onUnauthorized(err);
        throw err;
      }
      return data;
    }

    const get = (p, o) => request('GET', p, o);
    const post = (p, o) => request('POST', p, o);
    const cp = (id) => '/cases/' + seg(id);

    return {
      hasCsrf: () => csrf !== null,

      async login(email, password, totp) {
        const body = { email, password };
        if (totp) body.totp = totp;
        const s = await post('/auth/login', { body, auth: false });
        csrf = s.csrf_token;
        return s;
      },
      async me(opts) { const s = await get('/auth/me', { ...opts, auth: false }); csrf = s.csrf_token; return s; },
      async logout() { try { await post('/auth/logout', { auth: false }); } finally { csrf = null; } },

      cases: (o) => get('/cases', o),
      createCase: (body) => post('/cases', { body }),
      summary: (id, o) => get(cp(id) + '/summary', o),
      timeline: (id, o) => get(cp(id) + '/timeline', o),
      contradictions: (id, o) => get(cp(id) + '/contradictions', o),
      deadlines: (id, o) => get(cp(id) + '/deadlines', o),
      documents: (id, o) => get(cp(id) + '/documents', o),
      audit: (id, query, o) => get(cp(id) + '/audit', { ...o, query }),
      verifyAudit: (id, o) => get(cp(id) + '/audit/verify', o),
      search: (id, q, o) => get(cp(id) + '/search', { ...o, query: { q } }),
      proof: (id, lineId, o) => get(cp(id) + '/proofs/' + seg(lineId), o),
      document: (id, docId, o) => get(cp(id) + '/documents/' + seg(docId), o),

      upload(id, file) {
        const form = new FormData();
        form.append('file', file, file.name);
        return post(cp(id) + '/documents', { form });
      },
      createContradiction: (id, body) => post(cp(id) + '/contradictions', { body }),
      reviewContradiction: (id, cid, decision) => post(cp(id) + '/contradictions/' + seg(cid) + '/review', { body: { decision } }),
      scanContradictions: (id) => post(cp(id) + '/contradictions/scan'),
      createDeadline: (id, body) => post(cp(id) + '/deadlines', { body }),

      /** Same-origin URL for <img>/<audio>/download links; the session cookie authorises it and each fetch is audited. */
      downloadUrl: (id, docId) => base + cp(id) + '/documents/' + seg(docId) + '/download',
    };
  }

  return { createApi, ApiError, messageOf };
});
