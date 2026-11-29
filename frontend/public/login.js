/* CASE-OPS login page controller. Talks to the real API; all output goes through textContent (no HTML strings).
   The password is never stored: it lives in the input until the request is sent, then is cleared. */
(() => {
  'use strict';

  const { createApi } = window.CaseOpsApi;
  const api = createApi();
  const APP_URL = 'app.html';
  const $ = (id) => document.getElementById(id);

  const form = $('login-form');
  const email = $('official-email');
  const pass = $('password-input');
  const totpField = $('totp-field');
  const totp = $('totp-input');
  const btn = $('sign-in-btn');
  const label = $('sign-in-label');
  const spinner = $('sign-in-spinner');
  const alertEl = $('form-alert');
  const status = $('login-status');
  const errs = { email: $('email-error'), password: $('password-error'), totp: $('totp-error') };

  let busy = false;
  let countdown = null;

  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  function showAlert(msg) { alertEl.textContent = msg; alertEl.hidden = false; }
  function clearErrors() {
    alertEl.hidden = true; alertEl.textContent = '';
    for (const node of Object.values(errs)) { node.hidden = true; node.textContent = ''; }
    [email, pass, totp].forEach((i) => i.removeAttribute('aria-invalid'));
  }
  function fieldError(input, node, msg) { node.textContent = msg; node.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); }

  function setBusy(on, text) {
    busy = on;
    btn.disabled = on;
    spinner.hidden = !on;
    label.textContent = text || 'Sign In';
    form.setAttribute('aria-busy', String(on));
  }

  /* Lockout comes from the server (429 + Retry-After). One static message; the countdown lives on the button. */
  function startLock(seconds) {
    clearInterval(countdown);
    const until = Date.now() + seconds * 1000;
    showAlert(`Too many failed attempts. Sign-in is paused for ${seconds >= 60 ? Math.ceil(seconds / 60) + ' minute' + (seconds > 60 ? 's' : '') : seconds + ' seconds'}.`);
    const tick = () => {
      const left = Math.ceil((until - Date.now()) / 1000);
      if (left <= 0) { clearInterval(countdown); countdown = null; setBusy(false); alertEl.hidden = true; return; }
      setBusy(false); btn.disabled = true; label.textContent = `Try again in ${left}s`;
    };
    tick();
    countdown = setInterval(tick, 1000);
  }

  $('toggle-password-btn').addEventListener('click', (e) => {
    const show = pass.type === 'password';
    pass.type = show ? 'text' : 'password';
    $('toggle-password-icon').textContent = show ? 'visibility_off' : 'visibility';
    e.currentTarget.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    e.currentTarget.setAttribute('aria-pressed', String(show));
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || countdown) return;
    clearErrors();
    status.hidden = true;

    const em = email.value.trim();
    if (!EMAIL_RE.test(em) || em.length > 254) return fieldError(email, errs.email, 'Enter your official email address.');
    if (!pass.value || pass.value.length > 128) return fieldError(pass, errs.password, 'Enter your password.');
    const code = totp.value.trim();
    if (!totpField.hidden && !/^\d{6}$/.test(code)) return fieldError(totp, errs.totp, 'Enter the 6-digit code from your authenticator app.');

    setBusy(true, 'Signing in…');
    try {
      await api.login(em, pass.value, totpField.hidden ? undefined : code);
      pass.value = ''; totp.value = '';
      status.textContent = 'Signed in • Opening your workspace…';
      status.hidden = false;
      location.replace(APP_URL);
      return;
    } catch (err) {
      pass.value = '';
      if (err.status === 401 && err.detail === 'mfa_required') {
        totpField.hidden = false;
        setBusy(false);
        showAlert('Enter the code from your authenticator app, then type your password again.');
        pass.focus();
        return;
      }
      if (err.status === 429) { startLock(err.retryAfter || 30); return; }
      if (err.status === 401) showAlert('Invalid email, password or code.');
      else if (err.status === 0) showAlert(err.detail);
      else if (err.status === 422) showAlert('Check the email and password format and try again.');
      else showAlert('Something went wrong. Please try again.');
      totp.value = '';
    }
    setBusy(false);
    pass.focus();
  });

  // Already signed in? Skip the form.
  api.me().then(() => location.replace(APP_URL)).catch(() => { /* not signed in: stay here */ });
})();
