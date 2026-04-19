import { pipeline, env } from '@huggingface/transformers';

const MODEL_NAME = 'nomic-ai/nomic-embed-text-v1.5';

export const SEARCH_PREFIX = 'search_query: ';
export const DOCUMENT_PREFIX = 'search_document: ';

let _pipeline = null;

// Build a progress callback the HF library invokes during model download.
// Emits human-readable progress lines to stderr. On the server, stderr lands
// in ~/Library/Logs/fat-docs.err (or the equivalent) so `fat-docs logs` shows
// the download progress. When running `fat-docs serve` in the foreground, it
// shows directly in the terminal.
const createHfProgressCallback = () => {
  let lastPrint = 0;
  return (info) => {
    if (!info || typeof info !== 'object') return;
    const file = info.file ?? info.name ?? '';

    if (info.status === 'initiate') {
      const mb = info.total ? ` (~${(info.total / 1024 / 1024).toFixed(0)}MB)` : '';
      process.stderr.write(`Downloading ${file}${mb}...\n`);
      return;
    }
    if (info.status === 'progress') {
      const now = Date.now();
      if (now - lastPrint < 500) return; // throttle to every 500ms
      lastPrint = now;
      const pct = Math.floor(info.progress ?? 0);
      const loaded = ((info.loaded ?? 0) / 1024 / 1024).toFixed(1);
      const total = ((info.total ?? 0) / 1024 / 1024).toFixed(1);
      process.stderr.write(`  ${file}: ${pct}% (${loaded}/${total} MB)\n`);
      return;
    }
    if (info.status === 'done') {
      process.stderr.write(`Downloaded ${file}.\n`);
    }
  };
};

export async function getEmbedder(cacheDir, { log = true } = {}) {
  if (_pipeline) return _pipeline;

  env.cacheDir = cacheDir;
  env.allowRemoteModels = true;

  if (log) {
    process.stderr.write(
      `Loading embedding model ${MODEL_NAME} (first run downloads ~275MB)...\n`
    );
  }

  _pipeline = await pipeline('feature-extraction', MODEL_NAME, {
    dtype: 'fp16',
    progress_callback: log ? createHfProgressCallback() : undefined,
  });
  _pipeline.tokenizer.model_max_length = 2048;

  if (log) {
    process.stderr.write(`Embedding model ready.\n`);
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
