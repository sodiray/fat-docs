import Database from 'better-sqlite3';
import { dirname } from 'path';
import { mkdirSync } from 'fs';
import { normalizeFilterPaths } from './filters.js';

const SCHEMA_VERSION_KEY = 'schema_version';
// Independent of the package version. Only bump when tables, columns, or
// indexes actually change — never for package releases without schema changes.
const DOCS_DB_SCHEMA_VERSION = 'v2';
const SCHEMA_MISMATCH_CODE = 'DOCS_DB_SCHEMA_MISMATCH';

export function openDb(dbPath, { skipSchemaCheck = false } = {}) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS documents (
      path TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      chunk_count INTEGER NOT NULL,
      doc_embedding BLOB NOT NULL
    );

    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      path TEXT NOT NULL,
      section TEXT NOT NULL,
      start_line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      chunk_order INTEGER NOT NULL,
      content TEXT NOT NULL,
      embedding BLOB NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_documents_path ON documents(path);
    CREATE INDEX IF NOT EXISTS idx_chunks_path ON chunks(path);
    CREATE INDEX IF NOT EXISTS idx_chunks_path_order ON chunks(path, chunk_order);

    CREATE TABLE IF NOT EXISTS index_metadata (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS indexed_files (
      path TEXT PRIMARY KEY,
      content_hash TEXT NOT NULL,
      tag_hash TEXT,
      group_hash TEXT,
      indexed_at INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_indexed_files_path ON indexed_files(path);

    CREATE TABLE IF NOT EXISTS document_tags (
      path TEXT NOT NULL,
      tag TEXT NOT NULL,
      PRIMARY KEY (path, tag)
    );

    CREATE INDEX IF NOT EXISTS idx_document_tags_path ON document_tags(path);
    CREATE INDEX IF NOT EXISTS idx_document_tags_tag ON document_tags(tag);

    CREATE TABLE IF NOT EXISTS tag_registry (
      tag TEXT PRIMARY KEY,
      doc_count INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS document_groups (
      path TEXT NOT NULL,
      group_key TEXT NOT NULL,
      PRIMARY KEY (path, group_key)
    );

    CREATE INDEX IF NOT EXISTS idx_document_groups_path ON document_groups(path);
    CREATE INDEX IF NOT EXISTS idx_document_groups_key ON document_groups(group_key);

    CREATE TABLE IF NOT EXISTS group_registry (
      group_key TEXT PRIMARY KEY,
      doc_count INTEGER NOT NULL
    );
  `);

  dropLegacyTables(db);
  ensureIndexedFilesColumns(db);
  if (!skipSchemaCheck) {
    ensureSchemaVersion(db);
  }

  return db;
}

export function writeSchemaVersion(db) {
  db.prepare(
    `INSERT INTO index_metadata (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(SCHEMA_VERSION_KEY, DOCS_DB_SCHEMA_VERSION);
}

export function clearAll(db) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('DELETE FROM group_registry');
  db.exec('DELETE FROM document_groups');
  db.exec('DELETE FROM tag_registry');
  db.exec('DELETE FROM document_tags');
  db.exec('DELETE FROM indexed_files');
  db.exec('DELETE FROM chunks');
  db.exec('DELETE FROM documents');
  db.exec('PRAGMA foreign_keys = ON');
}

export function hasNodeIndex(db) {
  const row = db.prepare('SELECT COUNT(*) AS count FROM documents').get();
  return row.count > 0;
}

export function upsertDocument(
  db,
  { path, title, chunkCount, docEmbedding }
) {
  db.prepare(
    `INSERT INTO documents (path, title, chunk_count, doc_embedding)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET
       title = excluded.title,
       chunk_count = excluded.chunk_count,
       doc_embedding = excluded.doc_embedding`
  ).run(path, title, chunkCount, float32ToBlob(docEmbedding));
}

export function insertChunk(
  db,
  { path, section, startLine, endLine, chunkOrder, content, embedding }
) {
  const result = db
    .prepare(
      `INSERT INTO chunks (
        path,
        section,
        start_line,
        end_line,
        chunk_order,
        content,
        embedding
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      path,
      section,
      startLine,
      endLine,
      chunkOrder,
      content,
      float32ToBlob(embedding)
    );

  return Number(result.lastInsertRowid);
}

export function getDocumentsForSearch(db, filters = []) {
  const normalizedFilters = normalizeFilterPaths(filters);
  const where =
    normalizedFilters.length === 0
      ? ''
      : `WHERE ${normalizedFilters
          .map(() => '(path = ? OR path LIKE ?)')
          .join(' OR ')}`;
  const params = normalizedFilters.flatMap((prefix) => [prefix, `${prefix}/%`]);

  const rows = db
    .prepare(
      `SELECT
        path,
        title,
        chunk_count,
        doc_embedding
      FROM documents
      ${where}`
    )
    .all(...params);

  return rows.map((row) => {
    return {
      ...row,
      doc_embedding: blobToFloat32(row.doc_embedding),
    };
  });
}

export function getChunksForDocuments(db, paths) {
  if (!Array.isArray(paths) || paths.length === 0) {
    return [];
  }

  const placeholders = paths.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT
        id,
        path,
        section,
        start_line,
        end_line,
        chunk_order,
        content,
        embedding
      FROM chunks
      WHERE path IN (${placeholders})
      ORDER BY path ASC, chunk_order ASC`
    )
    .all(...paths);

  return rows.map((row) => {
    return {
      ...row,
      embedding: blobToFloat32(row.embedding),
    };
  });
}

export function getCounts(db) {
  const docs = db.prepare('SELECT COUNT(*) AS count FROM documents').get().count;
  const nodes = db.prepare('SELECT COUNT(*) AS count FROM chunks').get().count;
  return { docs, nodes };
}

export function getIndexedFileHashes(db) {
  const rows = db
    .prepare(
      `SELECT
        path,
        content_hash,
        tag_hash,
        group_hash
      FROM indexed_files`
    )
    .all();

  return new Map(
    rows.map((row) => [
      row.path,
      {
        content_hash: row.content_hash,
        tag_hash: row.tag_hash,
        group_hash: row.group_hash,
      },
    ])
  );
}

export function getIndexedDocumentPaths(db) {
  const rows = db
    .prepare(
      `SELECT
        path
      FROM documents`
    )
    .all();

  return rows.map((row) => row.path);
}

export function upsertIndexedFile(db, { path, contentHash, tagHash, groupHash, indexedAt }) {
  db.prepare(
    `INSERT INTO indexed_files (
      path,
      content_hash,
      tag_hash,
      group_hash,
      indexed_at
    ) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET
      content_hash = excluded.content_hash,
      tag_hash = excluded.tag_hash,
      group_hash = excluded.group_hash,
      indexed_at = excluded.indexed_at`
  ).run(path, contentHash, tagHash, groupHash, indexedAt);
}

export function replaceDocumentTags(db, { path, tags }) {
  db.prepare(`DELETE FROM document_tags WHERE path = ?`).run(path);
  if (!Array.isArray(tags) || tags.length === 0) {
    return;
  }

  const insert = db.prepare(
    `INSERT INTO document_tags (path, tag) VALUES (?, ?)
     ON CONFLICT(path, tag) DO NOTHING`
  );

  const transaction = db.transaction((items) => {
    for (const tag of items) {
      insert.run(path, tag);
    }
  });

  transaction(tags);
}

export function rebuildTagRegistry(db) {
  db.exec('DELETE FROM tag_registry');
  db.exec(`
    INSERT INTO tag_registry (tag, doc_count)
    SELECT tag, COUNT(*) AS doc_count
    FROM document_tags
    GROUP BY tag
  `);
}

export function getMatchingDocumentPathsForTags(db, tags) {
  if (!Array.isArray(tags) || tags.length === 0) {
    return [];
  }

  const placeholders = tags.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT DISTINCT path
       FROM document_tags
       WHERE tag IN (${placeholders})`
    )
    .all(...tags);

  return rows.map((row) => row.path);
}

export function replaceDocumentGroups(db, { path, groups }) {
  db.prepare(`DELETE FROM document_groups WHERE path = ?`).run(path);
  if (!Array.isArray(groups) || groups.length === 0) {
    return;
  }

  const insert = db.prepare(
    `INSERT INTO document_groups (path, group_key) VALUES (?, ?)
     ON CONFLICT(path, group_key) DO NOTHING`
  );

  const transaction = db.transaction((items) => {
    for (const key of items) {
      insert.run(path, key);
    }
  });

  transaction(groups);
}

export function rebuildGroupRegistry(db) {
  db.exec('DELETE FROM group_registry');
  db.exec(`
    INSERT INTO group_registry (group_key, doc_count)
    SELECT group_key, COUNT(*) AS doc_count
    FROM document_groups
    GROUP BY group_key
  `);
}

export function getMatchingDocumentPathsForGroups(db, groups) {
  if (!Array.isArray(groups) || groups.length === 0) {
    return [];
  }

  const placeholders = groups.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `SELECT DISTINCT path
       FROM document_groups
       WHERE group_key IN (${placeholders})`
    )
    .all(...groups);

  return rows.map((row) => row.path);
}

export function deleteDocumentAndChunksByPath(db, path) {
  db.prepare(`DELETE FROM document_groups WHERE path = ?`).run(path);
  db.prepare(`DELETE FROM document_tags WHERE path = ?`).run(path);
  db.prepare(`DELETE FROM chunks WHERE path = ?`).run(path);
  db.prepare(`DELETE FROM documents WHERE path = ?`).run(path);
  db.prepare(`DELETE FROM indexed_files WHERE path = ?`).run(path);
}

function float32ToBlob(values) {
  return Buffer.from(new Float32Array(values).buffer);
}

function blobToFloat32(blob) {
  const view = new Float32Array(
    blob.buffer,
    blob.byteOffset,
    blob.byteLength / Float32Array.BYTES_PER_ELEMENT
  );
  return Array.from(view);
}

function dropLegacyTables(db) {
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec(`
    DROP TABLE IF EXISTS nodes;
    DROP TABLE IF EXISTS vec_nodes;
    DROP TABLE IF EXISTS nodes_fts;
    DROP TABLE IF EXISTS vec_chunks;
  `);
  db.exec('PRAGMA foreign_keys = ON');
}

function ensureIndexedFilesColumns(db) {
  const columns = db.prepare(`PRAGMA table_info(indexed_files)`).all();
  const hasTagHash = columns.some((column) => column.name === 'tag_hash');
  if (!hasTagHash) {
    db.exec(`ALTER TABLE indexed_files ADD COLUMN tag_hash TEXT`);
  }
  const hasGroupHash = columns.some((column) => column.name === 'group_hash');
  if (!hasGroupHash) {
    db.exec(`ALTER TABLE indexed_files ADD COLUMN group_hash TEXT`);
  }
}

function ensureSchemaVersion(db) {
  const row = db
    .prepare(`SELECT value FROM index_metadata WHERE key = ?`)
    .get(SCHEMA_VERSION_KEY);

  if (!row) {
    db.prepare(
      `INSERT INTO index_metadata (key, value) VALUES (?, ?)`
    ).run(SCHEMA_VERSION_KEY, DOCS_DB_SCHEMA_VERSION);
    return;
  }

  if (row.value === DOCS_DB_SCHEMA_VERSION) {
    return;
  }

  throw Object.assign(
    new Error(
      `Docs DB schema mismatch. Expected ${DOCS_DB_SCHEMA_VERSION}, got ${row.value}. Rebuild with --force.`
    ),
    {
      code: SCHEMA_MISMATCH_CODE,
      details: {
        expected_schema_version: DOCS_DB_SCHEMA_VERSION,
        actual_schema_version: row.value,
      },
    }
  );
}
