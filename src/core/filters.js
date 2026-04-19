const DOC_PREFIXES = ['docs/', 'doc/'];

function normalizeFilterPath(value) {
  if (typeof value !== 'string') return null;

  let path = value.trim();
  if (!path) return null;

  path = path.replace(/\\/g, '/');
  path = path.replace(/\/+/g, '/');
  while (path.startsWith('./')) {
    path = path.slice(2);
  }
  while (path.startsWith('/')) {
    path = path.slice(1);
  }

  for (const prefix of DOC_PREFIXES) {
    if (path.startsWith(prefix)) {
      path = path.slice(prefix.length);
      break;
    }
  }

  path = path.replace(/\/+$/, '');
  path = path.replace(/^\/+/, '');

  if (path === 'docs' || path === 'doc') {
    return null;
  }

  return path || null;
}

export function normalizeFilterPaths(values) {
  const rawValues = Array.isArray(values) ? values : values ? [values] : [];
  const normalized = rawValues
    .map(normalizeFilterPath)
    .filter(Boolean);
  return [...new Set(normalized)];
}
