import { existsSync, readFileSync } from 'node:fs';
import { DEFAULT_HOST, DEFAULT_PORT, globalServerPortFile } from '../paths.js';

const isProcessAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const readPortFile = () => {
  const portFile = globalServerPortFile();
  if (!existsSync(portFile)) return null;
  const raw = readFileSync(portFile, 'utf8').trim();
  if (!raw) return null;
  // Legacy format (port as a bare integer) — treat as port-only, no PID check.
  if (!raw.startsWith('{')) {
    const port = Number.parseInt(raw, 10);
    return Number.isInteger(port) && port > 0 ? { port } : null;
  }
  try {
    const parsed = JSON.parse(raw);
    const port = Number.parseInt(parsed.port, 10);
    if (!Number.isInteger(port) || port <= 0) return null;
    return { port, pid: parsed.pid, version: parsed.version };
  } catch {
    return null;
  }
};

export const resolveServerUrl = () => {
  const port = (() => {
    const envPort = Number.parseInt(process.env.FAT_DOCS_PORT ?? '', 10);
    if (Number.isInteger(envPort) && envPort > 0) return envPort;

    const entry = readPortFile();
    if (entry && (entry.pid === undefined || isProcessAlive(entry.pid))) {
      return entry.port;
    }
    return DEFAULT_PORT;
  })();

  const host = process.env.FAT_DOCS_HOST ?? DEFAULT_HOST;
  return { host, port, base: `http://${host}:${port}` };
};

export const healthCheck = async () => {
  const { base } = resolveServerUrl();
  try {
    const res = await fetch(`${base}/healthz`);
    if (!res.ok) return { reachable: false, status: res.status };
    const body = await res.json();
    return { reachable: true, ...body };
  } catch (err) {
    return { reachable: false, error: err?.message ?? String(err) };
  }
};

export const callTool = async ({ tool, args, docsDir }) => {
  const { base } = resolveServerUrl();
  const body = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: tool,
      arguments: args ?? {},
    },
  };

  const res = await fetch(`${base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'X-Docs-Dir': docsDir,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Server returned HTTP ${res.status}: ${text}`);
  }

  const text = await res.text();
  const payload = parseMcpResponse(text);
  if (payload.error) {
    throw new Error(
      `${payload.error.message ?? 'Tool call failed'}${
        payload.error.data?.code ? ` [${payload.error.data.code}]` : ''
      }`
    );
  }

  const result = payload.result;
  if (result?.isError) {
    const text = result.content?.[0]?.text ?? '{}';
    throw new Error(`Tool error: ${text}`);
  }
  const firstText = result?.content?.[0]?.text;
  if (!firstText) return result;
  try {
    return JSON.parse(firstText);
  } catch {
    return firstText;
  }
};

const parseMcpResponse = (text) => {
  const trimmed = text.trim();
  if (!trimmed) return {};
  if (trimmed.startsWith('{')) {
    return JSON.parse(trimmed);
  }
  const dataLines = trimmed
    .split(/\r?\n/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
    .filter(Boolean);
  if (dataLines.length === 0) return {};
  return JSON.parse(dataLines[dataLines.length - 1]);
};
