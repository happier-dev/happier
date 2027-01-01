import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { logger } from '@/ui/logger';
import { AGY_APP_DATA_DIR } from './agyAcpLaunch';

export type AgyExecutionRunToolRestriction = 'read_only' | 'no_tools';

// `agy` evaluates `permissions.*` against its six permission actions (`read_file`, `write_file`,
// `command`, `mcp`, `read_url`, `execute_url`) rather than individual tool names: `write_file(*)`
// denies both `write_file` and `edit_file` (verified against live `agy 1.6.4`).
const READ_ONLY_DENY_RULES = ['write_file(*)'] as const;
const READ_ONLY_ASK_RULES = ['command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'] as const;
const NO_TOOLS_DENY_RULES = [
  'read_file(*)',
  'write_file(*)',
  'command(*)',
  'read_url(*)',
  'execute_url(*)',
] as const;
// Keep `mcp(*)` in `ask` under `toolPermission: 'strict'` so external MCP tools are routed
// through `session/request_permission` and denied by `executionRunPermissionDecision.ts`,
// while trusted meta-tools like `session_title_set` (`shouldAlwaysApproveExecutionRunTool`) remain allowed.
const NO_TOOLS_ASK_RULES = ['mcp(*)'] as const;

function asPlainObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function readExistingRuleList(
  baseSettings: Readonly<Record<string, unknown>>,
  ruleKey: 'ask' | 'deny',
): string[] {
  const permissions = asPlainObject(baseSettings.permissions);
  const rules = permissions?.[ruleKey];
  if (!Array.isArray(rules)) return [];
  return rules.filter((entry): entry is string => typeof entry === 'string');
}

function dedupeStrings(values: ReadonlyArray<string>): string[] {
  return [...new Set(values)];
}

/**
 * Overlay hard server-side permission rules onto a copy of the account's `agy` settings
 * so restrictive headless execution runs (`read_only` / `no_tools`) cannot be bypassed
 * by `agy 1.6.4`'s auto-allowed workspace `write_file`/`edit_file` in `default` or `plan` mode.
 */
export function buildAgyRestrictedSettings(
  baseSettings: Readonly<Record<string, unknown>>,
  restriction: AgyExecutionRunToolRestriction,
): Record<string, unknown> {
  const userAsk = readExistingRuleList(baseSettings, 'ask');
  const userDeny = readExistingRuleList(baseSettings, 'deny');
  if (restriction === 'no_tools') {
    return {
      ...baseSettings,
      agentMode: '',
      toolPermission: 'strict',
      permissions: {
        allow: [],
        ask: dedupeStrings([...userAsk, ...NO_TOOLS_ASK_RULES]),
        deny: dedupeStrings([...userDeny, ...NO_TOOLS_DENY_RULES]),
      },
    };
  }
  return {
    ...baseSettings,
    agentMode: '',
    toolPermission: 'request-review',
    permissions: {
      allow: [],
      ask: dedupeStrings([...userAsk, ...READ_ONLY_ASK_RULES]),
      deny: dedupeStrings([...userDeny, ...READ_ONLY_DENY_RULES]),
    },
  };
}

async function readUserSettings(settingsPath: string): Promise<Record<string, unknown>> {
  try {
    const raw = (await readFile(settingsPath, 'utf8')).replace(/^\uFEFF/, '');
    const settings = asPlainObject(JSON.parse(raw));
    if (!settings) throw new Error('Expected a settings object');
    return settings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return {};
    throw new Error(`Could not read Antigravity settings for a restricted execution run: ${settingsPath}`, { cause: error });
  }
}

/**
 * Create a per-launch `--cli_dir_name` overlay under `<profileDir>/antigravity-cli/`.
 * `agy acp` resolves `--cli_dir_name` relative to its app-data directory while continuing
 * to share the profile's OAuth credentials and conversation store.
 */
export async function createAgyRestrictedSettingsOverlay(params: Readonly<{
  profileDir: string;
  restriction: AgyExecutionRunToolRestriction;
}>): Promise<Readonly<{
  cliDirName: string;
  overlayDir: string;
  cleanup: () => Promise<void>;
}>> {
  const appDataDir = join(params.profileDir, AGY_APP_DATA_DIR);
  const baseSettings = await readUserSettings(join(appDataDir, 'settings.json'));
  const overlaid = buildAgyRestrictedSettings(baseSettings, params.restriction);
  const cliDirName = `.happier-run-${randomUUID()}`;
  const overlayDir = join(appDataDir, cliDirName);

  await mkdir(overlayDir, { recursive: true, mode: 0o700 });
  try {
    await writeFile(join(overlayDir, 'settings.json'), JSON.stringify(overlaid, null, 2), { mode: 0o600 });
  } catch (error) {
    await rm(overlayDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch((cleanupError) => {
      logger.warnFile('[agy] Failed to remove restricted settings overlay directory after write failure', {
        overlayDir,
        error: cleanupError,
      });
    });
    throw error;
  }

  return {
    cliDirName,
    overlayDir,
    cleanup: async () => {
      await rm(overlayDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch((cleanupError) => {
        logger.warnFile('[agy] Failed to remove restricted settings overlay directory', {
          overlayDir,
          error: cleanupError,
        });
      });
    },
  };
}
