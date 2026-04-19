import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_HOST,
  DEFAULT_PORT,
  SERVICE_LABEL,
  globalLogPaths,
} from '../paths.js';
import {
  removeStagedPackage,
  resolveServerScriptForService,
  warnOnInstallIfVolatileNode,
} from './stage.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = resolve(__dirname, '..', 'templates', 'launchd.plist.template');
const PLIST_PATH = () => join(homedir(), 'Library', 'LaunchAgents', `${SERVICE_LABEL}.plist`);
const GUI_TARGET = () => `gui/${process.getuid()}/${SERVICE_LABEL}`;

const resolveNodePath = () => {
  if (process.env.FAT_DOCS_NODE) return process.env.FAT_DOCS_NODE;
  return process.execPath;
};

const renderPlist = (serverScript) => {
  const logs = globalLogPaths();
  mkdirSync(logs.logDir, { recursive: true });

  const template = readFileSync(TEMPLATE_PATH, 'utf8');
  return template
    .replaceAll('{{LABEL}}', SERVICE_LABEL)
    .replaceAll('{{NODE_PATH}}', resolveNodePath())
    .replaceAll('{{SERVER_SCRIPT}}', serverScript)
    .replaceAll('{{HOME}}', homedir())
    .replaceAll('{{PORT}}', String(DEFAULT_PORT))
    .replaceAll('{{HOST}}', DEFAULT_HOST)
    .replaceAll('{{LOG_OUT}}', logs.out)
    .replaceAll('{{LOG_ERR}}', logs.err);
};

const bootoutSilent = () => {
  spawnSync('launchctl', ['bootout', GUI_TARGET()], { stdio: 'ignore' });
};

export const installService = async () => {
  warnOnInstallIfVolatileNode();
  const plistPath = PLIST_PATH();
  const serverScript = await resolveServerScriptForService();
  mkdirSync(dirname(plistPath), { recursive: true });

  writeFileSync(plistPath, renderPlist(serverScript));

  bootoutSilent();
  execFileSync('launchctl', ['bootstrap', `gui/${process.getuid()}`, plistPath], {
    stdio: 'inherit',
  });
  execFileSync('launchctl', ['enable', GUI_TARGET()], { stdio: 'inherit' });

  return {
    plist: plistPath,
    server_script: serverScript,
    logs: globalLogPaths(),
  };
};

export const uninstallService = () => {
  const plistPath = PLIST_PATH();
  bootoutSilent();
  if (existsSync(plistPath)) unlinkSync(plistPath);
  removeStagedPackage();
  return { plist: plistPath };
};

export const restartService = () => {
  execFileSync('launchctl', ['kickstart', '-k', GUI_TARGET()], { stdio: 'inherit' });
};

export const startService = () => {
  execFileSync('launchctl', ['kickstart', GUI_TARGET()], { stdio: 'inherit' });
};

export const stopService = () => {
  execFileSync('launchctl', ['stop', SERVICE_LABEL], { stdio: 'inherit' });
};

export const isInstalled = () => existsSync(PLIST_PATH());
