import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  fakeClaudeEchoResponseText as formatFakeClaudeEchoResponseText,
  fakeClaudeEchoResponseTextFromSha256 as formatFakeClaudeEchoResponseTextFromSha256,
} from '../fixtures/fake-claude-code-cli.helpers.cjs';
import { repoRootDir } from './paths';
import { sleep } from './timing';

export type FakeClaudeInvocation = {
  type: 'invocation';
  invocationId?: string;
  mode: 'sdk' | 'local';
  argv: string[];
  mcpConfigs?: unknown[];
  mergedMcpServers?: Record<string, unknown>;
  mcpServerNames?: string[];
  [key: string]: unknown;
};

export type FakeClaudeEnvironmentAttestation = Record<string, Readonly<{
  present?: boolean;
  byteLength?: number;
  sha256?: string;
}>>;

export type FakeClaudeLogEvent = Record<string, unknown> & Readonly<{
  environmentAttestation?: FakeClaudeEnvironmentAttestation;
}>;

export const FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS = 60_000;

export function fakeClaudeEchoResponseText(promptText: string): string {
  return formatFakeClaudeEchoResponseText(promptText);
}

export function fakeClaudeEchoResponseTextFromSha256(promptSha256: string): string {
  return formatFakeClaudeEchoResponseTextFromSha256(promptSha256);
}

export function fakeClaudeFixturePath(): string {
  const path = resolve(repoRootDir(), 'packages/tests/src/fixtures/fake-claude-code-cli.js');
  if (!existsSync(path)) {
    throw new Error(`Missing fake Claude fixture at ${path}`);
  }
  return path;
}

/** Stands in for the vendor download while the real install recipe runs. */
export function renderFakeClaudeInstallerDownload(command: string): string {
  const agentInstaller = `mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/claude" <<'AGENT'
#!/bin/sh
exec ${command} "$@"
AGENT
chmod 755 "$HOME/.local/bin/claude"`;
  return `#!/bin/sh
case "$*" in *https://claude.ai/install.sh*) cat <<'INSTALLER'
${agentInstaller}
INSTALLER
;; *) exec /usr/bin/curl "$@";; esac
`;
}

export async function createIsolatedFakeClaudeControlShim(params: Readonly<{
  testDir: string;
  /** Omit to retain the vendor fixture's distinct identity for every process. */
  invocationId?: string;
  captureEnvironmentKeys: readonly string[];
  /** Record the native executable and environment names before setting fixture variables. */
  captureNativeLaunch?: boolean;
  /** Send native OAuth inference to this test's vendor stand-in. */
  nativeOAuthInferenceUrl?: string;
  /** Send API-key inference to this test’s vendor stand-in. */
  inferenceUrl?: string;
  logFullStdin: boolean;
  scenario?: string;
  mcpAskTool?: string;
  /** File an allowed Write creates. Set here because a scoped Agent does not inherit the daemon's environment. */
  permissionWritePath?: string;
  /** Tokens per turn, by text its prompt contains (first match), so a total identifies who took how many turns. */
  turnUsage?: ReadonlyArray<Readonly<{ prompt: string; input_tokens: number; output_tokens: number; omitCacheFields?: boolean }>>;
  runtimeContinuityReleaseFile?: string;
  /** Observe the native vendor's startup file before the runtime cleans it up. */
  captureStartupInstructions?: boolean;
  /** Keep its conversations where the launch puts them, as the real Agent does on a connected account. */
  keepLaunchConfigDir?: boolean;
}>): Promise<Readonly<{
  executablePath: string;
  logPath: string;
  configDir: string;
}>> {
  const testDir = resolve(params.testDir);
  const executablePath = resolve(join(testDir, 'fake-claude-control.mjs'));
  const logPath = resolve(join(testDir, 'fake-claude.jsonl'));
  const configDir = resolve(join(testDir, 'fake-claude-config'));
  await mkdir(configDir, { recursive: true });

  const controlledEnvironment = {
    ...(params.captureNativeLaunch ? { HAPPIER_E2E_FAKE_CLAUDE_RECORD_MCP_SERVER_NAMES: '1' } : {}),
    HAPPIER_E2E_FAKE_CLAUDE_LOG: logPath,
    ...(params.inferenceUrl ? { HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: params.inferenceUrl } : {}),
    ...(params.nativeOAuthInferenceUrl ? {
      HAPPIER_E2E_FAKE_CLAUDE_INFERENCE_URL: params.nativeOAuthInferenceUrl,
      HAPPIER_E2E_FAKE_CLAUDE_REQUIRE_NATIVE_OAUTH: '1',
    } : {}),
    ...(params.invocationId === undefined ? {} : { HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: params.invocationId }),
    HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: params.logFullStdin ? '1' : '0',
    HAPPIER_E2E_FAKE_CLAUDE_CAPTURE_ENV_KEYS: params.captureEnvironmentKeys.join(','),
    ...(params.scenario === undefined ? {} : { HAPPIER_E2E_FAKE_CLAUDE_SCENARIO: params.scenario }),
    ...(params.turnUsage === undefined ? {} : { HAPPIER_E2E_FAKE_CLAUDE_TURN_USAGE: JSON.stringify(params.turnUsage) }),
    ...(params.mcpAskTool === undefined ? {} : { HAPPIER_E2E_FAKE_CLAUDE_ASK_TOOL: params.mcpAskTool }),
    ...(params.permissionWritePath === undefined ? {} : { HAPPIER_E2E_FAKE_CLAUDE_PERMISSION_PATH: params.permissionWritePath }),
    ...(params.runtimeContinuityReleaseFile === undefined ? {} : {
      HAPPIER_E2E_FAKE_CLAUDE_RUNTIME_CONTINUITY_RELEASE_FILE: params.runtimeContinuityReleaseFile,
    }),
  } satisfies Record<string, string>;
  const source = [
    '// Scenario-owned fake-Claude controls intentionally live inside this test-only child shim.',
    ...(params.captureNativeLaunch ? [
      "const fs = await import('node:fs');",
      `fs.appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ type: 'native_launch', pid: process.pid, executable: process.execPath, entrypoint: process.argv[1], environmentNames: Object.keys(process.env).sort() }) + '\\n');`,
    ] : []),
    ...Object.entries(controlledEnvironment).map(
      ([key, value]) => `process.env[${JSON.stringify(key)}] = ${JSON.stringify(value)};`,
    ),
    `process.env.CLAUDE_CONFIG_DIR ${params.keepLaunchConfigDir ? '||=' : '='} ${JSON.stringify(configDir)};`,
    ...(params.captureStartupInstructions ? [
      "const { appendFileSync, readFileSync } = await import('node:fs');",
      // Match the native parser's probes for these two undocumented flags.
      "if (process.argv.includes('--system-prompt-snapshot') && process.argv.includes('happier-probe')) {",
      "  process.stderr.write(\"error: option '--system-prompt-snapshot <on|off>' argument 'happier-probe' is invalid\\n\");",
      "  process.exit(1);",
      "}",
      "const startupInstructionsIndex = process.argv.indexOf('--append-system-prompt-file');",
      "if (startupInstructionsIndex >= 0) {",
      "  const startupInstructionsPath = process.argv[startupInstructionsIndex + 1];",
      "  if (!startupInstructionsPath) {",
      "    process.stderr.write(\"error: option '--append-system-prompt-file <file>' argument missing\\n\");",
      "    process.exit(1);",
      "  }",
      `  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ type: 'startup_instructions', pid: process.pid, invocationId: ${JSON.stringify(params.invocationId)}, text: readFileSync(startupInstructionsPath, 'utf8') }) + '\\n');`,
      "} else {",
      "  const inlineIndex = process.argv.indexOf('--append-system-prompt');",
      `  appendFileSync(${JSON.stringify(logPath)}, JSON.stringify({ type: 'startup_instructions', pid: process.pid, invocationId: ${JSON.stringify(params.invocationId)}, text: inlineIndex < 0 ? '' : process.argv[inlineIndex + 1] }) + '\\n');`,
      "}",
    ] : []),
    `await import(${JSON.stringify(pathToFileURL(fakeClaudeFixturePath()).href)});`,
    '',
  ].join('\n');
  await writeFile(executablePath, source, { encoding: 'utf8', mode: 0o600 });

  return { executablePath, logPath, configDir };
}

function parseJsonl(raw: string): any[] {
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

async function readJsonlFile(path: string): Promise<any[]> {
  if (!existsSync(path)) return [];
  const raw = await readFile(path, 'utf8').catch(() => '');
  return parseJsonl(raw);
}

function asFakeClaudeLogEvent(value: unknown): FakeClaudeLogEvent | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as FakeClaudeLogEvent
    : null;
}

export async function readFakeClaudeLogEvents(path: string): Promise<FakeClaudeLogEvent[]> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Expected readable fake Claude log at ${path}: ${reason}`);
  }
  return parseJsonl(raw).flatMap((event) => {
    const record = asFakeClaudeLogEvent(event);
    return record ? [record] : [];
  });
}

export async function readFakeClaudeSessionMcpToolOutcome(
  path: string,
  commandId: string,
): Promise<FakeClaudeLogEvent | undefined> {
  const events = await readJsonlFile(path);
  return asFakeClaudeLogEvent(events.find(event => event?.type === 'session_mcp_tool_outcome'
    && event.commandId === commandId)) ?? undefined;
}

export async function countFakeClaudeEventsAfterCurrentRunSentinel(params: Readonly<{
  logPath: string;
  sinceMs: number;
  predicate: (event: FakeClaudeLogEvent) => boolean;
  sentinelPredicate?: (event: FakeClaudeLogEvent) => boolean;
}>): Promise<number> {
  const events = await readFakeClaudeLogEvents(params.logPath);
  const hasCurrentRunSentinel = events.some((event) => {
    if (params.sentinelPredicate) return params.sentinelPredicate(event);
    return event.type === 'invocation'
      && typeof event.ts === 'number'
      && Number.isFinite(event.ts)
      && event.ts <= params.sinceMs;
  });
  if (!hasCurrentRunSentinel) {
    throw new Error(`Expected fake Claude log current-run sentinel in ${params.logPath}`);
  }
  return events.filter((event) => {
    if (typeof event.ts !== 'number' || !Number.isFinite(event.ts) || event.ts < params.sinceMs) return false;
    return params.predicate(event);
  }).length;
}

export async function waitForFakeClaudeInvocation(
  logPath: string,
  predicate: (i: FakeClaudeInvocation) => boolean,
  opts?: { timeoutMs?: number; pollMs?: number },
): Promise<FakeClaudeInvocation> {
  const timeoutMs = opts?.timeoutMs ?? FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS;
  const pollMs = opts?.pollMs ?? 100;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const events = await readJsonlFile(logPath);
    const invocations = events.filter((e): e is FakeClaudeInvocation => e && e.type === 'invocation');
    const found = invocations.find((i) => predicate(i));
    if (found) return found;
    await sleep(pollMs);
  }

  const exists = existsSync(logPath);
  const events = await readJsonlFile(logPath);
  const invocations = events.filter((e): e is FakeClaudeInvocation => e && e.type === 'invocation');
  const matchesNow = invocations.some((i) => {
    try {
      return predicate(i);
    } catch {
      return false;
    }
  });
  const last = invocations.length > 0 ? invocations[invocations.length - 1] : null;
  const lastSummary = last
    ? {
        invocationId: last.invocationId ?? null,
        mode: last.mode,
        argvHead: Array.isArray(last.argv) ? last.argv.slice(0, 8) : null,
        argvHasSettings: Array.isArray(last.argv) ? last.argv.includes('--settings') : null,
      }
    : null;

  throw new Error(
    [
      'Timed out waiting for fake Claude invocation',
      `logPath=${logPath}`,
      `exists=${exists}`,
      `invocations=${invocations.length}`,
      `matchesNow=${matchesNow}`,
      `last=${lastSummary ? JSON.stringify(lastSummary) : 'null'}`,
    ].join(' | '),
  );
}

export async function waitForFakeClaudeUserText(
  logPath: string,
  predicate: (text: string) => boolean,
  opts?: { invocationId?: string; timeoutMs?: number; pollMs?: number },
): Promise<string> {
  const timeoutMs = opts?.timeoutMs ?? FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS;
  const pollMs = opts?.pollMs ?? 100;
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    const events = await readJsonlFile(logPath);
    for (const event of events) {
      if (event?.type !== 'sdk_stdin') continue;
      if (opts?.invocationId !== undefined && event?.invocationId !== opts.invocationId) continue;
      if (event?.hasUserText !== true) continue;
      const userText = typeof event.userText === 'string'
        ? event.userText
        : typeof event.userTextPreview === 'string'
          ? event.userTextPreview
          : null;
      if (userText !== null && predicate(userText)) return userText;
    }
    await sleep(pollMs);
  }

  throw new Error(`Timed out waiting for fake Claude user text in ${logPath}`);
}
