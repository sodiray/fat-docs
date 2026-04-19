import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  SYSTEMD_UNIT,
  globalLogPaths,
} from '../paths.js';
import {
  removeStagedPackage,
  resolveServerScriptForService,
  warnOnInstallIfVolatileNode,
} from './stage.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = resolve(__dirname, '..', 'templates', 'systemd.service.template');
const UNIT_DIR = () => join(homedir(), '.config', 'systemd', 'user');
const UNIT_PATH = () => join(UNIT_DIR(), SYSTEMD_UNIT);

const resolveNodePath = () => {
  if (process.env.FAT_DOCS_NODE) return process.env.FAT_DOCS_NODE;
  return process.execPath;
};

const renderUnit = (serverScript) => {
  const logs = globalLogPaths();
  mkdirSync(logs.logDir, { recursive: true });

  const template = readFileSync(TEMPLATE_PATH, 'utf8');
  return template
    .replaceAll('{{NODE_PATH}}', resolveNodePath())
    .replaceAll('{{SERVER_SCRIPT}}', serverScript)
    .replaceAll('{{PORT}}', String(DEFAULT_PORT))
    .replaceAll('{{HOST}}', DEFAULT_HOST)
    .replaceAll('{{LOG_OUT}}', logs.out)
    .replaceAll('{{LOG_ERR}}', logs.err);
};

const systemctl = (...args) =>
  execFileSync('systemctl', ['--user', ...args], { stdio: 'inherit' });

const systemctlSilent = (...args) =>
  spawnSync('systemctl', ['--user', ...args], { stdio: 'ignore' });

export const installService = async () => {
  warnOnInstallIfVolatileNode();
  const unitPath = UNIT_PATH();
  const serverScript = await resolveServerScriptForService();
  mkdirSync(dirname(unitPath), { recursive: true });
  writeFileSync(unitPath, renderUnit(serverScript));

  systemctl('daemon-reload');
  systemctl('enable', '--now', SYSTEMD_UNIT);

  return {
    unit: unitPath,
    server_script: serverScript,
    logs: globalLogPaths(),
  };
};

export const uninstallService = () => {
  const unitPath = UNIT_PATH();
  systemctlSilent('disable', '--now', SYSTEMD_UNIT);
  if (existsSync(unitPath)) unlinkSync(unitPath);
  systemctlSilent('daemon-reload');
  removeStagedPackage();
  return { unit: unitPath };
};

export const restartService = () => {
  systemctl('restart', SYSTEMD_UNIT);
};

export const startService = () => {
  systemctl('start', SYSTEMD_UNIT);
};

export const stopService = () => {
  systemctl('stop', SYSTEMD_UNIT);
};

export const isInstalled = () => existsSync(UNIT_PATH());
