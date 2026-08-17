const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

test('Power marketplace renderer is a read-only catalog', () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, 'marketplace.js'), 'utf8');

  assert.match(html, /固定 power profile/);
  assert.doesNotMatch(html, /data-act="(?:install|remove)"/);
  assert.doesNotMatch(script, /\.installPlugin\b/);
  assert.doesNotMatch(script, /\.uninstallPlugin\b/);
  assert.match(script, /data-act="open"/);
});
