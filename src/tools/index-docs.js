import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { runIndex } from '../core/indexer.js';
import { getCounts, openDb } from '../core/db.js';
import {
  createToolError,
  resolveDocsPaths,
} from './shared.js';

const isPidAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const acquireIndexLock = (lockPath) => {
  mkdirSync(dirname(lockPath), { recursive: true });

  if (existsSync(lockPath)) {
    const info = (() => {
      try {
        return JSON.parse(readFileSync(lockPath, 'utf8'));
      } catch {
        return null;
      }
    })();

    if (info?.pid && isPidAlive(info.pid)) {
      throw createToolError(
        'DOCS_INDEX_IN_PROGRESS',
        'A docs index operation is already in progress for this repo. Please wait a moment and try again.',
        {
          started_at: info.startedAt ?? null,
          pid: info.pid,
          lock_path: lockPath,
        }
      );
    }

    process.stderr.write(
      `fat-docs: removing stale index lock at ${lockPath} (pid ${info?.pid ?? 'unknown'} not alive)\n`
    );
    unlinkSync(lockPath);
  }

  writeFileSync(
    lockPath,
    JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
    })
  );

  return lockPath;
};

const releaseIndexLock = (lockPath) => {
  try {
    unlinkSync(lockPath);
  } catch {
    /* already gone */
  }
};

export const indexDocsTool = {
  name: 'index_docs',
  description: 'Build or rebuild the docs semantic search index for this project.',
  inputSchema: {
    type: 'object',
    properties: {
      force: {
        type: 'boolean',
        description: 'If true, clear the existing index and rebuild from scratch.',
      },
    },
    additionalProperties: false,
  },
  run: async (args, { onProgress } = {}) => {
    const force = Boolean(args?.force);
    const { docsDir, dbPath, lockPath, modelCacheDir, stateDir } = resolveDocsPaths();

    if (!existsSync(docsDir)) {
      throw createToolError(
        'DOCS_DIRECTORY_MISSING',
        `Docs directory not found at ${docsDir}.`,
        { docs_dir: docsDir }
      );
    }

    mkdirSync(stateDir, { recursive: true });

    acquireIndexLock(lockPath);
    const startedAt = Date.now();
    try {
      try {
        await runIndex(docsDir, dbPath, modelCacheDir, { force, onProgress });
      } catch (error) {
        if (error?.code === 'DOCS_DB_SCHEMA_MISMATCH') {
          throw createToolError(
            'DOCS_INDEX_SCHEMA_MISMATCH',
            'Docs index schema is outdated for this fat-docs version. Run `fat-docs index --force` to rebuild.',
            {
              action: 'index_docs',
              ...error?.details,
            }
          );
        }
        throw error;
      }

      const db = openDb(dbPath);
      const counts = getCounts(db);
      db.close();

      return {
        docs_count: counts.docs,
        nodes_count: counts.nodes,
        duration_ms: Date.now() - startedAt,
      };
    } finally {
      releaseIndexLock(lockPath);
    }
  },
};
