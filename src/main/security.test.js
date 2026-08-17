const test = require('node:test');
const assert = require('node:assert/strict');
const {
  classifyRendererUrl,
  commandLineMatchesRecord,
  isExternalUrl,
  isPluginPackageName,
  normalizeAllowBuildKeys,
  normalizeHarnessOrigin,
  normalizeLoopbackHost,
  parseGithubInstallSpec,
  sameStringSet,
  sanitizeEnvironment,
} = require('./security');

test('accepts only exact loopback Harness origins', () => {
  assert.equal(normalizeLoopbackHost('127.0.0.1'), '127.0.0.1');
  assert.equal(normalizeLoopbackHost('LOCALHOST'), 'localhost');
  assert.equal(normalizeLoopbackHost('0.0.0.0'), null);
  assert.equal(normalizeHarnessOrigin('http://127.0.0.1:3080/path'), 'http://127.0.0.1:3080');
  assert.equal(normalizeHarnessOrigin('http://127.0.0.1.evil.test:3080'), null);
  assert.equal(normalizeHarnessOrigin('https://127.0.0.1:3080'), null);
});

test('classifies exact desktop pages and the selected Harness origin', () => {
  const expected = {
    bootUrl: 'file:///app/boot.html',
    marketplaceUrl: 'file:///app/marketplace/index.html',
    harnessOrigin: 'http://127.0.0.1:3080',
  };
  assert.equal(classifyRendererUrl('file:///app/boot.html#ready', expected), 'boot');
  assert.equal(classifyRendererUrl('file:///app/marketplace/index.html', expected), 'marketplace');
  assert.equal(classifyRendererUrl('http://127.0.0.1:3080/settings', expected), 'harness');
  assert.equal(classifyRendererUrl('file:///app/other.html', expected), null);
  assert.equal(classifyRendererUrl('http://127.0.0.1.evil.test:3080', expected), null);
});

test('external navigation is HTTPS-only and rejects embedded credentials', () => {
  assert.equal(isExternalUrl('https://github.com/deepseek-ai/deepseek-harness'), true);
  assert.equal(isExternalUrl('http://github.com/deepseek-ai/deepseek-harness'), false);
  assert.equal(isExternalUrl('https://user:pass@example.com'), false);
  assert.equal(isExternalUrl('file:///C:/Windows/System32/drivers/etc/hosts'), false);
});

test('plugin installation inputs stay within GitHub and npm name syntax', () => {
  assert.deepEqual(parseGithubInstallSpec('github:owner/dsh-loop#abc1234'), {
    spec: 'github:owner/dsh-loop#abc1234',
    owner: 'owner',
    repo: 'dsh-loop',
    ref: 'abc1234',
  });
  assert.equal(parseGithubInstallSpec('npm:malware'), null);
  assert.equal(parseGithubInstallSpec('github:owner/repo#../../main'), null);
  assert.equal(isPluginPackageName('@dsh-external/dsh-loop'), true);
  assert.equal(isPluginPackageName('../outside'), false);
});

test('allow-build retries require a validated, identical key set', () => {
  const keys = normalizeAllowBuildKeys(['@dsh-external/dsh-loop', 'github.com/owner/repo']);
  assert.deepEqual(keys, ['@dsh-external/dsh-loop', 'github.com/owner/repo']);
  assert.deepEqual(normalizeAllowBuildKeys(['../../outside']), []);
  assert.equal(sameStringSet(keys, [...keys].reverse()), true);
  assert.equal(sameStringSet(keys, ['other']), false);
});

test('plugin subprocess environments omit ambient credentials', () => {
  const env = sanitizeEnvironment({
    PATH: 'C:\\bin',
    TEMP: 'C:\\tmp',
    DEEPSEEK_API_KEY: 'secret',
    OPENAI_KEY: 'secret-2',
    GITHUB_TOKEN: 'token',
    AWS_SECRET_ACCESS_KEY: 'aws',
    GOOGLE_APPLICATION_CREDENTIALS: 'creds.json',
    ELECTRON_RUN_AS_NODE: '1',
  });
  assert.deepEqual(env, { PATH: 'C:\\bin', TEMP: 'C:\\tmp' });
});

test('stale process ownership requires the sealed power profile, recorded CLI, host and port', () => {
  const record = {
    version: 2,
    profile: 'power',
    pid: 42,
    command: 'C:\\Program Files\\nodejs\\node.exe',
    args: ['D:\\app\\apps\\cli\\lib\\bin.js', '--profile', 'power', '--host', '127.0.0.1', '--port', '3080'],
    host: '127.0.0.1',
    port: 3080,
  };
  const owned = '"C:\\Program Files\\nodejs\\node.exe" "D:\\app\\apps\\cli\\lib\\bin.js" --profile power --host 127.0.0.1 --port 3080';
  assert.equal(commandLineMatchesRecord(record, owned, '127.0.0.1', 3080), true);
  assert.equal(commandLineMatchesRecord(record, 'node.exe C:\\other\\server.js --port 3080', '127.0.0.1', 3080), false);
  assert.equal(commandLineMatchesRecord(record, owned, '127.0.0.1', 3081), false);

  assert.equal(commandLineMatchesRecord({ ...record, profile: 'web' }, owned, '127.0.0.1', 3080), false);
  assert.equal(commandLineMatchesRecord({
    ...record,
    args: ['D:\\app\\apps\\cli\\lib\\bin.js', '--profile', 'web', '--host', '127.0.0.1', '--port', '3080'],
  }, owned.replace('--profile power', '--profile web'), '127.0.0.1', 3080), false);
  assert.equal(commandLineMatchesRecord(record, owned.replace('--profile power', '--profile power-shadow'), '127.0.0.1', 3080), false);
  assert.equal(commandLineMatchesRecord(record, `${owned} --profile web`, '127.0.0.1', 3080), false);
});

test('installed and npx ownership records preserve the same sealed power profile', () => {
  const base = {
    version: 2,
    profile: 'power',
    pid: 43,
    host: '127.0.0.1',
    port: 3080,
  };
  const installed = {
    ...base,
    command: 'C:\\Users\\dev\\AppData\\Roaming\\npm\\dsh.cmd',
    args: ['--profile', 'power', '--host', '127.0.0.1', '--port', '3080'],
  };
  assert.equal(commandLineMatchesRecord(
    installed,
    '"C:\\Users\\dev\\AppData\\Roaming\\npm\\dsh.cmd" --profile power --host 127.0.0.1 --port 3080',
    '127.0.0.1',
    3080,
  ), true);

  const npx = {
    ...base,
    command: 'C:\\Node\\npx.cmd',
    args: ['--yes', '@deepseek-ai/dsh', '--profile', 'power', '--host', '127.0.0.1', '--port', '3080'],
  };
  assert.equal(commandLineMatchesRecord(
    npx,
    'C:\\Node\\npx.cmd --yes @deepseek-ai/dsh --profile power --host 127.0.0.1 --port 3080',
    '127.0.0.1',
    3080,
  ), true);
});
