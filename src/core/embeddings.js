import { pipeline, env } from '@huggingface/transformers';

const MODEL_NAME = 'nomic-ai/nomic-embed-text-v1.5';

export const SEARCH_PREFIX = 'search_query: ';
export const DOCUMENT_PREFIX = 'search_document: ';

let _pipeline = null;

/**
 * Get or initialize the embedding pipeline.
 */
export async function getEmbedder(cacheDir, { log = true } = {}) {
  if (_pipeline) return _pipeline;

  env.cacheDir = cacheDir;
  env.allowRemoteModels = true;

  if (log) {
    process.stderr.write(`Loading embedding model (first run downloads ~275MB fp16 variant)...\n`);
  }
  _pipeline = await pipeline('feature-extraction', MODEL_NAME, {
    dtype: 'fp16',
  });
  _pipeline.tokenizer.model_max_length = 2048;
  if (log) {
    process.stderr.write(`Model loaded.\n`);
  }
  return _pipeline;
}

/**
 * Embed a single text string and return normalized vector values.
 */
export async function embed(embedder, text, { prefix = '' } = {}) {
  const output = await embedder(prefix + text, { pooling: 'mean', normalize: true });
  return Array.from(output.data);
}
