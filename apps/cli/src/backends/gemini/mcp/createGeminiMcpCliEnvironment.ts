import { accessSync, constants, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { resolveGeminiConfigPaths } from '@/backends/gemini/utils/resolveGeminiConfigPaths';
import { logger } from '@/ui/logger';

type EnvLike = Readonly<Record<string, string | undefined>>;

type JsonObject = Record<string, unknown>;

// Native MCP grants stay in their source home. Gemini keys them by server name,
// which can refer to a different endpoint in a Happier ACP session.
const GEMINI_SOURCE_FILE_SELECTORS = [
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.userOauthCredsPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.userConfigPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.xdgConfigPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.userAuthPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.xdgAuthPath,
  (paths: ReturnType<typeof resolveGeminiConfigPaths>) => paths.userSettingsPath,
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

class GeminiJournalUnavailableError extends Error {
  readonly code = 'gemini_journal_unavailable';

  constructor(readonly journalRoot: string, cause: unknown) {
    super(`Gemini needs a writable conversation journal at ${journalRoot}. Check the selected Gemini home and try again.`, { cause });
    this.name = 'GeminiJournalUnavailableError';
  }
}

function projectGeminiJournal(sourceEnv: EnvLike, targetEnv: EnvLike): void {
  const { geminiDir: sourceDir } = resolveGeminiConfigPaths(sourceEnv);
  const { geminiDir: targetDir } = resolveGeminiConfigPaths(targetEnv);
  const journalRoot = resolve(sourceDir, 'tmp');

  try {
    mkdirSync(journalRoot, { recursive: true, mode: 0o700 });
    accessSync(journalRoot, constants.W_OK);
    mkdirSync(targetDir, { recursive: true });
    symlinkSync(journalRoot, join(targetDir, 'tmp'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    throw new GeminiJournalUnavailableError(journalRoot, error);
  }

  // Gemini atomically replaces its launch registry. Seed existing mappings and keep newer
  // project ownership in the native .project_root markers inside the retained journal.
  try {
    copyFileSync(join(sourceDir, 'projects.json'), join(targetDir, 'projects.json'));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      logger.warnFile('[Gemini] Could not seed the launch project registry. Gemini can recover mappings from retained project markers.', code);
    }
  }
}

export function createGeminiMcpCliEnvironment(params: {
  processEnv?: EnvLike;
  retainNativeJournal?: boolean;
}): Readonly<{
  cliHomeDir: string;
  env: Readonly<Record<string, string>>;
  cleanup: () => void;
}> {
  const sourceEnv = params.processEnv ?? process.env;
  const cliHomeDir = mkdtempSync(join(tmpdir(), 'happier-gemini-mcp-home-'));
  const env = {
    GEMINI_CLI_HOME: cliHomeDir,
    HOME: cliHomeDir,
    XDG_CONFIG_HOME: join(cliHomeDir, '.config'),
  };
  const cleanup = () => rmSync(cliHomeDir, { recursive: true, force: true });

  try {
    copyKnownGeminiConfigFiles({ sourceEnv, targetEnv: env });
    scrubCopiedGeminiSettingsMcpServers(env);
    if (params.retainNativeJournal) projectGeminiJournal(sourceEnv, env);
  } catch (error) {
    cleanup();
    throw error;
  }

  return { cliHomeDir, env, cleanup };
}
