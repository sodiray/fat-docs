import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join, matchesGlob, relative } from 'node:path';

export const DOCIGNORE_FILENAME = '.docignore';

const MARKDOWN_EXTENSIONS = ['.md', '.mdx'];

const hasMarkdownExtension = (name) => {
  const lower = name.toLowerCase();
  return MARKDOWN_EXTENSIONS.some((ext) => lower.endsWith(ext));
};

export function createDocIgnoreMatcher(docsDir) {
  const ignoreFilePath = join(docsDir, DOCIGNORE_FILENAME);
  const rules = existsSync(ignoreFilePath)
    ? parseDocIgnore(readFileSync(ignoreFilePath, 'utf-8'))
    : [];

  return {
    ignoreFilePath,
    ruleCount: rules.length,
    isIgnored: (relativePath) => isIgnoredByRules(relativePath, rules),
  };
}

export async function findMarkdownFiles(docsDir, { ignoreMatcher = null } = {}) {
  const files = [];

  async function walk(currentDir) {
    const entries = await readdir(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }

      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }

      if (!entry.isFile() || !hasMarkdownExtension(entry.name)) {
        continue;
      }

      const relativePath = toPortablePath(relative(docsDir, fullPath));
      if (ignoreMatcher?.isIgnored(relativePath)) {
        continue;
      }

      files.push(fullPath);
    }
  }

  await walk(docsDir);
  return files.sort((left, right) => left.localeCompare(right));
}

export function findMarkdownFilesSync(docsDir, { ignoreMatcher = null } = {}) {
  const files = [];

  function walk(currentDir) {
    const entries = readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }

      const fullPath = join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }

      if (!entry.isFile() || !hasMarkdownExtension(entry.name)) {
        continue;
      }

      const relativePath = toPortablePath(relative(docsDir, fullPath));
      if (ignoreMatcher?.isIgnored(relativePath)) {
        continue;
      }

      files.push(fullPath);
    }
  }

  walk(docsDir);
  return files.sort((left, right) => left.localeCompare(right));
}

function parseDocIgnore(content) {
  const lines = content.split(/\r?\n/);
  const rules = [];

  for (const rawLine of lines) {
    const parsed = parseDocIgnoreLine(rawLine);
    if (!parsed) {
      continue;
    }

    rules.push(parsed);
  }

  return rules;
}

function parseDocIgnoreLine(rawLine) {
  let line = String(rawLine ?? '').trim();
  if (!line) {
    return null;
  }

  if (line.startsWith('\\#') || line.startsWith('\\!')) {
    line = line.slice(1);
  } else if (line.startsWith('#')) {
    return null;
  }

  let negated = false;
  if (line.startsWith('!')) {
    negated = true;
    line = line.slice(1).trim();
  }

  const pattern = normalizePattern(line);
  if (!pattern) {
    return null;
  }

  const globs = buildGlobCandidates(pattern);
  if (globs.length === 0) {
    return null;
  }

  return {
    negated,
    matches: (relativePath) => matchesAnyGlob(relativePath, globs),
  };
}

function normalizePattern(value) {
  let pattern = toPortablePath(String(value ?? '').trim());
  if (!pattern) {
    return '';
  }

  while (pattern.startsWith('./')) {
    pattern = pattern.slice(2);
  }

  while (pattern.startsWith('/')) {
    pattern = pattern.slice(1);
  }

  pattern = pattern.replace(/\/+/g, '/');
  return pattern;
}

function buildGlobCandidates(pattern) {
  const directoryOnly = pattern.endsWith('/');
  const normalizedPattern = pattern.replace(/\/+$/, '');
  if (!normalizedPattern) {
    return [];
  }

  const hasSlash = normalizedPattern.includes('/');
  const hasWildcard = /[*?[\]{}]/.test(normalizedPattern);

  if (directoryOnly) {
    if (!hasSlash && !hasWildcard) {
      return [
        `**/${normalizedPattern}`,
        `**/${normalizedPattern}/**`,
      ];
    }

    return [
      normalizedPattern,
      `${normalizedPattern}/**`,
    ];
  }

  if (!hasSlash && !hasWildcard) {
    return [
      `**/${normalizedPattern}`,
      `**/${normalizedPattern}/**`,
    ];
  }

  if (!hasSlash) {
    return [`**/${normalizedPattern}`];
  }

  return [normalizedPattern];
}

function isIgnoredByRules(relativePath, rules) {
  const normalizedPath = normalizePattern(relativePath);
  if (!normalizedPath || rules.length === 0) {
    return false;
  }

  let ignored = false;
  for (const rule of rules) {
    if (!rule.matches(normalizedPath)) {
      continue;
    }

    ignored = !rule.negated;
  }

  return ignored;
}

function matchesAnyGlob(relativePath, globs) {
  for (const glob of globs) {
    try {
      if (matchesGlob(relativePath, glob)) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}

function toPortablePath(value) {
  return value.replace(/\\/g, '/');
}
