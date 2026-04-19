import { platform } from 'node:os';
import {
  currentPackageVersion,
  stagedPackageVersion,
  stagedVersionIsStale,
} from './stage.js';

const loadPlatformModule = async () => {
  const os = platform();
  if (os === 'darwin') return import('./darwin.js');
  if (os === 'linux') return import('./linux.js');
  if (os === 'win32') return import('./win32.js');
  throw new Error(
    `Unsupported platform: ${os}. fat-docs supports macOS, Linux, and Windows.`
  );
};

export const serviceVersionInfo = () => ({
  current: currentPackageVersion(),
  installed: stagedPackageVersion(),
  stale: stagedVersionIsStale(),
});

export const installService = async () => {
  const mod = await loadPlatformModule();
  return mod.installService();
};

export const uninstallService = async () => {
  const mod = await loadPlatformModule();
  return mod.uninstallService();
};

export const restartService = async () => {
  const mod = await loadPlatformModule();
  return mod.restartService();
};

export const startService = async () => {
  const mod = await loadPlatformModule();
  return mod.startService();
};

export const stopService = async () => {
  const mod = await loadPlatformModule();
  return mod.stopService();
};

export const isInstalled = async () => {
  const mod = await loadPlatformModule();
  return mod.isInstalled();
};
