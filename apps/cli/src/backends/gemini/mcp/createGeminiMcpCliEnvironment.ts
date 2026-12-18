import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { resolveGeminiConfigPaths } from '@/backends/gemini/utils/resolveGeminiConfigPaths';
import { logger } from '@/ui/logger';

type EnvLike = Readonly<Record<string, string | undefined>>;

type JsonObject = Record<string, unknown>;

const GEMINI_SOURCE_FILE_SELECTORS = [
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.userOauthCredsPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.userConfigPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.xdgConfigPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.userAuthPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.xdgAuthPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.userSettingsPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.userMcpOauthTokensPath,
] as const;

function ensureParentDir(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}

function stripJsonComments(input: string): string {
  let result = '';
  let inString = false;
  let escaping = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let index = 0; index < input.length; index += 1) {
    const current = input[index] ?? '';
    const next = input[index + 1] ?? '';

    if (inLineComment) {
      if (current === '\n') {
        inLineComment = false;
        result += current;
      }
      continue;
    }

    if (inBlockComment) {
      if (current === '*' && next === '/') {
        inBlockComment = false;
        index += 1;
      }
      continue;
    }

    if (!inString && current === '/' && next === '/') {
      inLineComment = true;
      index += 1;
      continue;
    }

    if (!inString && current === '/' && next === '*') {
      inBlockComment = true;
      index += 1;
      continue;
    }

    result += current;

    if (!inString && current === '"') {
      inString = true;
      escaping = false;
      continue;
    }

    if (inString) {
      if (escaping) {
        escaping = false;
      } else if (current === '\\') {
        escaping = true;
      } else if (current === '"') {
        inString = false;
      }
    }
  }

  return result;
}

type JsonObjectReadResult =
  | { ok: true; value: JsonObject }
  | { ok: false };

function readJsonObjectWithComments(path: string): JsonObjectReadResult {
  if (!existsSync(path)) return { ok: true, value: {} };

  try {
    const raw = readFileSync(path, 'utf8');
    const parsed = JSON.parse(stripJsonComments(raw)) as unknown;
    return {
      ok: true,
      value: parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as JsonObject : {},
    };
  } catch (error) {
    logger.debug(`[Gemini] Failed to parse copied settings at ${path}; continuing with copied settings scrub`, error);
    return { ok: false };
  }
}

function copyKnownGeminiConfigFiles(params: {
  sourceEnv: EnvLike;
  targetEnv: EnvLike;
}): void {
  const sourcePaths = resolveGeminiConfigPaths(params.sourceEnv);
  const targetPaths = resolveGeminiConfigPaths(params.targetEnv);

  for (const selectPath of GEMINI_SOURCE_FILE_SELECTORS) {
    const sourcePath = selectPath(sourcePaths);
    if (!existsSync(sourcePath)) continue;
    const targetPath = selectPath(targetPaths);
    ensureParentDir(targetPath);
    copyFileSync(sourcePath, targetPath);
  }
}

function scrubCopiedGeminiSettingsMcpServers(targetEnv: EnvLike): void {
  const targetPaths = resolveGeminiConfigPaths(targetEnv);
  if (!existsSync(targetPaths.userSettingsPath)) return;

  const readResult = readJsonObjectWithComments(targetPaths.userSettingsPath);
  if (!readResult.ok) {
    writeFileSync(targetPaths.userSettingsPath, JSON.stringify({}, null, 2), 'utf8');
    return;
  }

  const existingSettings = readResult.value;
  if (!Object.prototype.hasOwnProperty.call(existingSettings, 'mcpServers')) return;

  const nextSettings = { ...existingSettings };
  delete nextSettings.mcpServers;
  writeFileSync(targetPaths.userSettingsPath, JSON.stringify(nextSettings, null, 2), 'utf8');
}

function copyFileAtomicallySync(sourcePath: string, destPath: string): void {
  ensureParentDir(destPath);
  const stagedPath = `${destPath}.happier-tmp-${process.pid}`;
  try {
    copyFileSync(sourcePath, stagedPath);
    renameSync(stagedPath, destPath);
  } catch (error) {
    rmSync(stagedPath, { force: true });
    throw error;
  }
}

function resolveGeminiProjectChatsDirName(cwd: string, sourceGeminiDir?: string): string | null {
  // Prefer Gemini's own project registry (projects.json maps absolute project
  // paths to tmp directory names, including any collision suffixes the CLI assigned).
  if (sourceGeminiDir) {
    for (const candidate of [join(sourceGeminiDir, 'projects.json'), join(sourceGeminiDir, 'tmp', 'projects.json')]) {
      const parsed = readJsonObjectWithComments(candidate);
      if (!parsed.ok) continue;
      const projects = (parsed.value as JsonObject).projects;
      if (!projects || typeof projects !== 'object' || Array.isArray(projects)) continue;
      const mapped = (projects as Record<string, unknown>)[cwd]
        ?? (projects as Record<string, unknown>)[cwd.replace(/\/+$/, '')];
      if (typeof mapped === 'string' && /^[A-Za-z0-9._-]+$/.test(mapped)) return mapped;
    }
  }
  const base = cwd.split(/[\\/]+/).filter(Boolean).pop();
  if (!base) return null;
  const slug = base.toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '');
  return slug.length > 0 ? slug : null;
}

function copyGeminiProjectChats(params: {
  fromGeminiDir: string;
  toGeminiDir: string;
  projectDirName: string;
}): ReadonlyMap<string, string> {
  const snapshots = new Map<string, string>();
  const fromDir = join(params.fromGeminiDir, 'tmp', params.projectDirName, 'chats');
  if (!existsSync(fromDir)) return snapshots;
  for (const entry of readdirSync(fromDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
    const sourcePath = join(fromDir, entry.name);
    copyFileAtomicallySync(
      sourcePath,
      join(params.toGeminiDir, 'tmp', params.projectDirName, 'chats', entry.name),
    );
    const content = readFileContentSync(sourcePath);
    if (content !== null) snapshots.set(`${params.projectDirName}/chats/${entry.name}`, content);
  }
  return snapshots;
}

function readFileContentSync(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function syncBackGeminiCliState(params: {
  sourceEnv: EnvLike;
  targetEnv: EnvLike;
  initialMcpOauthTokensContent: string | null;
  initialChatSnapshots: ReadonlyMap<string, string>;
}): void {
  const sourcePaths = resolveGeminiConfigPaths(params.sourceEnv);
  const targetPaths = resolveGeminiConfigPaths(params.targetEnv);

  // MCP OAuth tokens can rotate while the session runs; persist the fresh copy back
  // so the next session does not start from a stale grant. Skip when this home's
  // copy never changed (an older snapshot must not clobber a concurrent refresh),
  // and skip when the real file changed underneath us for the same reason.
  try {
    const tempContent = readFileContentSync(targetPaths.userMcpOauthTokensPath);
    if (tempContent !== null && tempContent !== params.initialMcpOauthTokensContent) {
      const currentSourceContent = readFileContentSync(sourcePaths.userMcpOauthTokensPath);
      if (currentSourceContent === params.initialMcpOauthTokensContent) {
        copyFileAtomicallySync(targetPaths.userMcpOauthTokensPath, sourcePaths.userMcpOauthTokensPath);
      } else {
        logger.debug('[Gemini] Skipping MCP token sync-back: source tokens changed concurrently');
      }
    }
  } catch (error) {
    logger.debug('[Gemini] Failed to sync back MCP OAuth tokens', error);
  }

  // Chat transcripts live under the temporary home (tmp/<project>/chats/*.jsonl).
  // Without syncing them back, cleanup would delete them and session resume
  // (session/load by id) would fail with "Invalid session identifier".
  try {
    const targetTmpDir = join(targetPaths.geminiDir, 'tmp');
    if (existsSync(targetTmpDir)) {
      const walk = (dir: string): void => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          const fullPath = join(dir, entry.name);
          if (entry.isDirectory()) {
            walk(fullPath);
          } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
            const relative = fullPath.slice(targetTmpDir.length + 1);
            const destPath = join(sourcePaths.geminiDir, 'tmp', relative);
            const tempContent = readFileContentSync(fullPath);
            if (tempContent === null) return;
            const snapshot = params.initialChatSnapshots.get(relative);
            if (snapshot !== undefined && tempContent === snapshot) return;
            const destContent = readFileContentSync(destPath);
            if (snapshot !== undefined ? destContent !== snapshot : destContent !== null) {
              logger.debug(`[Gemini] Skipping chat sync-back for ${relative}: real-home copy changed concurrently`);
              return;
            }
            copyFileAtomicallySync(fullPath, destPath);
          }
        }
      };
      walk(targetTmpDir);
    }
  } catch (error) {
    logger.debug('[Gemini] Failed to sync back Gemini chat transcripts', error);
  }
}

export function createGeminiMcpCliEnvironment(params: {
  cwd: string;
  processEnv?: EnvLike;
}): Readonly<{
  cliHomeDir: string;
  env: Readonly<Record<string, string>>;
  cleanup: () => void;
}> {
  const cliHomeDir = mkdtempSync(join(tmpdir(), 'happier-gemini-mcp-home-'));
  const baseEnv = {
    GEMINI_CLI_HOME: cliHomeDir,
    HOME: cliHomeDir,
    XDG_CONFIG_HOME: join(cliHomeDir, '.config'),
  } as const;

  copyKnownGeminiConfigFiles({
    sourceEnv: params.processEnv ?? process.env,
    targetEnv: baseEnv,
  });
  scrubCopiedGeminiSettingsMcpServers(baseEnv);

  // Snapshot the MCP token grant this home started from, and seed this project's
  // chats from the real home so session/load can find earlier transcripts.
  const initialMcpOauthTokensContent = readFileContentSync(
    join(baseEnv.GEMINI_CLI_HOME, '.gemini', 'mcp-oauth-tokens.json'),
  );
  const sourcePathsForSeed = resolveGeminiConfigPaths(params.processEnv ?? process.env);
  const projectDirName = resolveGeminiProjectChatsDirName(params.cwd, sourcePathsForSeed.geminiDir);
  let initialChatSnapshots: ReadonlyMap<string, string> = new Map();
  if (projectDirName) {
    try {
      initialChatSnapshots = copyGeminiProjectChats({
        fromGeminiDir: sourcePathsForSeed.geminiDir,
        toGeminiDir: join(baseEnv.GEMINI_CLI_HOME, '.gemini'),
        projectDirName,
      });
    } catch (error) {
      logger.debug('[Gemini] Failed to seed project chats into temporary home', error);
    }
  }

  const env = {
    ...baseEnv,
  };

  return {
    cliHomeDir,
    env,
    cleanup: () => {
      syncBackGeminiCliState({
        sourceEnv: params.processEnv ?? process.env,
        targetEnv: baseEnv,
        initialMcpOauthTokensContent,
        initialChatSnapshots,
      });
      rmSync(cliHomeDir, { recursive: true, force: true });
    },
  };
}
