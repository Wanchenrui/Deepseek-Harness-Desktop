const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);
const SECRET_ENV_NAME = /(key|token|secret|password|credential|cookie|auth)/i;

function normalizeLoopbackHost(value) {
  const host = String(value || '').trim().toLowerCase();
  return LOOPBACK_HOSTS.has(host) ? host : null;
}

function normalizeHarnessOrigin(value) {
  try {
    const url = new URL(String(value || ''));
    if (url.protocol !== 'http:' || url.username || url.password || !normalizeLoopbackHost(url.hostname)) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function documentUrl(value) {
  try {
    const url = new URL(String(value || ''));
    url.hash = '';
    url.search = '';
    return url.href;
  } catch {
    return '';
  }
}

function classifyRendererUrl(value, expected) {
  const url = documentUrl(value);
  if (!url) {
    return null;
  }
  if (url === documentUrl(expected.bootUrl)) {
    return 'boot';
  }
  if (url === documentUrl(expected.marketplaceUrl)) {
    return 'marketplace';
  }
  const harnessOrigin = normalizeHarnessOrigin(expected.harnessOrigin);
  try {
    const parsed = new URL(value);
    if (harnessOrigin && parsed.origin === harnessOrigin) {
      return 'harness';
    }
  } catch {
    return null;
  }
  return null;
}

function isExternalUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function sanitizeEnvironment(source = process.env) {
  const result = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined || SECRET_ENV_NAME.test(key)) {
      continue;
    }
    result[key] = value;
  }
  delete result.ELECTRON_RUN_AS_NODE;
  delete result.ELECTRON_NO_ASAR;
  return result;
}

function parseGithubInstallSpec(value) {
  const spec = String(value || '').trim();
  const match = /^github:([a-z0-9](?:[a-z0-9-]{0,38}))\/([a-z0-9][a-z0-9._-]{0,99})(?:#([a-z0-9][a-z0-9._/-]{0,199}))?$/i.exec(spec);
  if (!match || spec.includes('..') || spec.includes('//')) {
    return null;
  }
  return {
    spec,
    owner: match[1],
    repo: match[2],
    ref: match[3] || '',
  };
}

function isPluginPackageName(value) {
  const name = String(value || '').trim();
  return name.length <= 214
    && !name.includes('..')
    && /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(name);
}

function normalizeAllowBuildKeys(values) {
  if (!Array.isArray(values)) {
    return [];
  }
  const keys = [];
  for (const value of values) {
    const key = String(value || '').trim();
    if (!key || key.length > 120 || key.includes('..') || key.includes('//')) {
      return [];
    }
    if (!/^@?[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,2}$/i.test(key)) {
      return [];
    }
    if (!keys.includes(key)) {
      keys.push(key);
    }
  }
  return keys;
}

function sameStringSet(left, right) {
  const a = [...new Set(left || [])].sort();
  const b = [...new Set(right || [])].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function normalizeCommandText(value) {
  return String(value || '').toLowerCase().replace(/\\/g, '/').replace(/\s+/g, ' ');
}

function commandLineMatchesRecord(record, commandLine, host, port) {
  if (!record || record.version !== 1 || !Number.isInteger(record.pid) || record.pid <= 0) {
    return false;
  }
  const expectedHost = normalizeLoopbackHost(host);
  if (!expectedHost || record.host !== expectedHost || Number(record.port) !== Number(port)) {
    return false;
  }
  const args = Array.isArray(record.args) ? record.args : [];
  const entry = args[0];
  if (!entry || !args.includes('web')) {
    return false;
  }
  const line = normalizeCommandText(commandLine);
  const required = [entry, ' web ', '--host', expectedHost, '--port', String(Number(port))]
    .map(normalizeCommandText);
  return required.every((value) => line.includes(value));
}

module.exports = {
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
};
