const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('homepage uses the fixed editorial monochrome theme without a theme toggle', () => {
  // Editorial Mono: white paper (#FFFFFF) on ink (#111111) is fixed; there is no dark mode switch.
  assert.match(html, /<html lang="ko"(?:\s[^>]*)?>/);
  assert.match(html, /<meta name="theme-color" content="#ffffff">/);
  assert.match(html, /--paper:#FFFFFF;/);
  assert.match(html, /--ink:#111111;/);
  assert.match(html, /background:var\(--paper\)/);
  assert.match(html, /color:var\(--ink\)/);

  // The legacy light/dark theme toggle and saved-theme logic must stay removed.
  assert.doesNotMatch(html, /data-theme\s*=/);
  assert.doesNotMatch(html, /prefers-color-scheme/);
  assert.doesNotMatch(html, /themes\.includes\(/);
  assert.doesNotMatch(html, /dataset\.theme/);
  assert.doesNotMatch(html, /theme-boot\.js|data-theme-toggle|localStorage/);
});
