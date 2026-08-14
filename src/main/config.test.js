const test = require('node:test');
const assert = require('node:assert/strict');
const { publicConfig } = require('./public-config');

test('public configuration exposes credential presence without secret values or paths', () => {
  const payload = publicConfig({
    apiKey: 'sk-secret',
    githubToken: 'ghp_secret',
    baseUrl: 'https://user:pass@example.test',
    workspace: 'C:\\private\\project',
  });
  assert.deepEqual(payload, {
    hasApiKey: true,
    hasGithubToken: true,
  });
  assert.equal(JSON.stringify(payload).includes('secret'), false);
});
