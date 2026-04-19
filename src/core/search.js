import {
  getChunksForDocuments,
  getDocumentsForSearch,
  getMatchingDocumentPathsForGroups,
  getMatchingDocumentPathsForTags,
  hasNodeIndex,
  openDb,
} from './db.js';
import { SEARCH_PREFIX, embed, getEmbedder } from './embeddings.js';
import { createDocIgnoreMatcher } from './docignore.js';

const MISSING_NODE_INDEX_CODE = 'DOCS_INDEX_MISSING';
const SCHEMA_MISMATCH_CODE = 'DOCS_DB_SCHEMA_MISMATCH';
const DOC_PREFILTER_MIN = 20;
const DOC_PREFILTER_MAX = 100;
const DOC_PREFILTER_MULTIPLIER = 10;

export const isMissingNodeIndexError = (error) => {
  return error?.code === MISSING_NODE_INDEX_CODE;
};

export const isSchemaMismatchError = (error) => {
  return error?.code === SCHEMA_MISMATCH_CODE;
};

export async function searchDocs(
  query,
  dbPath,
  cacheDir,
  topK = 5,
  filters = [],
  tags = [],
  { docsDir, groups = [] } = {}
) {
  const db = openDb(dbPath);
  if (!hasNodeIndex(db)) {
    db.close();
    throw createMissingNodeIndexError();
  }

  const documents = getDocumentsForSearch(db, filters);
  if (documents.length === 0) {
    db.close();
    return [];
  }

  const tagFilteredDocuments = filterDocumentsByTags(db, documents, tags);
  if (tagFilteredDocuments.length === 0) {
    db.close();
    return [];
  }

  const groupFilteredDocuments = filterDocumentsByGroups(db, tagFilteredDocuments, groups);
  if (groupFilteredDocuments.length === 0) {
    db.close();
    return [];
  }

  const filteredDocuments = filterDocumentsByIgnore(groupFilteredDocuments, docsDir);
  if (filteredDocuments.length === 0) {
    db.close();
    return [];
  }

  const embedder = await getEmbedder(cacheDir, { log: false });
  const queryEmbedding = await buildQueryEmbedding(embedder, query);
  if (queryEmbedding.length === 0) {
    db.close();
    return [];
  }

  const docTopK = computeDocTopK(topK);
  const topDocumentPaths = filteredDocuments
    .map((document) => {
      return {
        path: document.path,
        score: dotProduct(queryEmbedding, document.doc_embedding),
      };
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, docTopK)
    .map((document) => document.path);

  const candidateChunks = getChunksForDocuments(db, topDocumentPaths);
  db.close();

  if (candidateChunks.length === 0) {
    return [];
  }

  const chunksByPath = buildChunkMap(candidateChunks);
  const scored = candidateChunks
    .map((chunk) => {
      return {
        ...chunk,
        score: dotProduct(queryEmbedding, chunk.embedding),
      };
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, topK);

  return scored.map((result) => {
    return {
      path: result.path,
      section: result.section,
      line_start: result.start_line,
      line_end: result.end_line,
      score: Number(result.score.toFixed(6)),
      excerpt: buildStitchedExcerpt(result, chunksByPath.get(result.path) ?? []),
    };
  });
}

function createMissingNodeIndexError() {
  return Object.assign(new Error(`No docs index found. Run 'docs index' first.`), {
    code: MISSING_NODE_INDEX_CODE,
  });
}

function computeDocTopK(topK) {
  return Math.max(
    DOC_PREFILTER_MIN,
    Math.min(DOC_PREFILTER_MAX, topK * DOC_PREFILTER_MULTIPLIER)
  );
}

function dotProduct(a, b) {
  const length = Math.min(a.length, b.length);
  let sum = 0;
  for (let index = 0; index < length; index++) {
    sum += a[index] * b[index];
  }
  return sum;
}

async function buildQueryEmbedding(embedder, queryInput) {
  const queryTexts = normalizeQueryTexts(queryInput);
  if (queryTexts.length === 0) {
    return [];
  }

  const embeddings = [];
  for (const queryText of queryTexts) {
    embeddings.push(await embed(embedder, queryText, { prefix: SEARCH_PREFIX }));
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

function normalizeQueryTexts(queryInput) {
  const values = Array.isArray(queryInput) ? queryInput : [queryInput];
  return values
    .filter((value) => typeof value === 'string')
    .map((value) => value.trim())
    .filter(Boolean);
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

function buildChunkMap(chunks) {
  const chunkMap = new Map();
  for (const chunk of chunks) {
    if (!chunkMap.has(chunk.path)) {
      chunkMap.set(chunk.path, []);
    }
    chunkMap.get(chunk.path).push(chunk);
  }

  for (const path of chunkMap.keys()) {
    chunkMap
      .get(path)
      .sort((left, right) => left.chunk_order - right.chunk_order);
  }

  return chunkMap;
}

function buildStitchedExcerpt(matchedChunk, pathChunks) {
  const chunkIndex = pathChunks.findIndex((chunk) => chunk.id === matchedChunk.id);
  if (chunkIndex === -1) {
    return buildSnippet(matchedChunk.content, 220);
  }

  const previousChunk = pathChunks[chunkIndex - 1] ?? null;
  const nextChunk = pathChunks[chunkIndex + 1] ?? null;

  const parts = [];
  if (previousChunk) {
    parts.push(`Prev: ${buildSnippetFromEnd(previousChunk.content, 120)}`);
  }
  parts.push(`Match: ${buildSnippet(matchedChunk.content, 220)}`);
  if (nextChunk) {
    parts.push(`Next: ${buildSnippet(nextChunk.content, 120)}`);
  }

  return parts.join('\n\n');
}

function buildSnippet(content, maxLength) {
  const singleLine = normalizeWhitespace(content);
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  return `${singleLine.slice(0, maxLength - 3)}...`;
}

function buildSnippetFromEnd(content, maxLength) {
  const singleLine = normalizeWhitespace(content);
  if (singleLine.length <= maxLength) {
    return singleLine;
  }
  return `...${singleLine.slice(singleLine.length - (maxLength - 3))}`;
}

function normalizeWhitespace(content) {
  return content.replace(/\s+/g, ' ').trim();
}

function filterDocumentsByTags(db, documents, tags) {
  const normalized = normalizeStringListInput(tags);
  if (normalized.length === 0) {
    return documents;
  }

  const matchedPaths = new Set(getMatchingDocumentPathsForTags(db, normalized));
  if (matchedPaths.size === 0) {
    return [];
  }

  return documents.filter((document) => matchedPaths.has(document.path));
}

function filterDocumentsByGroups(db, documents, groups) {
  const normalized = normalizeStringListInput(groups);
  if (normalized.length === 0) {
    return documents;
  }

  const matchedPaths = new Set(getMatchingDocumentPathsForGroups(db, normalized));
  if (matchedPaths.size === 0) {
    return [];
  }

  return documents.filter((document) => matchedPaths.has(document.path));
}

function normalizeStringListInput(values) {
  const arr = Array.isArray(values) ? values : [values];
  const normalized = arr
    .filter((value) => typeof value === 'string')
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean);

  return [...new Set(normalized)];
}

function filterDocumentsByIgnore(documents, docsDir) {
  if (!docsDir) {
    return documents;
  }

  const ignoreMatcher = createDocIgnoreMatcher(docsDir);
  if (ignoreMatcher.ruleCount === 0) {
    return documents;
  }

  return documents.filter((document) => !ignoreMatcher.isIgnored(document.path));
}
