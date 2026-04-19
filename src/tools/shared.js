import { AsyncLocalStorage } from 'node:async_hooks';
import {
  docsDbPath,
  docsLockPath,
  docsStateDir,
  globalModelCacheDir,
} from '../paths.js';

export const requestContext = new AsyncLocalStorage();

export const createToolError = (code, message, details = null) => {
  return Object.assign(new Error(message), { code, details });
};

export const formatToolError = (error) => {
  return {
    error: {
      code: error?.code ?? 'INTERNAL_ERROR',
      message: error?.message ?? 'Unexpected tool error',
      details: error?.details ?? null,
    },
  };
};

export const resolveDocsDir = () => {
  const ctx = requestContext.getStore();
  if (!ctx?.docsDir) {
    throw createToolError(
      'MISSING_DOCS_DIR',
      'No docs directory in request context. The X-Docs-Dir header is required for every request.'
    );
  }
  return ctx.docsDir;
};

export const resolveDocsPaths = () => {
  const docsDir = resolveDocsDir();
  return {
    docsDir,
    dbPath: docsDbPath(docsDir),
    stateDir: docsStateDir(docsDir),
    lockPath: docsLockPath(docsDir),
    modelCacheDir: globalModelCacheDir(),
  };
};

export const parsePositiveInteger = (value, fieldName, { defaultValue, max } = {}) => {
  if (value === undefined || value === null) return defaultValue;

  const parsed =
    typeof value === 'number' ? value : Number.parseInt(String(value), 10);

  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw createToolError(
      'INVALID_ARGUMENT',
      `${fieldName} must be a positive integer.`,
      { field: fieldName, received: value }
    );
  }

  if (max !== undefined && parsed > max) {
    throw createToolError(
      'INVALID_ARGUMENT',
      `${fieldName} must be <= ${max}.`,
      { field: fieldName, received: value, max }
    );
  }

  return parsed;
};
