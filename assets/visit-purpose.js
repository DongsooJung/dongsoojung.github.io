(() => {
  'use strict';

  const dialog = document.getElementById('visit-purpose');
  if (!dialog?.showModal || !window.crypto?.randomUUID) return;

  const storageKey = 'stargate-visit-purpose-v1';
  const storage = (type, callback) => {
    try { return callback(window[type]); } catch { return null; }
  };
  if (storage('localStorage', data => data.getItem(storageKey))
      || storage('sessionStorage', data => data.getItem(storageKey))) return;

  const workerOrigin = 'https://stargate.stargate8225.workers.dev';
  const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
  const base = isLocal ? location.origin : workerOrigin;
  const form = document.getElementById('visit-purpose-form');
  const status = document.getElementById('visit-purpose-status');
  const done = document.getElementById('visit-purpose-done');
  const choices = form.querySelector('fieldset');
  const submit = form.querySelector('button[type="submit"]');
  let submission;
  const skipKey = 'stargate-visit-purpose-skip-v1';
  const koreaDay = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  let skipInFlight = false;
  function readSkip() {
    for (const type of ['localStorage','sessionStorage']) {
      const item = storage(type, data => JSON.parse(data.getItem(skipKey) || 'null'));
      if (item?.date === koreaDay() && item.id) return item;
    }
    return null;
  }
  function writeSkip(item) {
    for (const type of ['localStorage','sessionStorage']) storage(type, data => data.setItem(skipKey, JSON.stringify(item)));
  }
  async function recordSkip() {
    if (skipInFlight || form.hidden) return;
    const item = readSkip() || { date: koreaDay(), id: crypto.randomUUID(), saved: false };
    if (item.saved) return;
    writeSkip(item);
    skipInFlight = true;
    try {
      const response = await fetch(base + '/api/analytics/record_visit_purpose_skip', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'omit',
        referrerPolicy: 'no-referrer', keepalive: true, body: JSON.stringify({ submission_id: item.id })
      });
      if (response.ok && (await response.json()).saved === true) writeSkip({ ...item, saved: true });
    } catch { /* Keep the ID for a same-day retry without double counting. */ }
    finally { skipInFlight = false; }
  }

  dialog.addEventListener('close', () => {
    storage('sessionStorage', data => data.setItem(storageKey, '1'));
  });
  dialog.querySelectorAll('[data-dismiss-survey]').forEach(button => {
    button.addEventListener('click', () => {
      if (button.hasAttribute('data-skip-survey')) void recordSkip();
      dialog.close();
    });
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;

    if (!submission) {
      const purpose = new FormData(form).get('purpose');
      if (!purpose) return;
      submission = { purpose, submission_id: crypto.randomUUID() };
      choices.disabled = true;
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    submit.disabled = true;
    status.textContent = '응답을 저장하고 있습니다.';
    try {
      const response = await fetch(base + '/api/analytics/record_visit_purpose', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        body: JSON.stringify(submission),
        signal: controller.signal,
      });
      if (!response.ok || (await response.json()).saved !== true) throw new Error('Survey was not saved');
      storage('localStorage', data => data.setItem(storageKey, '1'));
      form.hidden = true;
      done.hidden = false;
      if (dialog.open) done.querySelector('button').focus();
    } catch {
      status.textContent = '응답을 저장하지 못했습니다. 다시 제출하거나 건너뛰실 수 있습니다.';
    } finally {
      clearTimeout(timeout);
      submit.disabled = false;
    }
  });

  // Retry an unacknowledged same-day skip on the next eligible popup.
  if (readSkip()?.saved === false) void recordSkip();
  dialog.showModal();
})();
