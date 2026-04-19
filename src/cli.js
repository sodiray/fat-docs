#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { platform } from 'node:os';
import { resolve } from 'node:path';
import { globalLogPaths } from './paths.js';
import {
  installService,
  uninstallService,
  restartService,
  startService,
  stopService,
  isInstalled,
} from './install/index.js';
import { runInit } from './commands/init.js';
import { callTool, healthCheck, resolveServerUrl } from './commands/client.js';
import { withProgress } from './commands/progress.js';
import { repoDocsDir } from './paths.js';

const args = process.argv.slice(2);

const consumeFlag = (arr, name, fallback = '') => {
  const idx = arr.indexOf(name);
  if (idx < 0) return fallback;
  const value = arr[idx + 1] ?? '';
  arr.splice(idx, 2);
  return value;
};

const hasFlag = (arr, name) => {
  const idx = arr.indexOf(name);
  if (idx < 0) return false;
  arr.splice(idx, 1);
  return true;
};

const printJson = (value) => {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
};

const printHelp = () => {
  process.stdout.write(`fat-docs — local semantic docs search MCP server

Usage:
  fat-docs init [--yes]                # interactive setup for this project (--yes: accept all defaults)
  fat-docs install                     # install + start the background service
  fat-docs uninstall                   # stop + remove the background service
  fat-docs start                       # start the background service
  fat-docs stop                        # stop the background service (without uninstalling)
  fat-docs restart                     # restart the background service
  fat-docs status                      # is the server running? on which port? uptime?
  fat-docs logs [--follow]             # tail the server logs
  fat-docs index [--force]             # build/rebuild the index for the current repo
  fat-docs search <query> [--limit N] [--path-filter PATH] [--tags a,b] [--groups a,b]
  fat-docs serve                       # run the server in the foreground (debugging)
  fat-docs help                        # show this help

Platform service backends:
  macOS   — launchd user agent
  Linux   — systemd --user unit
  Windows — Task Scheduler (logon trigger)

One background service serves every project on the machine. Each project's
.mcp.json points at the shared service with an X-Docs-Dir header.
`);
};

const run = async () => {
  const argv = [...args];
  const command = String(argv.shift() || '').trim();

  if (!command || command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return;
  }

  if (command === 'init') {
    const cwd = consumeFlag(argv, '--cwd', process.cwd());
    const yes = hasFlag(argv, '--yes') || hasFlag(argv, '-y');
    await runInit({ cwd, yes });
    return;
  }

  if (command === 'install') {
    const details = await installService();
    printJson({ status: 'ok', ...details });
    return;
  }

  if (command === 'uninstall') {
    const details = await uninstallService();
    printJson({ status: 'ok', ...details });
    return;
  }

  if (command === 'start') {
    await startService();
    printJson({ status: 'ok' });
    return;
  }

  if (command === 'stop') {
    await stopService();
    printJson({ status: 'ok' });
    return;
  }

  if (command === 'restart') {
    await restartService();
    printJson({ status: 'ok' });
    return;
  }

  if (command === 'status') {
    const installed = await isInstalled();
    const url = resolveServerUrl();
    const health = await healthCheck();
    printJson({
      service_installed: installed,
      server_url: url.base,
      ...health,
    });
    return;
  }

  if (command === 'logs') {
    const follow = hasFlag(argv, '--follow') || hasFlag(argv, '-f');
    const logs = globalLogPaths();

    const existing = [logs.out, logs.err].filter((p) => existsSync(p));
    if (existing.length === 0) {
      process.stderr.write(`No log files found at ${logs.logDir}.\n`);
      return;
    }

    if (platform() === 'win32') {
      for (const path of existing) {
        process.stdout.write(`=== ${path} ===\n`);
        process.stdout.write(readFileSync(path, 'utf8'));
        process.stdout.write('\n');
      }
      return;
    }

    const tailArgs = follow ? ['-F', ...existing] : ['-n', '200', ...existing];
    spawnSync('tail', tailArgs, { stdio: 'inherit' });
    return;
  }

  if (command === 'serve') {
    await import('./server.js');
    return;
  }

  if (command === 'index') {
    const force = hasFlag(argv, '--force');
    const cwd = resolve(consumeFlag(argv, '--cwd', process.cwd()));
    const docsDir = repoDocsDir(cwd);
    const result = await withProgress({
      label: `Indexing ${docsDir}`,
      hint:
        'first run downloads the ~275MB embedding model and can take 30s–2min; ' +
        'later runs are incremental and fast',
      fn: () =>
        callTool({
          tool: 'index_docs',
          args: force ? { force: true } : {},
          docsDir,
        }),
    });
    printJson(result);
    return;
  }

  if (command === 'search') {
    const cwd = resolve(consumeFlag(argv, '--cwd', process.cwd()));
    const limitArg = consumeFlag(argv, '--limit', '');
    const limit = Number.parseInt(limitArg, 10);
    const pathFilter = consumeFlag(argv, '--path-filter', '');
    const tagsArg = consumeFlag(argv, '--tags', '');
    const groupsArg = consumeFlag(argv, '--groups', '');
    const query = argv.join(' ').trim();
    if (!query) {
      throw new Error('Usage: fat-docs search <query> [--tags a,b] [--groups a,b]');
    }

    const splitList = (value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);

    const toolArgs = { query: [query] };
    if (Number.isInteger(limit) && limit > 0) toolArgs.limit = limit;
    if (pathFilter) toolArgs.path_filter = pathFilter;
    const tags = splitList(tagsArg);
    const groups = splitList(groupsArg);
    if (tags.length > 0) toolArgs.tags = tags;
    if (groups.length > 0) toolArgs.groups = groups;

    const result = await callTool({
      tool: 'search_docs',
      args: toolArgs,
      docsDir: repoDocsDir(cwd),
    });
    printJson(result);
    return;
  }

  throw new Error(`Unknown command: ${command}. Run \`fat-docs help\` for usage.`);
};

run().catch((err) => {
  process.stderr.write(`${String(err?.message ?? err)}\n`);
  process.exit(1);
});
