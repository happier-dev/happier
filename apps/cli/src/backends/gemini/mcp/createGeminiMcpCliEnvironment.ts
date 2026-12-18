import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function syncBackGeminiCliState(params: {
  sourceEnv: EnvLike;
  targetEnv: EnvLike;
}): void {
  const sourcePaths = resolveGeminiConfigPaths(params.sourceEnv);
  const targetPaths = resolveGeminiConfigPaths(params.targetEnv);

  // MCP OAuth tokens can rotate while the session runs; persist the fresh copy back
  // so the next session does not start from a stale grant.
  if (existsSync(targetPaths.userMcpOauthTokensPath)) {
    ensureParentDir(sourcePaths.userMcpOauthTokensPath);
    copyFileSync(targetPaths.userMcpOauthTokensPath, sourcePaths.userMcpOauthTokensPath);
  }

  // Chat transcripts live under the temporary home (tmp/<project>/chats/*.jsonl).
  // Without syncing them back, cleanup would delete them and session resume
  // (session/load by id) would fail with "Invalid session identifier".
  const targetTmpDir = join(targetPaths.geminiDir, 'tmp');
  if (!existsSync(targetTmpDir)) return;
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
        const relative = fullPath.slice(targetTmpDir.length + 1);
        const destPath = join(sourcePaths.geminiDir, 'tmp', relative);
        ensureParentDir(destPath);
        copyFileSync(fullPath, destPath);
      }
    }
  };
  walk(targetTmpDir);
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

  const env = {
    ...baseEnv,
  };

  return {
    cliHomeDir,
    env,
    cleanup: () => {
      try {
        syncBackGeminiCliState({
          sourceEnv: params.processEnv ?? process.env,
          targetEnv: baseEnv,
        });
      } catch (error) {
        logger.debug('[Gemini] Failed to sync back Gemini CLI state from temporary home', error);
      }
      rmSync(cliHomeDir, { recursive: true, force: true });
    },
  };
}
