import { stat } from 'node:fs/promises';
import type { ExecService, ResolvedSystemTool } from '@happier-dev/plugin-sdk/exec';
const CLAUDE_CLI_HELP_COMMAND_ARGS = ['--help'] as const;
/**
 * Claude Code accepts `--system-prompt-snapshot` and `--append-system-prompt-file` but omits both
 * from `--help` (observed on 2.1.318 and 2.1.325), so their support is read from argument parsing.
 * Each probe stops at a parse error and never starts a Claude session: an invalid snapshot choice is
 * rejected before `--version` runs, a Claude without the flag prints its version, and a missing file
 * argument (or an unknown option) is rejected before startup.
 */
const CLAUDE_CLI_SNAPSHOT_FLAG_PROBE_ARGS = ['--system-prompt-snapshot', 'happier-probe', '--version'] as const;
const CLAUDE_CLI_SNAPSHOT_FLAG_ACCEPTED = /--system-prompt-snapshot <on\|off>'? argument '?happier-probe'? is invalid/i;
const CLAUDE_CLI_INSTRUCTIONS_FILE_FLAG_PROBE_ARGS = ['--append-system-prompt-file'] as const;
const CLAUDE_CLI_INSTRUCTIONS_FILE_FLAG_ACCEPTED = /--append-system-prompt-file <[^>]+>'? argument missing/i;
const MIN_PREFLIGHT_MODELS_TIMEOUT_MS = 250;
const PREFLIGHT_OUTPUT_MAX_BYTES = 256 * 1024;

type ClaudeInstalledSupport = Readonly<{
    supportsEffort: boolean | null; // null means the probe obtained no answer.
    supportsSystemPromptSnapshotOff: boolean;
    supportsStartupInstructions: boolean;
}>;
const UNANSWERED_CLAUDE_INSTALLED_SUPPORT: ClaudeInstalledSupport = {
    supportsEffort: null,
    supportsSystemPromptSnapshotOff: false,
    supportsStartupInstructions: false,
};
/**
 * The answer is a property of the installed binary: it is held per executable path until the
 * binary's stat identity changes (an update or replacement). A failed probe is not held.
 */
const claudeInstalledSupportByExecutablePath = new Map<string, Readonly<{ binary: string; support: ClaudeInstalledSupport }>>();
const claudeInstalledSupportProbesInFlight = new Map<string, Promise<ClaudeInstalledSupport>>();

type ClaudeInstalledParseProbes = Readonly<{
    snapshotFlagAccepted: boolean;
    instructionsFileFlagAccepted: boolean;
}>;

function readClaudeInstalledSupport(
    helpText: string,
    parsed: ClaudeInstalledParseProbes,
): ClaudeInstalledSupport {
    const supportsSystemPromptSnapshotOff = /\B--system-prompt-snapshot\s+<on\|off>/i.test(helpText)
        || parsed.snapshotFlagAccepted;
    return {
        supportsEffort: /\B--effort\b/i.test(helpText),
        supportsSystemPromptSnapshotOff,
        supportsStartupInstructions: supportsSystemPromptSnapshotOff
            && (/\B--append-system-prompt-file\b/i.test(helpText) || parsed.instructionsFileFlagAccepted),
    };
}

function buildClaudePreflightEnv(
    env: Readonly<Record<string, string | undefined>> | undefined,
): Readonly<Record<string, string>> {
    const output: Record<string, string> = {};
    for (const [key, value] of Object.entries(env ?? {})) {
        if (typeof value === 'string') output[key] = value;
    }
    output.CI = '1';
    return output;
}

type ClaudeCliProbeParams = Readonly<{
    exec: ExecService;
    executable: ResolvedSystemTool['executable'];
    timeoutMs: number;
    env?: Readonly<Record<string, string | undefined>>;
}>;

/** Runs one Claude CLI probe; `null` means the process did not exit on its own (timeout, signal, spawn failure). */
async function runClaudeCliProbe(
    params: ClaudeCliProbeParams,
    args: readonly string[],
): Promise<Readonly<{ exitCode: number | null; stdout: string; stderr: string }> | null> {
    try {
        const result = await params.exec.run({
            executable: params.executable,
            args: [...args],
            cwd: { root: 'workspace', relativePath: '' },
            env: buildClaudePreflightEnv(params.env),
            maxStderrBytes: PREFLIGHT_OUTPUT_MAX_BYTES,
            maxStdoutBytes: PREFLIGHT_OUTPUT_MAX_BYTES,
            timeoutMs: Math.max(MIN_PREFLIGHT_MODELS_TIMEOUT_MS, params.timeoutMs),
        });
        if (result.termination.requestedBy.kind !== 'none' || result.termination.observed.kind !== 'exit') return null;
        const decoder = new TextDecoder();
        return {
            exitCode: result.termination.observed.exitCode,
            stdout: decoder.decode(result.stdout),
            stderr: decoder.decode(result.stderr),
        };
    } catch {
        return null;
    }
}

async function runClaudeFlagParseProbe(
    params: ClaudeCliProbeParams,
    args: readonly string[],
    accepted: RegExp,
): Promise<boolean | null> {
    const outcome = await runClaudeCliProbe(params, args);
    if (!outcome) return null;
    return outcome.exitCode !== 0 && accepted.test(`${outcome.stderr}\n${outcome.stdout}`);
}

async function runClaudeHelpProbe(
    params: ClaudeCliProbeParams,
): Promise<Readonly<{ support: ClaudeInstalledSupport; probeFailed: boolean }>> {
    const [help, snapshotFlagAccepted, instructionsFileFlagAccepted] = await Promise.all([
        runClaudeCliProbe(params, CLAUDE_CLI_HELP_COMMAND_ARGS),
        runClaudeFlagParseProbe(params, CLAUDE_CLI_SNAPSHOT_FLAG_PROBE_ARGS, CLAUDE_CLI_SNAPSHOT_FLAG_ACCEPTED),
        runClaudeFlagParseProbe(params, CLAUDE_CLI_INSTRUCTIONS_FILE_FLAG_PROBE_ARGS, CLAUDE_CLI_INSTRUCTIONS_FILE_FLAG_ACCEPTED),
    ]);
    if (!help || help.exitCode !== 0) {
        return { support: UNANSWERED_CLAUDE_INSTALLED_SUPPORT, probeFailed: true };
    }
    const helpText = help.stdout.trim() ? help.stdout : help.stderr;
    return {
        support: readClaudeInstalledSupport(helpText, {
            snapshotFlagAccepted: snapshotFlagAccepted === true,
            instructionsFileFlagAccepted: instructionsFileFlagAccepted === true,
        }),
        // An interrupted parse probe is not evidence of absence, so its answer is not held.
        probeFailed: snapshotFlagAccepted === null || instructionsFileFlagAccepted === null,
    };
}

/**
 * Resolve launch-control support from the installed Claude CLI's help output and argument parsing.
 *
 * Every Claude session and execution-run open needs this fact before it can launch, so the
 * probe spawns are held per installed binary (path + stat identity: the only input that can
 * change the answer; `cwd` reaches it through resolution) and de-duplicated while in flight.
 * The in-flight half is load-bearing: a fan-out that opens N Claude runs at once would otherwise
 * have every caller pay the whole spawn before the first one could populate the cache.
 */
export async function probeClaudeInstalledSupportRaw(params: Readonly<{
    exec: ExecService;
    cwd: string;
    timeoutMs: number;
    env?: Readonly<Record<string, string | undefined>>;
}>): Promise<ClaudeInstalledSupport> {
    let resolved: ResolvedSystemTool;
    try {
        resolved = await params.exec.systemTools.resolve({
            toolId: 'claude-cli',
            purpose: 'Probe Claude launch-control support',
            cwd: params.cwd,
        });
    } catch {
        return UNANSWERED_CLAUDE_INSTALLED_SUPPORT;
    }

    const executablePath = resolved.executablePath;
    const binary = await stat(executablePath)
        .then((file) => `${file.size}:${file.mtimeMs}:${file.ino}`)
        .catch(() => null);
    const held = claudeInstalledSupportByExecutablePath.get(executablePath);
    if (binary !== null && held?.binary === binary) return held.support;

    const inFlight = claudeInstalledSupportProbesInFlight.get(executablePath);
    if (inFlight) return await inFlight;

    const pending = (async () => {
        try {
            const outcome = await runClaudeHelpProbe({
                exec: params.exec,
                executable: resolved.executable,
                timeoutMs: params.timeoutMs,
                ...(params.env ? { env: params.env } : {}),
            });
            if (binary !== null && !outcome.probeFailed) {
                claudeInstalledSupportByExecutablePath.set(executablePath, { binary, support: outcome.support });
            } else {
                claudeInstalledSupportByExecutablePath.delete(executablePath);
            }
            return outcome.support;
        } finally {
            claudeInstalledSupportProbesInFlight.delete(executablePath);
        }
    })();
    claudeInstalledSupportProbesInFlight.set(executablePath, pending);
    return await pending;
}

export async function probeClaudeSupportsEffortRaw(
    params: Parameters<typeof probeClaudeInstalledSupportRaw>[0],
): Promise<boolean | null> {
    return (await probeClaudeInstalledSupportRaw(params)).supportsEffort;
}

export async function probeClaudeSupportsSystemPromptSnapshotOffRaw(
    params: Parameters<typeof probeClaudeInstalledSupportRaw>[0],
): Promise<boolean> {
    return (await probeClaudeInstalledSupportRaw(params)).supportsSystemPromptSnapshotOff;
}

export async function probeClaudeSupportsStartupInstructionsRaw(
    params: Parameters<typeof probeClaudeInstalledSupportRaw>[0],
): Promise<boolean> {
    return (await probeClaudeInstalledSupportRaw(params)).supportsStartupInstructions;
}
