import { homedir, platform } from 'node:os';
import { join } from 'node:path';

export const DEFAULT_PORT = 18800;
export const DEFAULT_HOST = '127.0.0.1';
export const SERVICE_LABEL = 'com.fat-docs.server';
export const SYSTEMD_UNIT = 'fat-docs.service';
export const WINDOWS_TASK_NAME = 'fat-docs';

export const globalStateDir = () => join(homedir(), '.fat-docs');
export const globalModelCacheDir = () => join(globalStateDir(), 'model-cache');
export const globalServerPortFile = () => join(globalStateDir(), 'server.port');

export const globalLogPaths = () => {
  const os = platform();
  if (os === 'darwin') {
    const logDir = join(homedir(), 'Library', 'Logs');
    return {
      logDir,
      out: join(logDir, 'fat-docs.log'),
      err: join(logDir, 'fat-docs.err'),
    };
  }
  if (os === 'win32') {
    const base = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const logDir = join(base, 'fat-docs', 'logs');
    return {
      logDir,
      out: join(logDir, 'fat-docs.log'),
      err: join(logDir, 'fat-docs.err'),
    };
  }
  const logDir = join(homedir(), '.local', 'state', 'fat-docs');
  return {
    logDir,
    out: join(logDir, 'fat-docs.log'),
    err: join(logDir, 'fat-docs.err'),
  };
};

// Per-docs-folder state (lives inside the docs folder itself for clean multi-tenancy).
export const docsStateDir = (docsDir) => join(docsDir, '.fat-docs');
export const docsDbPath = (docsDir) => join(docsStateDir(docsDir), 'docs.db');
export const docsLockPath = (docsDir) => join(docsStateDir(docsDir), 'indexing.lock');

// By product convention, the docs folder is always `<repoRoot>/docs`.
export const repoDocsDir = (repoRoot) => join(repoRoot, 'docs');
