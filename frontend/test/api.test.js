// Run: node --test. API client contract: CSRF, cookies, error mapping, URL building. No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createApi, ApiError, messageOf } = require('../public/api.js');

function mock(responses) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    const r = responses.shift();
    return {
      status: r.status, ok: r.status >= 200 && r.status < 300,
      headers: { get: (k) => ({ 'content-type': r.body === undefined ? '' : 'application/json', 'retry-after': r.retryAfter }[k.toLowerCase()] ?? null) },
      json: async () => r.body,
    };
  };
  return { f, calls };
}

test('login stores csrf in memory and later POSTs send it; GETs do not need it; cookies always included', async () => {
  const { f, calls } = mock([
    { status: 200, body: { user: { id: '1', email: 'a@b.co', role: 'attorney', mfa_enabled: false }, csrf_token: 'tok123', expires_at: 'x' } },
    { status: 200, body: [] },
    { status: 202, body: { status: 'queued' } },
  ]);
  const api = createApi({ fetchImpl: f });
  assert.equal(api.hasCsrf(), false);
  await api.login('a@b.co', 'pw');
  assert.equal(api.hasCsrf(), true);
  await api.cases();
  await api.scanContradictions('case-1');
  assert.equal(calls[0].init.credentials, 'include');
  assert.equal(calls[0].init.headers['X-CSRF-Token'], undefined); // none yet at login
  assert.equal(calls[1].init.headers['X-CSRF-Token'], undefined); // GET
  assert.equal(calls[2].init.headers['X-CSRF-Token'], 'tok123');
  assert.equal(calls[2].url, '/api/v1/cases/case-1/contradictions/scan');
  assert.equal(JSON.parse(calls[0].init.body).totp, undefined);
});

test('totp is sent only when given', async () => {
  const { f, calls } = mock([{ status: 200, body: { user: {}, csrf_token: 't', expires_at: 'x' } }]);
  await createApi({ fetchImpl: f }).login('a@b.co', 'pw', '123456');
  assert.equal(JSON.parse(calls[0].init.body).totp, '123456');
});

test('errors: generic 401, mfa_required, 429 with Retry-After, validation lists, network failure', async () => {
  const api = createApi({ fetchImpl: mock([
    { status: 401, body: { detail: 'Invalid credentials' } },
    { status: 401, body: { detail: 'mfa_required' } },
    { status: 429, body: { detail: 'Too many failed attempts. Try again later.' }, retryAfter: '45' },
    { status: 422, body: { detail: [{ loc: ['body', 'timezone'], msg: 'Value error, Unknown IANA timezone' }] } },
  ]).f });
  await assert.rejects(api.login('a@b.co', 'x'), (e) => e instanceof ApiError && e.status === 401 && e.detail === 'Invalid credentials');
  await assert.rejects(api.login('a@b.co', 'x'), (e) => e.detail === 'mfa_required');
  await assert.rejects(api.login('a@b.co', 'x'), (e) => e.status === 429 && e.retryAfter === 45);
  await assert.rejects(api.createCase({}), (e) => e.status === 422 && e.detail === 'timezone: Unknown IANA timezone');
  const down = createApi({ fetchImpl: async () => { throw new TypeError('fetch failed'); } });
  await assert.rejects(down.cases(), (e) => e.status === 0 && /Cannot reach/.test(e.detail));
});

test('401 on a data call triggers onUnauthorized; 401 on login/me does not', async () => {
  let n = 0;
  const api = createApi({ onUnauthorized: () => { n++; }, fetchImpl: mock([{ status: 401, body: { detail: 'x' } }, { status: 401, body: { detail: 'x' } }, { status: 401, body: { detail: 'x' } }]).f });
  await assert.rejects(api.cases());
  await assert.rejects(api.me());
  await assert.rejects(api.login('a@b.co', 'x'));
  assert.equal(n, 1);
});

test('ids are URL-encoded so a hostile id cannot change the path; queries are encoded', async () => {
  const { f, calls } = mock([{ status: 200, body: {} }, { status: 200, body: {} }]);
  const api = createApi({ fetchImpl: f });
  await api.proof('a/../b', 'x?y#z');
  await api.search('c1', 'foo bar&x=1');
  assert.equal(calls[0].url, '/api/v1/cases/a%2F..%2Fb/proofs/x%3Fy%23z');
  assert.equal(calls[1].url, '/api/v1/cases/c1/search?q=foo+bar%26x%3D1');
  assert.equal(api.downloadUrl('c1', 'd1'), '/api/v1/cases/c1/documents/d1/download');
});

test('messageOf never echoes unexpected shapes', () => {
  assert.equal(messageOf({ evil: '<script>' }), 'Request failed');
  assert.equal(messageOf(undefined), 'Request failed');
  assert.equal(messageOf('x'.repeat(1000)).length, 300);
});
