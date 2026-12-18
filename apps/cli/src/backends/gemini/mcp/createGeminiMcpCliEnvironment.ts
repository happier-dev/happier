import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, type Dirent } from 'node:fs';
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

function copyFileAtomicallySync(
  sourcePath: string,
  destPath: string,
  beforeRename?: () => boolean,
): boolean {
  ensureParentDir(destPath);
  const stagedPath = `${destPath}.happier-tmp-${process.pid}`;
  try {
    copyFileSync(sourcePath, stagedPath);
    if (beforeRename && !beforeRename()) {
      rmSync(stagedPath, { force: true });
      return false;
    }
    renameSync(stagedPath, destPath);
    return true;
  } catch (error) {
    rmSync(stagedPath, { force: true });
    throw error;
  }
}

function hashFileContentSync(path: string): string | null {
  try {
    return createHash('sha256').update(readFileSync(path)).digest('hex');
  } catch {
    return null;
  }
}

function copyAllGeminiProjectChats(params: {
  fromGeminiDir: string;
  toGeminiDir: string;
}): ReadonlyMap<string, string> {
  // Seed every project's chats (preserving the tmp/<slug>/chats layout) so the
  // launched CLI finds transcripts regardless of registry slug, older layouts,
  // or collision suffixes. Snapshots are content hashes of the seeded copies.
  const snapshots = new Map<string, string>();
  const fromTmpDir = join(params.fromGeminiDir, 'tmp');
  if (!existsSync(fromTmpDir)) return snapshots;
  let projectEntries;
  try {
    projectEntries = readdirSync(fromTmpDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    logger.debug('[Gemini] Failed to read project chats for seeding', error);
    return snapshots;
  }
  for (const projectEntry of projectEntries) {
    if (!projectEntry.isDirectory()) continue;
    const fromChatsDir = join(fromTmpDir, projectEntry.name, 'chats');
    if (!existsSync(fromChatsDir)) continue;
    let entries;
    try {
      entries = readdirSync(fromChatsDir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      logger.debug(`[Gemini] Failed to read chats for project ${projectEntry.name}`, error);
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const sourcePath = join(fromChatsDir, entry.name);
      const destPath = join(params.toGeminiDir, 'tmp', projectEntry.name, 'chats', entry.name);
      try {
        copyFileAtomicallySync(sourcePath, destPath);
      } catch (error) {
        // Keep snapshots accumulated from successful copies: cleanup relies on
        // them to tell seeded copies apart from locally changed ones.
        logger.debug(`[Gemini] Failed to seed chat ${projectEntry.name}/${entry.name}`, error);
        continue;
      }
      const hash = hashFileContentSync(destPath);
      if (hash !== null) snapshots.set(`${projectEntry.name}/chats/${entry.name}`, hash);
    }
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
  initialChatSnapshots: ReadonlyMap<string, string>; // relative normalized path -> sha256 of seeded bytes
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
      const sourceExists = existsSync(sourcePaths.userMcpOauthTokensPath);
      const currentSourceContent = readFileContentSync(sourcePaths.userMcpOauthTokensPath);
      const sourceUnverifiable = sourceExists && currentSourceContent === null;
      if (!sourceUnverifiable && currentSourceContent === params.initialMcpOauthTokensContent) {
        const published = copyFileAtomicallySync(
          targetPaths.userMcpOauthTokensPath,
          sourcePaths.userMcpOauthTokensPath,
          () => {
            if (!existsSync(sourcePaths.userMcpOauthTokensPath)) {
              return params.initialMcpOauthTokensContent === null;
            }
            const current = readFileContentSync(sourcePaths.userMcpOauthTokensPath);
            return current !== null && current === params.initialMcpOauthTokensContent;
          },
        );
        if (!published) {
          logger.debug('[Gemini] Skipping MCP token sync-back: source tokens changed before publish');
        }
      } else {
        logger.debug('[Gemini] Skipping MCP token sync-back: source tokens changed concurrently or unverifiable');
      }
    }
  } catch (error) {
    logger.debug('[Gemini] Failed to sync back MCP OAuth tokens', error);
  }

  // Chat transcripts live under the temporary home (tmp/<project>/chats/*.jsonl).
  // Without syncing them back, cleanup would delete them and session resume
  // (session/load by id) would fail with "Invalid session identifier".
  // Structured walk (tmp/<project>/chats/*.jsonl only): destination paths are
  // built from single readdir components, so they cannot escape the chat store.
  // Every file is handled independently: one failure must not abandon siblings
  // whose only copy is about to be deleted with the temp home.
  const targetTmpDir = join(targetPaths.geminiDir, 'tmp');
  if (existsSync(targetTmpDir)) {
    let projectEntries: Dirent[];
    try {
      projectEntries = readdirSync(targetTmpDir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch (error) {
      logger.debug('[Gemini] Failed to read temp-home projects for chat sync-back', error);
      projectEntries = [];
    }
    for (const projectEntry of projectEntries) {
      if (!projectEntry.isDirectory()) continue;
      const chatsDir = join(targetTmpDir, projectEntry.name, 'chats');
      if (!existsSync(chatsDir)) continue;
      let entries: Dirent[];
      try {
        entries = readdirSync(chatsDir, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name));
      } catch (error) {
        logger.debug(`[Gemini] Failed to read chats for project ${projectEntry.name}`, error);
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
        const relative = `${projectEntry.name}/chats/${entry.name}`;
        const fullPath = join(chatsDir, entry.name);
        const destPath = join(sourcePaths.geminiDir, 'tmp', projectEntry.name, 'chats', entry.name);
        try {
          const tempHash = hashFileContentSync(fullPath);
          if (tempHash === null) continue;
          const snapshot = params.initialChatSnapshots.get(relative);
          if (snapshot !== undefined && tempHash === snapshot) continue;
          const destExists = existsSync(destPath);
          const destHash = hashFileContentSync(destPath);
          if (destExists && destHash === null) {
            logger.debug(`[Gemini] Skipping chat sync-back for ${relative}: real-home copy unverifiable`);
            continue;
          }
          const matchesExpectation = snapshot !== undefined ? destHash === snapshot : !destExists;
          if (!matchesExpectation) {
            logger.debug(`[Gemini] Skipping chat sync-back for ${relative}: real-home copy changed concurrently`);
            continue;
          }
          const published = copyFileAtomicallySync(fullPath, destPath, () => {
            if (snapshot !== undefined) return hashFileContentSync(destPath) === snapshot;
            return !existsSync(destPath);
          });
          if (!published) {
            logger.debug(`[Gemini] Skipping chat sync-back for ${relative}: real-home copy changed before publish`);
          }
        } catch (error) {
          logger.debug(`[Gemini] Failed to sync back chat transcript ${relative}`, error);
        }
      }
    }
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
  let initialChatSnapshots: ReadonlyMap<string, string> = new Map();
  // Carry the project registry so the launched CLI resolves cwd -> the same
  // tmp/<slug> directory it used in the real home. Isolated: a registry copy
  // failure must not skip chat seeding below.
  try {
    const sourceProjectsPath = join(sourcePathsForSeed.geminiDir, 'projects.json');
    if (existsSync(sourceProjectsPath)) {
      copyFileAtomicallySync(sourceProjectsPath, join(baseEnv.GEMINI_CLI_HOME, '.gemini', 'projects.json'));
    }
  } catch (error) {
    logger.debug('[Gemini] Failed to copy projects.json into temporary home', error);
  }
  try {
    initialChatSnapshots = copyAllGeminiProjectChats({
      fromGeminiDir: sourcePathsForSeed.geminiDir,
      toGeminiDir: join(baseEnv.GEMINI_CLI_HOME, '.gemini'),
    });
  } catch (error) {
    logger.debug('[Gemini] Failed to seed Gemini project chats into temporary home', error);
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
