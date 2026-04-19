import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { globalStateDir } from '../paths.js';
import { withProgress } from '../commands/progress.js';

// Warn if the running node binary lives in a version-manager path that can
// disappear out from under the service (nvm, fnm, volta). The plist/unit
// bakes in an absolute path; if the version is later uninstalled, the
// service will silently fail at next start.
const warnIfVolatileNodePath = () => {
  const execPath = process.execPath;
  const volatile = ['/.nvm/versions/', '/.fnm/', '/.volta/', '/asdf/installs/nodejs/'];
  const hit = volatile.find((marker) => execPath.includes(marker));
  if (!hit) return;
  process.stderr.write(
    `fat-docs: note — installing service with a version-manager node path (${execPath}).\n` +
    `       If you remove this node version later, the service will fail.\n` +
    `       To pin a stable node, set FAT_DOCS_NODE=/path/to/node before running install.\n`
  );
};

export const warnOnInstallIfVolatileNode = () => warnIfVolatileNodePath();

const __dirname = dirname(fileURLToPath(import.meta.url));

const stagingDir = () => join(globalStateDir(), 'package');
const packageRoot = () => resolve(__dirname, '..', '..');

// When fat-docs is invoked via `npx`, its files live in ~/.npm/_npx/<hash>/node_modules/fat-docs.
// That cache is garbage-collected by npm, so pointing launchd/systemd/schtasks at it
// means the service will silently fail whenever the cache gets cleaned.
const isEphemeralLocation = () => {
  const root = packageRoot();
  return root.includes(`${'/'}_npx${'/'}`) || root.includes(`${'\\'}_npx${'\\'}`);
};

// Copy the entire resolved node_modules tree (fat-docs + its deps) to a stable path.
// We key off `dirname(packageRoot)` which is the node_modules dir that resolved fat-docs,
// so we get exactly the deps npm/npx chose for this version.
const stagePackage = async () => {
  const sourcePackageRoot = packageRoot();
  const sourceNodeModules = dirname(sourcePackageRoot);
  const target = stagingDir();

  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });

  await withProgress({
    label: 'Staging package dependencies to ~/.fat-docs/package/',
    hint: 'copies node_modules to a stable path so the service survives npm cache cleanup',
    fn: () =>
      cp(sourceNodeModules, join(target, 'node_modules'), {
        recursive: true,
        dereference: true,
      }),
  });

  return join(target, 'node_modules', 'fat-docs', 'src', 'server.js');
};

// Returns an absolute path to a server.js that will remain valid after the current
// process exits. For npx-style installs, stages a copy; for global/local installs,
// the source path is already stable.
export const resolveServerScriptForService = async () => {
  if (isEphemeralLocation()) {
    return stagePackage();
  }
  return resolve(__dirname, '..', 'server.js');
};

export const removeStagedPackage = () => {
  rmSync(stagingDir(), { recursive: true, force: true });
};

const readJsonOrNull = (path) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
};

// Version of the fat-docs package currently on disk for this invocation.
export const currentPackageVersion = () => {
  const pkg = readJsonOrNull(join(packageRoot(), 'package.json'));
  return pkg?.version ?? null;
};

// Version of the fat-docs that was staged the last time the service was installed.
// Returns null if nothing is staged (global install path, or never installed).
export const stagedPackageVersion = () => {
  const staged = join(stagingDir(), 'node_modules', 'fat-docs', 'package.json');
  if (!existsSync(staged)) return null;
  const pkg = readJsonOrNull(staged);
  return pkg?.version ?? null;
};

// True when we have evidence the installed service is on an older version of fat-docs
// than the one currently running. Only meaningful for npx-style installs (where we
// stage). Global/local installs don't stage; we return false and leave upgrades to
// the user (they know they upgraded globally).
export const stagedVersionIsStale = () => {
  const staged = stagedPackageVersion();
  if (!staged) return false;
  const current = currentPackageVersion();
  if (!current) return false;
  return staged !== current;
};
