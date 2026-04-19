import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WINDOWS_TASK_NAME, globalLogPaths } from '../paths.js';
import {
  removeStagedPackage,
  resolveServerScriptForService,
  warnOnInstallIfVolatileNode,
} from './stage.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_PATH = resolve(__dirname, '..', 'templates', 'schtasks.xml.template');

const resolveNodePath = () => {
  if (process.env.FAT_DOCS_NODE) return process.env.FAT_DOCS_NODE;
  return process.execPath;
};

const currentUser = () => {
  const info = userInfo();
  const domain = process.env.USERDOMAIN || '';
  return domain ? `${domain}\\${info.username}` : info.username;
};

const renderTaskXml = (serverScript) => {
  const logs = globalLogPaths();
  mkdirSync(logs.logDir, { recursive: true });

  const template = readFileSync(TEMPLATE_PATH, 'utf8');
  return template
    .replaceAll('{{USER}}', currentUser())
    .replaceAll('{{NODE_PATH}}', resolveNodePath())
    .replaceAll('{{SERVER_SCRIPT}}', serverScript)
    .replaceAll('{{HOME}}', homedir());
};

const schtasks = (...args) =>
  execFileSync('schtasks.exe', args, { stdio: 'inherit' });

const schtasksSilent = (...args) =>
  spawnSync('schtasks.exe', args, { stdio: 'ignore' });

export const installService = async () => {
  warnOnInstallIfVolatileNode();
  const serverScript = await resolveServerScriptForService();
  const xml = renderTaskXml(serverScript);
  const xmlPath = join(tmpdir(), `fat-docs-task-${process.pid}.xml`);
  writeFileSync(xmlPath, '\uFEFF' + xml, 'utf16le');

  schtasksSilent('/Delete', '/TN', WINDOWS_TASK_NAME, '/F');
  schtasks('/Create', '/TN', WINDOWS_TASK_NAME, '/XML', xmlPath, '/F');
  schtasks('/Run', '/TN', WINDOWS_TASK_NAME);

  return {
    task: WINDOWS_TASK_NAME,
    xml: xmlPath,
    server_script: serverScript,
    logs: globalLogPaths(),
  };
};

export const uninstallService = () => {
  schtasksSilent('/End', '/TN', WINDOWS_TASK_NAME);
  schtasksSilent('/Delete', '/TN', WINDOWS_TASK_NAME, '/F');
  removeStagedPackage();
  return { task: WINDOWS_TASK_NAME };
};

export const restartService = () => {
  schtasksSilent('/End', '/TN', WINDOWS_TASK_NAME);
  schtasks('/Run', '/TN', WINDOWS_TASK_NAME);
};

export const startService = () => {
  schtasks('/Run', '/TN', WINDOWS_TASK_NAME);
};

export const stopService = () => {
  schtasks('/End', '/TN', WINDOWS_TASK_NAME);
};

export const isInstalled = () => {
  const result = spawnSync('schtasks.exe', ['/Query', '/TN', WINDOWS_TASK_NAME], {
    stdio: 'ignore',
  });
  return result.status === 0;
};
