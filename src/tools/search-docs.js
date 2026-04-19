import { existsSync } from 'node:fs';
import {
  isMissingNodeIndexError,
  isSchemaMismatchError,
  searchDocs,
} from '../core/search.js';
import {
  createToolError,
  parsePositiveInteger,
  resolveDocsPaths,
} from './shared.js';

const normalizeStringList = (value) => {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return values
    .filter((item) => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
};

export const searchDocsTool = {
  name: 'search_docs',
  description: 'Search project docs using semantic retrieval.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        description: 'List of query strings to search for in project docs.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: 50,
        description: 'Maximum number of results to return (default: 5).',
      },
      path_filter: {
        type: 'string',
        description:
          'Optional relative docs subpath filter (e.g., "product/comparisons"). Includes all nested files under that path.',
      },
      tags: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        description:
          'Optional list of free-form tags (from doc front matter `tags:`) used to pre-filter candidates before semantic ranking. Matches are exact (case-insensitive).',
      },
      groups: {
        type: 'array',
        items: { type: 'string' },
        minItems: 1,
        description:
          'Optional list of group keys (from doc front matter `groups:`, defined in docs/groupings.md) used to pre-filter candidates before semantic ranking. Matches are exact (case-insensitive).',
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
  run: async (args) => {
    const queryTexts = normalizeStringList(args?.query);
    if (queryTexts.length === 0) {
      throw createToolError(
        'INVALID_ARGUMENT',
        'query is required and must be a non-empty list of strings.',
        { field: 'query' }
      );
    }

    const limit = parsePositiveInteger(args?.limit, 'limit', {
      defaultValue: 5,
      max: 50,
    });
    const pathFilter = typeof args?.path_filter === 'string' ? args.path_filter : '';
    const filters = pathFilter.trim() ? [pathFilter] : [];
    const tags = normalizeStringList(args?.tags);
    const groups = normalizeStringList(args?.groups);
    const { docsDir, dbPath, modelCacheDir } = resolveDocsPaths();

    if (!existsSync(dbPath)) {
      throw createToolError(
        'DOCS_INDEX_MISSING',
        'Docs index is missing. Run index_docs first.',
        { action: 'index_docs' }
      );
    }

    try {
      const results = await searchDocs(
        queryTexts,
        dbPath,
        modelCacheDir,
        limit,
        filters,
        tags,
        { docsDir, groups }
      );
      return { results };
    } catch (error) {
      if (isSchemaMismatchError(error)) {
        throw createToolError(
          'DOCS_INDEX_SCHEMA_MISMATCH',
          'Docs index schema is outdated for this fat-docs version. Run `fat-docs index --force` to rebuild.',
          {
            action: 'index_docs',
            ...error?.details,
          }
        );
      }
      if (isMissingNodeIndexError(error)) {
        throw createToolError(
          'DOCS_INDEX_MISSING',
          'Docs index exists but has no indexed documents. Run index_docs first.',
          { action: 'index_docs' }
        );
      }
      throw error;
    }
  },
};
