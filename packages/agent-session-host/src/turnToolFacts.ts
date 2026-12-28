import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import type { AutomationSessionLifecyclePrAction } from '@happier-dev/protocol/automations/automationSessionLifecycle';

export type PullRequestAction = AutomationSessionLifecyclePrAction;

function maskShellArguments(command: string): string {
    const withoutHereDocuments = command.replace(
        /<<-?\s*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?(?:\n\s*\2(?=\s|\)|$)|$)/g, '$3');
    return withoutHereDocuments.replace(/\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, argument => {
        if (argument.startsWith('\\')) return '\u0001';
        const value = argument.slice(1, -1);
        if (/^[-\w.:/+%=,@]+$/.test(value)) return value;
        return /^[-\w .:/]+$/.test(value) ? '\u0002' : '\u0001';
    });
}

type ShellCommandPart = Readonly<{ words: readonly string[]; followedBy: string | undefined }>;

function readShellCommandParts(command: string): ShellCommandPart[] {
    const shell = maskShellArguments(command).trim().replace(/;\s*$/, '').replace(/\d*[<>]&\d+/g, ' ')
        .replace(/(&&|\|&?)[ \t]*\r?\n\s*/g, '$1 ');
    // A shell result cannot establish an outcome inside an alternative, background job or control block.
    if (/[(){}`]|\|\||(?<![<|&])&(?![>&])|(?:^|[\s;&|])#/.test(shell)) return [];
    const tokens = shell.split(/(&&|\|&?|[;\n]+)/);
    const parts: ShellCommandPart[] = [];
    for (let index = 0; index < tokens.length; index += 2) {
        const words = (tokens[index] ?? '').trim().split(/\s+/).filter(Boolean);
        while (words[0] !== undefined && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
        if (words[0] && /^(?:if|case|for|while|until|select|function|exit|return|exec|set|source|eval|\.)$/.test(words[0])) return [];
        parts.push({ words, followedBy: tokens[index + 1] });
    }
    return parts;
}

/** A successful status proves the last command and any commands required by its && chain. */
function firstCommandWithOwnSuccess(parts: readonly ShellCommandPart[]): number {
    return parts.map(({ followedBy }) => followedBy !== undefined && followedBy !== '&&').lastIndexOf(true) + 1;
}

function readOutputOwner(parts: readonly ShellCommandPart[], prelude: RegExp): number {
    const owner = parts.findIndex(({ words, followedBy }) => followedBy !== '&&' || !prelude.test(words.join(' ')));
    if (owner < 0) return -1;
    for (let index = owner + 1; index < parts.length; index += 1) {
        const line = parts[index]!.words.join(' ');
        const incoming = parts[index - 1]!.followedBy;
        if (incoming?.startsWith('|')) {
            // A tail filter without a file operand can only show this command's output.
            if (!/^tail(?: (?:-n )?-?\d+)?$/.test(line)) return -1;
        } else if (!/^(?:echo|printf) (?:[-\w.:/+@,]+|\u0002)$/.test(line)) {
            return -1;
        }
    }
    return owner;
}

function isHelp(words: readonly string[]): boolean {
    return words.some(word => word === '--help' || word === '-h');
}

function readPullRequestCommand(words: readonly string[]): PullRequestAction | null {
    if ((words[0] !== 'gh' && words[0] !== 'glab') || isHelp(words)) return null;
    let noun = 1;
    while (words[noun]?.startsWith('-')) {
        noun += words[noun] === '-R' || words[noun] === '--repo' ? 2 : 1;
    }
    if (words[noun] !== (words[0] === 'gh' ? 'pr' : 'mr')) return null;
    const flags = words.slice(noun + 2).map(word => word.split('=', 1)[0]);
    switch (words[noun + 1]) {
        case 'create': return flags.includes('--dry-run') ? null : 'opened';
        case 'merge': return flags.includes('--auto') || flags.includes('--disable-auto') ? null : 'merged';
        case 'edit': case 'update': case 'ready': case 'close': case 'reopen': case 'update-branch': return 'updated';
        default: return null;
    }
}

/** Editing a PR after opening or merging it keeps the more specific transition. */
export function projectPullRequestFacts(actions: ReadonlySet<PullRequestAction>) {
    if (actions.has('merged')) {
        return {
            prAction: 'merged' as const,
            ...(actions.has('opened') ? { prActions: ['opened', 'merged'] satisfies PullRequestAction[] } : {}),
        };
    }
    if (actions.has('opened')) return { prAction: 'opened' as const };
    if (actions.has('updated')) return { prAction: 'updated' as const };
    return {};
}

type PullRequestCallEvidence = Readonly<{
    actions: readonly PullRequestAction[];
    /** The command, when only a printed address can show that it opened a pull request. */
    openedWithHiddenResult?: string;
}>;

/** Read the success evidence that this hosting tool or shell call can provide. */
export function readToolCallPullRequestEvidence(toolName: string, input: unknown): PullRequestCallEvidence | null {
    const tool = /(?:^|_)(create|merge|update)_pull_request$/.exec(toolName)?.[1];
    if (tool) return { actions: [tool === 'create' ? 'opened' : tool === 'merge' ? 'merged' : 'updated'] };
    const command = extractShellCommand(input);
    if (!command || !/\b(?:gh|glab)\b/.test(command)) return null;
    const parts = readShellCommandParts(command);
    const firstWithSuccess = firstCommandWithOwnSuccess(parts);
    const outputOwner = readOutputOwner(parts, /^(?:cd\s|git push(?:\s|$))/);
    const actions: PullRequestAction[] = [];
    let openedWithHiddenResult = false;
    for (const [index, { words }] of parts.entries()) {
        const candidate = readPullRequestCommand(words);
        if (!candidate) continue;
        if (index >= firstWithSuccess) actions.push(candidate);
        else if (index === outputOwner && candidate === 'opened') openedWithHiddenResult = true;
    }
    return actions.length > 0 || openedWithHiddenResult ? { actions, ...(openedWithHiddenResult ? { openedWithHiddenResult: command } : {}) } : null;
}

export function resolvePullRequestCallResult(
    evidence: PullRequestCallEvidence,
    output: unknown,
): readonly PullRequestAction[] {
    const command = evidence.openedWithHiddenResult;
    if (command === undefined) return evidence.actions;
    const stdout = typeof output === 'object' && output !== null && 'stdout' in output ? output.stdout : output;
    if (typeof stdout !== 'string') return evidence.actions;
    // A refusal can print the previous address. A push can mention an address in its diagnostics.
    if (/\balready exists\b/i.test(typeof output === 'string' ? output : JSON.stringify(output) ?? '')) return evidence.actions;
    const addresses = stdout.match(/^[ \t]*https?:\/\/[^\s"'<>\\]+\/(?:pull|(?:-\/)?merge_requests)\/[1-9]\d*[ \t]*\r?$/gm);
    return addresses?.some(address => !command.includes(address.trim()))
        ? [...evidence.actions, 'opened']
        : evidence.actions;
}

const launcherOptionsWithValue = new Set([
    '--dir', '--prefix', '--filter', '--filter-prod', '--cwd', '--package', '--workspace', '--config',
    '--directory', '--project', '--gemfile', '--with', '--with-editable', '--with-requirements',
    '--group', '--extra', '--python', '--index', '--default-index', '--env-file',
    '--cache', '--userconfig', '--registry', '--from', '-C', '-F', '-p', '-w', '-c',
]);
const envOptionsWithValue = new Set(['-u', '--unset', '-C', '--chdir']);
const timeOptionsWithValue = new Set(['-f', '--format', '-o', '--output']);
const timeoutOptionsWithValue = new Set(['-k', '--kill-after', '-s', '--signal']);
const pythonOptionsWithValue = new Set(['-W', '-X', '--check-hash-based-pycs']);
const nodeOptionsWithValue = new Set([
    '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions',
]);
const dependencyCommands = new Set(['add', 'install', 'i', 'remove', 'view', 'why']);

function afterOptions(
    words: readonly string[], index: number, withValue: ReadonlySet<string>, stopAt?: string,
): number {
    while (words[index]?.startsWith('-') && words[index] !== stopAt) {
        const option = words[index]!;
        if (option === '--') return index + 1;
        index += withValue.has(option) ? 2 : 1;
    }
    return index;
}

function isTestRun(words: readonly string[]): boolean {
    if (isHelp(words) || words.includes('--version')) return false;
    let index = 0;
    while (index < words.length) {
        const command = words[index]!;
        switch (command) {
            case 'env': case 'cross-env':
                index = command === 'env' ? afterOptions(words, index + 1, envOptionsWithValue) : index + 1;
                while (/^[A-Za-z_]\w*=/.test(words[index] ?? '')) index++;
                continue;
            case 'time':
                index = afterOptions(words, index + 1, timeOptionsWithValue);
                continue;
            case 'timeout':
                index = afterOptions(words, index + 1, timeoutOptionsWithValue) + 1;
                continue;
            case 'python': case 'python3':
                index = afterOptions(words, index + 1, pythonOptionsWithValue, '-m');
                if (words[index] === '-m') index++;
                continue;
            case 'npm': case 'pnpm': case 'yarn': case 'bun': {
                index = afterOptions(words, index + 1, launcherOptionsWithValue);
                if (command === 'yarn' && words[index] === 'workspace') index += 2;
                if (command === 'yarn' && words[index] === 'workspaces' && words[index + 1] === 'foreach') {
                    index = afterOptions(words, index + 2, launcherOptionsWithValue);
                }
                if (command === 'pnpm' && words[index] === 'recursive') index++;
                const subcommand = words[index] ?? '';
                if (dependencyCommands.has(subcommand)) return false;
                if (subcommand === 'exec'
                    || (subcommand === 'x' && (command === 'npm' || command === 'bun'))
                    || (subcommand === 'dlx' && (command === 'pnpm' || command === 'yarn'))) {
                    index = afterOptions(words, index + 1, launcherOptionsWithValue);
                    continue;
                }
                if (subcommand === 'run' || subcommand === 'run-script') {
                    index = afterOptions(words, index + 1, launcherOptionsWithValue);
                }
                if (/^test(?::\S+)?$/.test(words[index] ?? '')) return true;
                if (command === 'npm' && subcommand !== 'run' && subcommand !== 'run-script') return false;
                continue;
            }
            case 'npx': case 'bunx':
                index = afterOptions(words, index + 1, launcherOptionsWithValue);
                continue;
            case 'uv': case 'poetry': case 'bundle': {
                index = afterOptions(words, index + 1, launcherOptionsWithValue);
                if (command === 'uv' && words[index] === 'tool') index++;
                if (words[index] !== (command === 'bundle' ? 'exec' : 'run')) return false;
                index = afterOptions(words, index + 1, launcherOptionsWithValue);
                continue;
            }
        }

        const executable = command.slice(Math.max(command.lastIndexOf('/'), command.lastIndexOf('\\')) + 1);
        switch (executable) {
            case 'node': {
                const flag = afterOptions(words, index + 1, nodeOptionsWithValue, '--test');
                return words[flag] === '--test' && words[flag - 1] !== '--';
            }
            case 'pytest':
                return !words.slice(index + 1).some(word =>
                    /^--(?:collect-only|collectonly|co|fixtures|fixtures-per-test)$/.test(word));
            case 'vitest':
                return words[afterOptions(words, index + 1, launcherOptionsWithValue)] !== 'list';
            case 'playwright':
                return words[index + 1] === 'test' && !words.includes('--list');
            case 'jest':
                return !words.some(word => /^--list(?:Tests|-tests)(?:=|$)/.test(word));
            case 'mocha': case 'rspec': case 'phpunit':
                return true;
            // These take a list of targets, so a test target can follow others.
            case 'make': case 'rake': case 'mvn': case 'mvnw': case 'gradle': case 'gradlew':
                return words.slice(index + 1).some(word => /^test(?::\S+)?$/.test(word));
            case 'deno': case 'go': case 'cargo': case 'dotnet': case 'swift': case 'mix':
            case 'rails': case 'composer':
                return /^test(?::\S+)?$/.test(words[afterOptions(words, index + 1, launcherOptionsWithValue)] ?? '');
            default:
                return false;
        }
    }
    return false;
}

type TestRunCallEvidence = Readonly<{
    command: string;
    hasRunnerStatus: boolean;
    output: 'none' | 'runner' | 'runner-summary';
}>;

export function readTestRunCallEvidence(input: unknown): TestRunCallEvidence | null {
    const command = extractShellCommand(input);
    if (!command) return null;
    const parts = readShellCommandParts(command);
    const runners = parts.map(({ words }) => isTestRun(words));
    const runner = runners.lastIndexOf(true);
    if (runner < 0) return null;
    const hasRunnerStatus = runner >= firstCommandWithOwnSuccess(parts);
    const build = /^pnpm build(?:\s|$)/;
    const outputOwner = readOutputOwner(parts, /^(?:cd\s|pnpm build(?:\s|$))/);
    const hasBuildOutput = parts.slice(0, runner).some(({ words }) => build.test(words.join(' ')));
    // In a chain made entirely of test runs, the output belongs to the runners
    // that executed, including the first one that stopped the chain.
    const runnerChain = firstCommandWithOwnSuccess(parts) === 0 && runners.every(Boolean);
    const output = runnerChain || runner === outputOwner
        ? hasBuildOutput ? 'runner-summary' : 'runner'
        : 'none';
    return hasRunnerStatus || output !== 'none' ? { command, hasRunnerStatus, output } : null;
}

/** Reports the runner's failure or success. An ambiguous result leaves the previous fact alone. */
export function resolveTestRunCallResult(
    { command, output: outputEvidence, hasRunnerStatus }: TestRunCallEvidence,
    output: unknown,
    isError: boolean,
): boolean | undefined {
    const exitCode = typeof output === 'object' && output !== null && 'exitCode' in output
        ? output.exitCode : undefined;
    const failed = isError || (typeof exitCode === 'number' && exitCode !== 0);
    // Not every Agent reports how a command ended.
    const passed = !isError && exitCode === 0;
    if (outputEvidence === 'none') return hasRunnerStatus && !failed ? false : undefined;
    const text = (typeof output === 'string' ? output : (JSON.stringify(output) ?? '').replace(/\\[nrt]|":"/g, '\n').replace(/\\u001b/gi, '\u001b'))
        .replace(/\u001b\[[\d;]*m/g, '')
        .replace(/[^\r\n]+/g, line => {
            const printed = line.replace(/^[\s"{}]+|[\s"{},]+$/g, '');
            return printed && command.includes(printed) ? '' : line;
        });
    // Prefer the last runner summary to failure-shaped text earlier in the output.
    const summaries = text.matchAll(
        /^[ \t]*(?:Tests(?::[ \t]*|[ \t]{2,})(?<js>[^\r\n]+)|(?:=+[ \t]*)?(?<pytest>\d+ (?:failed|passed)(?:, \d+ \w+)* in \d+(?:\.\d+)?s)|(?:# |\u2139 )fail (?<node>\d+))(?=[ \t=]*(?:\r?$|"))/gm,
    );
    let reportedFailure: boolean | undefined;
    for (const { groups } of summaries) {
        const counts = groups?.js ?? groups?.pytest;
        if (counts && /\b[1-9]\d* (?:failed|passed)\b/.test(counts)) {
            reportedFailure = /\b[1-9]\d* failed\b/.test(counts);
        } else if (groups?.node !== undefined) {
            reportedFailure = Number(groups.node) > 0;
        }
    }
    if (reportedFailure !== undefined) {
        return hasRunnerStatus && (reportedFailure ? passed : failed) ? undefined : reportedFailure;
    }
    // Other runners word their summary differently. Their text only counts while the status doesn't say they passed.
    if (outputEvidence === 'runner' && !(hasRunnerStatus && passed)
        && (/\b[1-9]\d*\s+(?:tests?\s+)?(?:failed|failing|failures?)\b(?=\s*(?:[,;|("]|in\b|$))/im.test(text)
            || /\bfail(?:ed|ures):\s*[1-9]/i.test(text)
            || /^[^\w\n]*(?:--- FAIL: |FAIL\t)/m.test(text)
            || /^[^\w\n]*(?:fail [1-9]\d*|failing tests:)$/m.test(text))) return true;
    if (failed) return undefined;
    return hasRunnerStatus || (outputEvidence === 'runner'
        && /\b[1-9]\d*\s+(?:tests?\s+)?passed\b(?=\s*(?:[,;|("]|in\b|$))/im.test(text)) ? false : undefined;
}
