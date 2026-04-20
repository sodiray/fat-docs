#!/usr/bin/env node
import { createServer as createHttpServer } from 'node:http';
import { existsSync, readFileSync, statSync, writeFileSync, unlinkSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { indexDocsTool } from './tools/index-docs.js';
import { searchDocsTool } from './tools/search-docs.js';
import {
  createToolError,
  formatToolError,
  requestContext,
} from './tools/shared.js';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  globalStateDir,
  globalServerPortFile,
} from './paths.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const VERSION = (() => {
  try {
    const pkg = JSON.parse(
      readFileSync(resolvePath(__dirname, '..', 'package.json'), 'utf8')
    );
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
})();

const PORT = Number.parseInt(process.env.FAT_DOCS_PORT ?? String(DEFAULT_PORT), 10);
const HOST = process.env.FAT_DOCS_HOST ?? DEFAULT_HOST;
const STARTED_AT = Date.now();

const tools = new Map(
  [searchDocsTool, indexDocsTool].map((tool) => [tool.name, tool])
);

const jsonTextResponse = (payload, isError = false) => ({
  isError,
  content: [{ type: 'text', text: JSON.stringify(payload) }],
});

const buildMcpServer = () => {
  const server = new Server(
    { name: 'docs', version: VERSION },
    { capabilities: { tools: {} } }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...tools.values()].map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const tool = tools.get(request.params.name);
    if (!tool) {
      return jsonTextResponse(
        formatToolError(
          createToolError('UNKNOWN_TOOL', `Unknown tool: ${request.params.name}`, {
            available_tools: [...tools.keys()],
          })
        ),
        true
      );
    }

    const progressToken = extra?._meta?.progressToken;
    const onProgress = progressToken !== undefined && extra?.sendNotification
      ? (payload) => extra.sendNotification({
          method: 'notifications/progress',
          params: {
            progressToken,
            progress: payload.index ?? 0,
            total: payload.total ?? 0,
            message: payload.message,
          },
        })
      : undefined;

    try {
      const result = await tool.run(request.params.arguments ?? {}, { onProgress });
      return jsonTextResponse(result);
    } catch (error) {
      return jsonTextResponse(formatToolError(error), true);
    }
  });

  return server;
};

const validateDocsDir = (raw) => {
  if (!raw || typeof raw !== 'string') {
    throw createToolError(
      'MISSING_DOCS_DIR',
      'X-Docs-Dir header is required.'
    );
  }
  if (!isAbsolute(raw)) {
    throw createToolError(
      'INVALID_DOCS_DIR',
      `X-Docs-Dir must be an absolute path (received: ${raw}).`
    );
  }

  const normalized = resolvePath(raw);
  if (!existsSync(normalized)) {
    throw createToolError(
      'INVALID_DOCS_DIR',
      `X-Docs-Dir does not exist: ${normalized}`
    );
  }
  if (!statSync(normalized).isDirectory()) {
    throw createToolError(
      'INVALID_DOCS_DIR',
      `X-Docs-Dir is not a directory: ${normalized}`
    );
  }
  if (basename(normalized) !== 'docs') {
    throw createToolError(
      'INVALID_DOCS_DIR',
      `X-Docs-Dir must point at a folder named "docs" (received: ${normalized}).`
    );
  }

  return normalized;
};

const readJsonBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        reject(err);
      }
    });
    req.on('error', reject);
  });

const sendJson = (res, status, body) => {
  if (res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

const headerString = (value) => (Array.isArray(value) ? value[0] : value);

const handleMcpRequest = async (req, res) => {
  let docsDir;
  try {
    docsDir = validateDocsDir(headerString(req.headers['x-docs-dir']));
  } catch (err) {
    sendJson(res, 400, {
      jsonrpc: '2.0',
      error: {
        code: -32000,
        message: err.message,
        data: { code: err.code, details: err.details ?? null },
      },
      id: null,
    });
    return;
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    sendJson(res, 400, {
      jsonrpc: '2.0',
      error: { code: -32700, message: `Invalid JSON body: ${err.message}` },
      id: null,
    });
    return;
  }

  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  const server = buildMcpServer();

  res.on('close', () => {
    transport.close();
    server.close();
  });

  try {
    await server.connect(transport);
    await requestContext.run({ docsDir }, async () => {
      await transport.handleRequest(req, res, body);
    });
  } catch (err) {
    process.stderr.write(`fat-docs: request error: ${err?.stack ?? err}\n`);
    if (!res.headersSent) {
      sendJson(res, 500, {
        jsonrpc: '2.0',
        error: { code: -32603, message: 'Internal server error' },
        id: null,
      });
    }
  }
};

const handleHealth = (_req, res) => {
  sendJson(res, 200, {
    status: 'ok',
    pid: process.pid,
    uptime_s: Math.round((Date.now() - STARTED_AT) / 1000),
    listening: `${HOST}:${PORT}`,
    version: VERSION,
  });
};

const httpServer = createHttpServer((req, res) => {
  if (req.method === 'POST' && req.url === '/mcp') {
    handleMcpRequest(req, res).catch((err) => {
      process.stderr.write(`fat-docs: unhandled: ${err?.stack ?? err}\n`);
    });
    return;
  }
  if (req.method === 'GET' && (req.url === '/healthz' || req.url === '/health')) {
    handleHealth(req, res);
    return;
  }
  sendJson(res, 404, {
    error: { code: 'NOT_FOUND', message: `Unknown route: ${req.method} ${req.url}` },
  });
});

const writePortFile = () => {
  try {
    mkdirSync(globalStateDir(), { recursive: true });
    writeFileSync(
      globalServerPortFile(),
      JSON.stringify({ pid: process.pid, port: PORT, version: VERSION })
    );
  } catch (err) {
    process.stderr.write(`fat-docs: failed to write port file: ${err?.message ?? err}\n`);
  }
};

const clearPortFile = () => {
  try {
    unlinkSync(globalServerPortFile());
  } catch {
    /* ignore */
  }
};

const shutdown = (signal) => {
  process.stderr.write(`fat-docs: received ${signal}, shutting down\n`);
  clearPortFile();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5000).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

httpServer.on('error', (err) => {
  process.stderr.write(`fat-docs: http error: ${err?.stack ?? err}\n`);
  clearPortFile();
  process.exit(1);
});

httpServer.listen(PORT, HOST, () => {
  writePortFile();
  process.stderr.write(
    `fat-docs listening on http://${HOST}:${PORT} (POST /mcp, GET /healthz)\n`
  );
});
