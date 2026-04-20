import { readFile } from 'fs/promises';
import { createHash } from 'crypto';
import { basename, extname, relative } from 'path';
import { DOCUMENT_PREFIX, embedBatch, getEmbedder } from './embeddings.js';
import { createDocIgnoreMatcher, findMarkdownFiles } from './docignore.js';
import {
  clearAll,
  deleteDocumentAndChunksByPath,
  getCounts,
  getIndexedDocumentPaths,
  getIndexedFileHashes,
  insertChunk,
  openDb,
  rebuildGroupRegistry,
  rebuildTagRegistry,
  replaceDocumentGroups,
  replaceDocumentTags,
  upsertIndexedFile,
  upsertDocument,
  writeSchemaVersion,
} from './db.js';

const MAX_EMBED_TEXT_LENGTH = 20000;
const MAX_EMBED_BATCH_SIZE = 32;
const FRONT_MATTER_PATTERN = /^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/;
const FRONT_MATTER_CAPTURE_PATTERN = /^---\s*\r?\n([\s\S]*?)\r?\n---\s*(?:\r?\n|$)/;
const EMPTY_LIST_HASH = hashContent('[]');

const safeProgress = (onProgress, payload) => {
  if (typeof onProgress !== 'function') return;
  try {
    const result = onProgress(payload);
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch {
    /* never let progress reporting kill indexing */
  }
};

export async function runIndex(docsDir, dbPath, cacheDir, { force = false, onProgress } = {}) {
  const ignoreMatcher = createDocIgnoreMatcher(docsDir);
  const markdownFiles = await findMarkdownFiles(docsDir, { ignoreMatcher });
  const db = openDb(dbPath, { skipSchemaCheck: force });
  const startedAt = Date.now();
  let hiddenCount = 0;

  if (force) {
    process.stderr.write('Force rebuild requested. Clearing existing index.\n');
    clearAll(db);
    writeSchemaVersion(db);
  }

  const embedder = await getEmbedder(cacheDir);
  const existingHashes = force ? new Map() : getIndexedFileHashes(db);
  const indexedDocumentPaths = force ? [] : getIndexedDocumentPaths(db);
  const fileEntries = [];
  const currentPaths = new Set();

  for (const filePath of markdownFiles) {
    const rawContent = await readFile(filePath, 'utf-8');
    if (isHiddenDocument(rawContent)) {
      hiddenCount += 1;
      continue;
    }

    const tags = extractNormalizedFrontMatterList(rawContent, 'tags');
    const groups = extractNormalizedFrontMatterList(rawContent, 'groups');
    const content = stripLeadingFrontMatter(rawContent);
    const relativePath = relative(docsDir, filePath).replace(/\\/g, '/');
    const contentHash = hashContent(content);
    const tagHash = hashList(tags);
    const groupHash = hashList(groups);

    fileEntries.push({
      filePath,
      relativePath,
      content,
      contentHash,
      tags,
      tagHash,
      groups,
      groupHash,
    });
    currentPaths.add(relativePath);
  }

  const stalePaths = new Set();
  if (!force) {
    for (const indexedPath of existingHashes.keys()) {
      if (!currentPaths.has(indexedPath)) {
        stalePaths.add(indexedPath);
      }
    }

    if (existingHashes.size === 0) {
      for (const indexedPath of indexedDocumentPaths) {
        if (!currentPaths.has(indexedPath)) {
          stalePaths.add(indexedPath);
        }
      }
    }
  }

  for (const stalePath of stalePaths) {
    deleteDocumentAndChunksByPath(db, stalePath);
  }

  const filesToIndex = force
    ? fileEntries
    : fileEntries.filter((entry) => {
        const existing = existingHashes.get(entry.relativePath);
        if (!existing) {
          return true;
        }

        const existingTagHash = existing.tag_hash ?? EMPTY_LIST_HASH;
        const existingGroupHash = existing.group_hash ?? EMPTY_LIST_HASH;
        return (
          existing.content_hash !== entry.contentHash ||
          existingTagHash !== entry.tagHash ||
          existingGroupHash !== entry.groupHash
        );
      });
  const skippedCount = force ? 0 : fileEntries.length - filesToIndex.length;

  safeProgress(onProgress, {
    phase: 'start',
    total: filesToIndex.length,
    message: `Indexing ${filesToIndex.length} file(s)`,
  });

  let indexedChunkCount = 0;
  for (let index = 0; index < filesToIndex.length; index++) {
    const { filePath, relativePath, content, contentHash, tags, tagHash, groups, groupHash } = filesToIndex[index];
    const fallbackTitle = basename(filePath, extname(filePath));
    const parsed = chunkMarkdown(content, fallbackTitle);

    deleteDocumentAndChunksByPath(db, relativePath);

    const embeddable = [];
    for (const chunk of parsed.chunks) {
      const textForEmbedding = buildEmbeddingText(chunk.section, chunk.content);
      if (!textForEmbedding) continue;
      embeddable.push({ chunk, textForEmbedding });
    }

    const embeddings = await embedTexts(
      embedder,
      embeddable.map((entry) => entry.textForEmbedding)
    );

    const chunkEmbeddings = [];
    for (let i = 0; i < embeddable.length; i++) {
      const { chunk } = embeddable[i];
      const embedding = embeddings[i];

      insertChunk(db, {
        path: relativePath,
        section: chunk.section,
        startLine: chunk.startLine,
        endLine: chunk.endLine,
        chunkOrder: chunk.chunkOrder,
        content: chunk.content,
        embedding,
      });

      chunkEmbeddings.push(embedding);
      indexedChunkCount += 1;
    }

    if (chunkEmbeddings.length > 0) {
      upsertDocument(db, {
        path: relativePath,
        title: parsed.title,
        chunkCount: chunkEmbeddings.length,
        docEmbedding: averageEmbeddings(chunkEmbeddings),
      });
    }

    upsertIndexedFile(db, {
      path: relativePath,
      contentHash,
      tagHash,
      groupHash,
      indexedAt: Date.now(),
    });
    replaceDocumentTags(db, { path: relativePath, tags });
    replaceDocumentGroups(db, { path: relativePath, groups });

    process.stderr.write(
      `[${index + 1}/${filesToIndex.length}] indexed ${relativePath} (${parsed.chunks.length} chunks)\n`
    );

    safeProgress(onProgress, {
      phase: 'file',
      index: index + 1,
      total: filesToIndex.length,
      path: relativePath,
      chunks: parsed.chunks.length,
      message: `Indexed ${index + 1}/${filesToIndex.length}: ${relativePath} (${parsed.chunks.length} chunks)`,
    });
  }

  rebuildTagRegistry(db);
  rebuildGroupRegistry(db);

  const counts = getCounts(db);
  db.close();

  const elapsedMs = Date.now() - startedAt;
  const deletedCount = stalePaths.size;
  process.stderr.write(
    `Done. docs=${counts.docs}, chunks=${counts.nodes}, indexed=${filesToIndex.length}, skipped=${skippedCount}, deleted=${deletedCount}, new_chunks=${indexedChunkCount}, ignored_rules=${ignoreMatcher.ruleCount}, hidden=${hiddenCount}, elapsed=${elapsedMs}ms.\n`
  );

  safeProgress(onProgress, {
    phase: 'done',
    total: filesToIndex.length,
    docs: counts.docs,
    chunks: counts.nodes,
    elapsedMs,
    message: `Done: ${counts.docs} docs, ${counts.nodes} chunks, ${elapsedMs}ms`,
  });
}

async function embedTexts(embedder, texts) {
  if (texts.length === 0) return [];
  if (texts.length <= MAX_EMBED_BATCH_SIZE) {
    return embedBatch(embedder, texts, { prefix: DOCUMENT_PREFIX });
  }

  const results = [];
  for (let start = 0; start < texts.length; start += MAX_EMBED_BATCH_SIZE) {
    const slice = texts.slice(start, start + MAX_EMBED_BATCH_SIZE);
    const vectors = await embedBatch(embedder, slice, { prefix: DOCUMENT_PREFIX });
    for (const vector of vectors) results.push(vector);
  }
  return results;
}

function chunkMarkdown(content, fallbackTitle) {
  const lines = content.split('\n');
  const headings = findHeadings(lines);

  if (headings.length === 0) {
    return {
      title: fallbackTitle,
      chunks: [
        {
          section: fallbackTitle,
          startLine: 1,
          endLine: lines.length,
          chunkOrder: 0,
          content: content.trim(),
        },
      ],
    };
  }

  const title = headings[0].title || fallbackTitle;
  const chunks = [];
  for (let index = 0; index < headings.length; index++) {
    const current = headings[index];
    const next = headings[index + 1];
    const sectionLines = lines.slice(current.lineIndex + 1, next?.lineIndex ?? lines.length);
    const sectionContent = sectionLines.join('\n').trim();

    chunks.push({
      section: current.title,
      startLine: current.lineIndex + 1,
      endLine: next?.lineIndex ?? lines.length,
      chunkOrder: index,
      content: sectionContent || current.title,
    });
  }

  return { title, chunks };
}

function findHeadings(lines) {
  const headings = [];
  const headingPattern = /^\s{0,3}(#{1,6})\s+(.+?)\s*$/;

  let inCodeFence = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];

    if (line.trimStart().startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }

    if (inCodeFence) {
      continue;
    }

    const match = line.match(headingPattern);
    if (!match) {
      continue;
    }

    headings.push({
      lineIndex: index,
      title: normalizeHeading(match[2]),
    });
  }

  return headings;
}

function normalizeHeading(value) {
  return value.replace(/\s+#+\s*$/, '').trim();
}

function buildEmbeddingText(section, content) {
  const merged = `${section}\n\n${content}`.trim();
  if (!merged) {
    return '';
  }

  if (merged.length <= MAX_EMBED_TEXT_LENGTH) {
    return merged;
  }

  return merged.slice(0, MAX_EMBED_TEXT_LENGTH);
}

function hashContent(content) {
  return createHash('sha256').update(content).digest('hex');
}

function hashList(values) {
  if (!Array.isArray(values) || values.length === 0) {
    return EMPTY_LIST_HASH;
  }
  return hashContent(JSON.stringify(values));
}

function stripLeadingFrontMatter(content) {
  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  if (!normalized.startsWith('---')) {
    return normalized;
  }

  const match = normalized.match(FRONT_MATTER_PATTERN);
  if (!match) {
    return normalized;
  }

  return normalized.slice(match[0].length);
}

function extractNormalizedFrontMatterList(content, fieldName) {
  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const match = normalized.match(FRONT_MATTER_CAPTURE_PATTERN);
  if (!match) {
    return [];
  }

  const lines = match[1].split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const keyValueMatch = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)\s*$/);
    if (!keyValueMatch) {
      continue;
    }

    const key = keyValueMatch[1];
    const rawValue = keyValueMatch[2];
    if (key !== fieldName) {
      continue;
    }

    if (rawValue.startsWith('[')) {
      return normalizeList(parseInlineStringArray(rawValue));
    }

    if (rawValue.trim() !== '') {
      return normalizeList([unquote(rawValue)]);
    }

    const values = [];
    let cursor = index + 1;
    while (cursor < lines.length) {
      const listMatch = lines[cursor].match(/^\s*-\s*(.+)\s*$/);
      if (!listMatch) {
        break;
      }
      values.push(unquote(listMatch[1]));
      cursor += 1;
    }
    return normalizeList(values);
  }

  return [];
}

function isHiddenDocument(content) {
  const normalized = content.startsWith('\uFEFF') ? content.slice(1) : content;
  const match = normalized.match(FRONT_MATTER_CAPTURE_PATTERN);
  if (!match) {
    return false;
  }

  const lines = match[1].split(/\r?\n/);
  for (const line of lines) {
    const keyValueMatch = line.match(/^\s*([a-zA-Z0-9_-]+)\s*:\s*(.*)\s*$/);
    if (!keyValueMatch) {
      continue;
    }

    if (keyValueMatch[1] !== 'hidden') {
      continue;
    }

    const value = unquote(keyValueMatch[2]).toLowerCase();
    return value === 'true';
  }

  return false;
}

function parseInlineStringArray(value) {
  const trimmed = value.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
    return [];
  }

  const body = trimmed.slice(1, -1);
  const values = [];
  let current = '';
  let quote = '';

  for (const char of body) {
    if ((char === '"' || char === "'") && quote === '') {
      quote = char;
      continue;
    }
    if (char === quote) {
      quote = '';
      continue;
    }
    if (char === ',' && quote === '') {
      values.push(unquote(current));
      current = '';
      continue;
    }
    current += char;
  }

  values.push(unquote(current));
  return values;
}

function unquote(value) {
  const trimmed = String(value ?? '').trim();
  if (trimmed.length < 2) {
    return trimmed;
  }

  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
    return trimmed.slice(1, -1).trim();
  }

  return trimmed;
}

function normalizeList(values) {
  if (!Array.isArray(values)) {
    return [];
  }

  const normalized = values
    .filter((value) => typeof value === 'string')
    .map((value) => value.trim().toLowerCase())
    .map((value) => value.replace(/\\/g, '/'))
    .map((value) => value.replace(/\/+/g, '/'))
    .map((value) => value.replace(/^\/+|\/+$/g, ''))
    .filter(Boolean);

  return [...new Set(normalized)].sort((left, right) => left.localeCompare(right));
}

function averageEmbeddings(embeddings) {
  if (embeddings.length === 0) {
    return [];
  }

  if (embeddings.length === 1) {
    return embeddings[0];
  }

  const dimensions = embeddings[0].length;
  const merged = new Array(dimensions).fill(0);

  for (const embedding of embeddings) {
    for (let index = 0; index < dimensions; index++) {
      merged[index] += embedding[index];
    }
  }

  for (let index = 0; index < dimensions; index++) {
    merged[index] /= embeddings.length;
  }

  return l2Normalize(merged);
}

function l2Normalize(vector) {
  let squaredSum = 0;
  for (let index = 0; index < vector.length; index++) {
    squaredSum += vector[index] * vector[index];
  }

  const norm = Math.sqrt(squaredSum);
  if (norm === 0) {
    return vector;
  }

  return vector.map((value) => value / norm);
}
