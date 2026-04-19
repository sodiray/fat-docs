import { confirm } from '@inquirer/prompts';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_HOST, DEFAULT_PORT, repoDocsDir } from '../paths.js';
import { installService, isInstalled, serviceVersionInfo } from '../install/index.js';
import { healthCheck } from './client.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TEMPLATE_DIR = resolve(__dirname, '..', 'templates');

const MCP_KEY = 'docs';
const MEMORY_SENTINEL_BEGIN = '<!-- docs-search:begin';
const GITIGNORE_ENTRY = 'docs/.fat-docs/';

// ---- JSON helpers ----
const readJson = (path) => {
  if (!existsSync(path)) return {};
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(`Failed to parse ${path}. Fix the JSON and re-run.`);
  }
};

// ---- .mcp.json ----
const writeMcpJson = (repoRoot, docsDir) => {
  const mcpJsonPath = join(repoRoot, '.mcp.json');
  const existing = readJson(mcpJsonPath);
  const servers =
    existing.mcpServers && typeof existing.mcpServers === 'object'
      ? existing.mcpServers
      : {};

  if (servers[MCP_KEY]) {
    return { path: mcpJsonPath, wrote: false, reason: 'already present' };
  }

  servers[MCP_KEY] = {
    type: 'http',
    url: `http://${DEFAULT_HOST}:${DEFAULT_PORT}/mcp`,
    headers: {
      'X-Docs-Dir': docsDir,
    },
  };

  writeFileSync(mcpJsonPath, `${JSON.stringify({ ...existing, mcpServers: servers }, null, 2)}\n`);
  return { path: mcpJsonPath, wrote: true };
};

// ---- .gitignore ----
const ensureGitignore = (repoRoot) => {
  const gitignorePath = join(repoRoot, '.gitignore');
  if (!existsSync(gitignorePath)) {
    writeFileSync(gitignorePath, `${GITIGNORE_ENTRY}\n`);
    return { path: gitignorePath, wrote: true };
  }
  const current = readFileSync(gitignorePath, 'utf8');
  const lines = current.split(/\r?\n/).map((line) => line.trim());
  const alreadyHas = lines.some(
    (line) =>
      line === GITIGNORE_ENTRY ||
      line === GITIGNORE_ENTRY.replace(/\/$/, '') ||
      line === `/${GITIGNORE_ENTRY}`
  );
  if (alreadyHas) {
    return { path: gitignorePath, wrote: false, reason: 'already present' };
  }
  const suffix = current.endsWith('\n') ? '' : '\n';
  writeFileSync(gitignorePath, `${current}${suffix}${GITIGNORE_ENTRY}\n`);
  return { path: gitignorePath, wrote: true };
};

// ---- Memory file block ----
const appendMemoryBlock = (repoRoot, filename) => {
  const path = join(repoRoot, filename);
  const block = readFileSync(join(TEMPLATE_DIR, 'memory-block.md'), 'utf8');

  if (existsSync(path)) {
    const current = readFileSync(path, 'utf8');
    if (current.includes(MEMORY_SENTINEL_BEGIN)) {
      return { path, wrote: false, reason: 'already present' };
    }
    const suffix = current.endsWith('\n') ? '' : '\n';
    writeFileSync(path, `${current}${suffix}\n${block}`);
    return { path, wrote: true, mode: 'append' };
  }

  writeFileSync(path, block);
  return { path, wrote: true, mode: 'create' };
};

// ---- Skill files ----
const renderSkill = (templateFile) => {
  const body = readFileSync(join(TEMPLATE_DIR, 'skills', 'groupings.body.md'), 'utf8');
  const wrapper = readFileSync(join(TEMPLATE_DIR, 'skills', templateFile), 'utf8');
  return wrapper.replace('{{BODY}}', body.trimEnd());
};

const installClaudeSkill = (repoRoot) => {
  const dir = join(repoRoot, '.claude', 'skills', 'groupings');
  const file = join(dir, 'SKILL.md');
  if (existsSync(file)) return { path: file, wrote: false, reason: 'already present' };
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, renderSkill('claude.SKILL.md'));
  return { path: file, wrote: true };
};

const installCodexSkill = (repoRoot) => {
  const dir = join(repoRoot, '.codex', 'skills', 'groupings');
  const file = join(dir, 'SKILL.md');
  if (existsSync(file)) return { path: file, wrote: false, reason: 'already present' };
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, renderSkill('codex.SKILL.md'));
  return { path: file, wrote: true };
};

const installCursorSkill = (repoRoot) => {
  const dir = join(repoRoot, '.cursor', 'rules');
  const file = join(dir, 'groupings.mdc');
  if (existsSync(file)) return { path: file, wrote: false, reason: 'already present' };
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, renderSkill('cursor.mdc'));
  return { path: file, wrote: true };
};

// ---- Canonical docs structure ----
const CANONICAL_OVERVIEWS = [
  'product/overview.md',
  'technical/overview.md',
  'technical/patterns/overview.md',
  'technical/runbooks/overview.md',
];

const scaffoldDocsStructure = (docsDir) => {
  const results = [];
  for (const relPath of CANONICAL_OVERVIEWS) {
    const targetPath = join(docsDir, relPath);
    const templatePath = join(TEMPLATE_DIR, 'docs', relPath);
    if (existsSync(targetPath)) {
      results.push({ path: targetPath, wrote: false });
      continue;
    }
    mkdirSync(dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, readFileSync(templatePath, 'utf8'));
    results.push({ path: targetPath, wrote: true });
  }
  return results;
};

// ---- Interactive init ----
const isInteractive = () => {
  if (!process.stdin.isTTY) return false;
  const ciSignals = [
    'CI',
    'GITHUB_ACTIONS',
    'GITLAB_CI',
    'BUILDKITE',
    'CIRCLECI',
    'TRAVIS',
    'JENKINS_URL',
  ];
  return !ciSignals.some((key) => process.env[key]);
};

const say = (line = '') => process.stderr.write(`${line}\n`);

export const runInit = async ({ cwd = process.cwd(), yes = false } = {}) => {
  const repoRoot = resolve(cwd);
  const docsDir = repoDocsDir(repoRoot);

  const interactive = isInteractive();
  if (!interactive && !yes) {
    throw new Error(
      'fat-docs init needs an interactive terminal. Run with --yes to accept all defaults non-interactively.'
    );
  }

  const ask = async (message, { defaultValue = true } = {}) => {
    if (yes) return defaultValue;
    return confirm({ message, default: defaultValue });
  };

  say('');
  say('fat-docs setup');
  say('===========');
  say(`Project: ${repoRoot}`);
  say(`Docs folder: ${docsDir}${existsSync(docsDir) ? '' : ' (will be created)'}`);
  say('');

  const serviceAlreadyInstalled = await isInstalled();
  const result = {
    repo_root: repoRoot,
    docs_dir: docsDir,
    service: { already_installed: serviceAlreadyInstalled, installed_now: false },
    wrote: [],
  };

  // Step 1: background service
  if (serviceAlreadyInstalled) {
    const versions = serviceVersionInfo();
    if (versions.stale) {
      say(
        `Background service: installed on fat-docs@${versions.installed}, current is fat-docs@${versions.current}.`
      );
      const upgrade = await ask('Upgrade the background service now?');
      if (upgrade) {
        const details = await installService();
        result.service.installed_now = true;
        result.service.upgraded_from = versions.installed;
        result.service.upgraded_to = versions.current;
        result.service.details = details;
        say(`  upgraded to fat-docs@${versions.current} and restarted`);
      } else {
        say('  upgrade skipped; run `fat-docs install` later to upgrade');
      }
    } else {
      say('Background service: already installed.');
      // Probe health so the user isn't left guessing if the service happens to be down.
      const health = await healthCheck();
      if (!health.reachable) {
        say(
          `  (service not reachable on ${health.status ?? health.error ?? 'unknown'}; try \`fat-docs restart\`)`
        );
        result.service.reachable = false;
      } else {
        result.service.reachable = true;
      }
    }
  } else {
    const install = await ask('Install the fat-docs background service?');
    if (install) {
      const details = await installService();
      result.service.installed_now = true;
      result.service.details = details;
      say('  service installed and started');
    } else {
      say('  skipped service install');
    }
  }

  // Ensure docs folder exists
  if (!existsSync(docsDir)) {
    mkdirSync(docsDir, { recursive: true });
    result.wrote.push({ kind: 'docs_dir', path: docsDir });
    say(`Created ${docsDir}`);
  }

  // Scaffold canonical doc structure (always, no prompt — it's detect-and-skip per file)
  const scaffolded = scaffoldDocsStructure(docsDir);
  const newlyWritten = scaffolded.filter((entry) => entry.wrote);
  if (newlyWritten.length > 0) {
    say('Scaffolded canonical structure:');
    for (const entry of newlyWritten) say(`  ${entry.path}`);
  }
  for (const entry of scaffolded) result.wrote.push({ kind: 'structure', ...entry });

  // Step 2: .mcp.json
  const writeMcp = await ask('Write .mcp.json entry for this project?');
  if (writeMcp) {
    const entry = writeMcpJson(repoRoot, docsDir);
    result.wrote.push({ kind: 'mcp_json', ...entry });
    say(entry.wrote ? `  wrote ${entry.path}` : `  ${entry.path} already has a docs entry, skipped`);
  }

  // Step 3: .gitignore
  const addGitignore = await ask('Add docs/.fat-docs/ to .gitignore?');
  if (addGitignore) {
    const entry = ensureGitignore(repoRoot);
    result.wrote.push({ kind: 'gitignore', ...entry });
    say(entry.wrote ? `  added docs/.fat-docs/ to ${entry.path}` : `  ${entry.path} already ignores it, skipped`);
  }

  // Step 4: memory files
  say('');
  say('Agent memory files:');
  const memoryTargets = [
    ['CLAUDE.md', 'Claude Code'],
    ['AGENTS.md', 'Codex / Cursor (both read AGENTS.md)'],
  ];
  for (const [filename, label] of memoryTargets) {
    const add = await ask(`Add fat-docs instructions to ${filename}? (${label})`);
    if (!add) continue;
    const written = appendMemoryBlock(repoRoot, filename);
    result.wrote.push({ kind: 'memory', file: filename, ...written });
    if (written.wrote) {
      say(`  ${written.mode === 'create' ? 'created' : 'appended to'} ${written.path}`);
    } else {
      say(`  ${written.path} already has a fat-docs block, skipped`);
    }
  }

  // Step 5: skills per agent
  say('');
  say('Groupings skill:');
  const skillTargets = [
    ['Claude Code', installClaudeSkill],
    ['Codex', installCodexSkill],
    ['Cursor', installCursorSkill],
  ];
  for (const [label, installer] of skillTargets) {
    const install = await ask(`Install the groupings skill for ${label}?`);
    if (!install) continue;
    const written = installer(repoRoot);
    result.wrote.push({ kind: 'skill', agent: label, ...written });
    if (written.wrote) {
      say(`  wrote ${written.path}`);
    } else {
      say(`  ${written.path} already exists, skipped`);
    }
  }

  say('');
  say('fat-docs setup complete.');
  say('');
  say('Next steps:');
  say('  1. Restart your MCP client so it picks up .mcp.json.');
  say('  2. In your agent, run the `groupings` skill to generate docs/groupings.md.');
  say('  3. `fat-docs index` to build the search index.');
  say('');

  return result;
};
