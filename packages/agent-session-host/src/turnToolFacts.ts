import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import { SCM_COMMIT_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    isRecord, readHappierActionExecuteActionId, readHappierActionToolResultCandidates,
} from '@happier-dev/protocol/actions/happierActionToolResult';
import { isShellToolNameAlias } from '@happier-dev/protocol/tools/v2/aliases';
import type { AutomationSessionLifecyclePrAction } from '@happier-dev/protocol/automations/automationSessionLifecycle';

type PullRequestAction = AutomationSessionLifecyclePrAction;

export type PullRequestObservation = Readonly<{
    action: PullRequestAction;
    identity?: string;
}>;

function maskShellArguments(command: string): string {
    // Keep offsets so repeated runs can be compared using the original command and arguments.
    const withoutHereDocuments = command.replace(
        /<<-?\s*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?(?:\n\s*\2(?=\s|\)|$)|$)/g,
        (match: string, _quote: string, _delimiter: string, trailing: string) =>
            trailing.padStart(match.indexOf('\n'), ' ').padEnd(match.length, ' '));
    return withoutHereDocuments.replace(
        /(?<![^\s;&|])((?:[A-Za-z]:)?(?:[\w.-]*\\)+[\w.-]+\.(?:exe|cmd))(?=$|[\s;&|])|\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"/gi,
        (argument: string, windowsPath: string | undefined) => {
            if (windowsPath) return windowsPath;
            let masked = '\u0001';
            if (!argument.startsWith('\\')) {
                const value = argument.slice(1, -1);
                if (/^(?:[a-z]:)?(?:[-\w. ()]*[\\/])+[-\w. ()]+\.(?:exe|cmd)$/i.test(value)) {
                    masked = value.replace(/[ ()]/g, '\u0002');
                } else if (/^[-\w.:/+%=,@]+$/.test(value)) {
                    masked = value;
                } else if (/^[-\w .:/]+$/.test(value)) {
                    masked = '\u0002';
                }
            }
            return masked.padEnd(argument.length, '\u0000');
        });
}

type ShellCommandPart = Readonly<{
    source: string;
    words: readonly string[];
    followedBy: string | undefined;
}>;

function readShellCommandParts(command: string): ShellCommandPart[] {
    const source = command.trim();
    const shell = maskShellArguments(source).replace(/;\s*$/, match => ' '.repeat(match.length))
        .replace(/\d*[<>]&\d+/g, match => ' '.repeat(match.length))
        .replace(/(&&|\|&?)[ \t]*\r?\n\s*/g, (match: string, operator: string) => operator.padEnd(match.length, ' '));
    // A shell result cannot establish an outcome inside an alternative, background job or control block.
    if (/[(){}`]|\|\||(?<![<|&])&(?![>&])|(?:^|[\s;&|])#/.test(shell)) return [];
    const tokens = shell.split(/(&&|\|&?|[;\n]+)/);
    const parts: ShellCommandPart[] = [];
    let offset = 0;
    for (let index = 0; index < tokens.length; index += 2) {
        const token = tokens[index] ?? '';
        const followedBy = tokens[index + 1];
        const words = token.replace(/\u0000/g, '').trim().split(/\s+/).filter(Boolean);
        while (words[0] !== undefined && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
        if (words[0] && /^(?:if|case|for|while|until|select|function|exit|return|exec|set|source|eval|\.)$/.test(words[0])) return [];
        parts.push({ source: source.slice(offset, offset + token.length).trim().replace(/;$/, ''), words, followedBy });
        offset += token.length + (followedBy?.length ?? 0);
    }
    return parts;
}

/** A successful status proves the last command and any commands required by its && chain. */
function firstCommandWithOwnSuccess(parts: readonly ShellCommandPart[]): number {
    return parts.map(({ followedBy }) => followedBy !== undefined && followedBy !== '&&').lastIndexOf(true) + 1;
}

function isPlainShellMessage(line: string): boolean {
    return /^(?:echo|printf) (?:[-\w.:/+@,]+|\u0002)$/.test(line);
}

function readOutputOwner(
    parts: readonly ShellCommandPart[],
    prelude: RegExp,
    canFollow = isPlainShellMessage,
): number {
    const owner = parts.findIndex(({ words, followedBy }) => followedBy !== '&&' || !prelude.test(words.join(' ')));
    if (owner < 0) return -1;
    for (let index = owner + 1; index < parts.length; index += 1) {
        const line = parts[index]!.words.join(' ');
        const incoming = parts[index - 1]!.followedBy;
        if (incoming?.startsWith('|')) {
            // A tail filter without a file operand can only show this command's output.
            if (!/^tail(?: (?:-n )?-?\d+)?$/.test(line)) return -1;
        } else if (!canFollow(line)) {
            return -1;
        }
    }
    return owner;
}

function isHelp(words: readonly string[]): boolean {
    return words.some(word => word === '--help' || word === '-h');
}

function readPullRequestAddress(address: string | undefined): string | undefined {
    const match = /^https?:\/\/([\w.:-]+)(\/[^\s"'<>\\?#]+\/(?:pull|(?:-\/)?merge_requests)\/[1-9]\d*)\/?$/.exec(address ?? '');
    return match ? match[1]!.toLowerCase() + match[2] : undefined;
}

function readPullRequestCommand(words: readonly string[]): PullRequestObservation | null {
    if ((words[0] !== 'gh' && words[0] !== 'glab') || isHelp(words)) return null;
    let noun = 1;
    while (words[noun]?.startsWith('-')) {
        noun += words[noun] === '-R' || words[noun] === '--repo' ? 2 : 1;
    }
    if (words[noun] !== (words[0] === 'gh' ? 'pr' : 'mr')) return null;
    const flags = words.slice(noun + 2).map(word => word.split('=', 1)[0]);
    const identity = readPullRequestAddress(words[noun + 2]);
    switch (words[noun + 1]) {
        case 'create': return flags.includes('--dry-run') ? null : { action: 'opened' };
        case 'merge': return flags.includes('--auto') || flags.includes('--disable-auto') ? null : { action: 'merged', identity };
        case 'edit': case 'update': case 'ready': case 'close': case 'reopen': case 'update-branch': return { action: 'updated', identity };
        default: return null;
    }
}

/** An open or merge supersedes an edit only when both refer to the same PR. */
export function projectPullRequestFacts(observations: readonly PullRequestObservation[]) {
    const transitioned = new Set(observations.flatMap(({ action, identity }) =>
        action !== 'updated' && identity !== undefined ? [identity] : []));
    const actions = new Set(observations.flatMap(({ action, identity }) =>
        action === 'updated' && identity !== undefined && transitioned.has(identity) ? [] : [action]));
    const prAction = actions.has('merged') ? 'merged' : actions.has('opened') ? 'opened' : actions.has('updated') ? 'updated' : undefined;
    if (prAction === undefined) return {};
    const prActions = (['opened', 'merged', 'updated'] as const).filter(action => actions.has(action));
    return { prAction, ...(prActions.length > 1 ? { prActions } : {}) };
}

type PullRequestCallEvidence = Readonly<{
    onSuccess: readonly PullRequestObservation[];
    printedAddress?: Readonly<{ command: string; observation: PullRequestObservation }>;
}>;

/** Read the success evidence that this hosting tool or shell call can provide. */
export function readToolCallPullRequestEvidence(toolName: string, input: unknown): PullRequestCallEvidence | null {
    const tool = /(?:^|_)(create|merge|update)_pull_request$/.exec(toolName)?.[1];
    if (tool) return { onSuccess: [{ action: tool === 'create' ? 'opened' : tool === 'merge' ? 'merged' : 'updated' }] };
    const command = extractShellCommand(input);
    if (!command || !/\b(?:gh|glab)\b/.test(command)) return null;
    const parts = readShellCommandParts(command);
    const candidates = parts.map(({ words }) => readPullRequestCommand(words));
    const onSuccess = candidates.slice(firstCommandWithOwnSuccess(parts)).filter(candidate => candidate !== null);
    const prelude = /^(?:cd\s|git push(?:\s|$))/;
    let owner = readOutputOwner(parts, prelude);
    // A create command can print its new address before the next, chained merge fails.
    if (owner < 0 && candidates.at(-1)?.action === 'merged' && parts.at(-2)?.followedBy === '&&') {
        const beforeMerge = readOutputOwner(parts.slice(0, -1), prelude);
        if (beforeMerge === parts.length - 2 && candidates[beforeMerge]?.action === 'opened') owner = beforeMerge;
    }
    const observation = candidates[owner];
    const printedAddress = observation && (observation.action === 'opened' || onSuccess.includes(observation))
        ? { command, observation } : undefined;
    return onSuccess.length > 0 || printedAddress ? { onSuccess, printedAddress } : null;
}

function readToolExitCode(output: unknown): number | undefined {
    if (typeof output === 'object' && output !== null && 'exitCode' in output && typeof output.exitCode === 'number') {
        return output.exitCode;
    }
    return undefined;
}

function toolSucceeded(output: unknown, isError: boolean): boolean {
    const exitCode = readToolExitCode(output);
    return !isError && (exitCode === undefined || exitCode === 0);
}

function readToolStdout(output: unknown): string | undefined {
    const stdout = typeof output === 'object' && output !== null && 'stdout' in output ? output.stdout : output;
    return typeof stdout === 'string' ? stdout : undefined;
}

export function resolvePullRequestCallResult(
    { onSuccess, printedAddress }: PullRequestCallEvidence,
    output: unknown,
    isError: boolean,
): readonly PullRequestObservation[] {
    const observations = toolSucceeded(output, isError) ? onSuccess : [];
    if (!printedAddress) return observations;
    const { command, observation } = printedAddress;
    if (observation.action !== 'opened' && !observations.includes(observation)) return observations;
    const stdout = readToolStdout(output);
    if (stdout === undefined) return observations;
    const stderr = typeof output === 'object' && output !== null && 'stderr' in output ? output.stderr : undefined;
    // A refused create can print a previously opened PR.
    if (observation.action === 'opened' && (/\balready exists\b/i.test(stdout)
        || (typeof stderr === 'string' && /\balready exists\b/i.test(stderr)))) return observations;
    const identities = new Set(stdout.split(/\r?\n/).flatMap(line => {
        const address = line.trim();
        const identity = readPullRequestAddress(address);
        return identity && !command.includes(address) ? [identity] : [];
    }));
    if (identities.size !== 1) return observations;
    const [identity] = identities;
    if (observations.includes(observation)) {
        return observations.map(current => current === observation ? { ...current, identity: current.identity ?? identity } : current);
    }
    return [...observations, { ...observation, identity }];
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

const gitOptionsWithValue = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix']);

function isGitCommit(words: readonly string[]): boolean {
    if (words[0] !== 'git' || isHelp(words)) return false;
    const verb = afterOptions(words, 1, gitOptionsWithValue);
    if (words[verb] !== 'commit' || words.slice(1, verb).some(word =>
        /^(?:--version|--exec-path|--html-path|--man-path|--info-path|--list-cmds(?:=.*)?)$/.test(word))) return false;
    const separator = words.indexOf('--', verb + 1);
    const options = words.slice(verb + 1, separator === -1 ? undefined : separator);
    // These display modes imply --dry-run.
    return !options.some(option => /^(?:--dry(?:-run)?|--short|--long|--porcelain(?:=.*)?)$/.test(option));
}

type CommitCallEvidence = Readonly<
    | { kind: 'shell'; summaryCommand: string | undefined; hasOwnStatus: boolean }
    | { kind: 'action'; input: unknown }
>;

export function readToolCallCommitEvidence(toolName: string, input: unknown): CommitCallEvidence | null {
    if (readHappierActionExecuteActionId(toolName, input,
        (id): id is typeof SCM_COMMIT_CREATE_ACTION_ID_V1 => id === SCM_COMMIT_CREATE_ACTION_ID_V1)) {
        return { kind: 'action', input };
    }
    const command = isShellToolNameAlias(toolName) ? extractShellCommand(input) : null;
    if (!command || !/\bgit\b/.test(command)) return null;
    const parts = readShellCommandParts(command);
    const lastCommit = parts.map(({ words }) => isGitCommit(words)).lastIndexOf(true);
    if (lastCommit < 0) return null;
    const owner = readOutputOwner(parts, /^(?:cd\s|git add(?:\s|$))/, line =>
        isPlainShellMessage(line) || /^git (?:status(?:\s|$)|push(?:\s|$)|log -1 [\w./][\w./-]*$)/.test(line));
    return {
        kind: 'shell',
        summaryCommand: owner === lastCommit ? command : undefined,
        hasOwnStatus: lastCommit >= firstCommandWithOwnSuccess(parts),
    };
}

export function resolveCommitCallResult(evidence: CommitCallEvidence, output: unknown, isError: boolean): boolean {
    if (evidence.kind === 'action') {
        return toolSucceeded(output, isError) && readHappierActionToolResultCandidates(output, evidence.input).some(candidate =>
            isRecord(candidate) && candidate.ok === true && isRecord(candidate.result) && candidate.result.success === true);
    }
    if (evidence.hasOwnStatus && toolSucceeded(output, isError)) return true;
    if (evidence.summaryCommand === undefined) return false;
    const stdout = readToolStdout(output);
    if (stdout === undefined) return false;
    // A later command can mask the commit's exit status. Git's summary still identifies the completed commit.
    for (const [summary] of stdout.matchAll(/^\[(?:\S+|detached HEAD)(?: \(root-commit\))? [a-f0-9]{4,}\](?: [^\r\n]*)?$/gm)) {
        if (!evidence.summaryCommand.includes(summary.trimEnd())) return true;
    }
    return false;
}

function isTestRun(words: readonly string[]): boolean {
    if (isHelp(words) || words.includes('--version')) return false;
    let index = 0;
    while (index < words.length) {
        const word = words[index]!;
        const executable = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1);
        const windowsLauncher = /\.(?:exe|cmd)$/i.test(executable);
        const command = windowsLauncher ? executable.slice(0, -4).toLowerCase() : word;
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

        switch (windowsLauncher ? command : executable) {
            case 'node': {
                const flag = afterOptions(words, index + 1, nodeOptionsWithValue, '--test');
                return words[flag] === '--test' && words[flag - 1] !== '--';
            }
            case 'playwright':
                return words[index + 1] === 'test';
            case 'pytest': case 'vitest': case 'jest': case 'mocha': case 'rspec': case 'phpunit':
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
    invocationKey: string;
    status: 'runner' | 'success-only' | 'unrelated';
    output: 'runner' | 'runner-summary';
}>;

function canShareTestOutput(line: string): boolean {
    // Limit mixed output to routine setup and follow-up. Arbitrary commands can replay old runner summaries.
    return isPlainShellMessage(line)
        || /^cd\s|^git (?:status\b|diff --stat(?:\s|$))/.test(line)
        || /^(?:npm|pnpm|yarn|bun) (?:run )?(?:build|install|lint|typecheck)(?:\s|$)/.test(line);
}

const runnerSummary = new RegExp(String.raw`^[ \t]*(?:${[
    String.raw`Tests(?::[ \t]*|[ \t]{2,})(?<js>[^\r\n]+)`,
    String.raw`(?:=+[ \t]*)?(?<pytest>\d+ (?:failed|passed)(?:, \d+ \w+)* in \d+(?:\.\d+)?s)`,
    String.raw`(?:(?:# |\u2139 )pass (?<nodePassed>\d+)\r?\n[ \t]*)?(?:# |\u2139 )fail (?<nodeFailed>\d+)`,
    String.raw`test result: (?:ok|FAILED)\. (?<cargo>\d+ passed; \d+ failed; [^\r\n]+)`,
    String.raw`(?<goTest>--- (?:PASS|FAIL): \S+ \(\d+(?:\.\d+)?s\)|FAIL\t\S+[ \t]+\d+(?:\.\d+)?s)`,
    String.raw`(?<goPackage>ok[ \t]+\S+[ \t]+\d+(?:\.\d+)?s)`,
].join('|')})(?=[ \t=]*(?:\r?$|"))`, 'gm');

export function readTestRunCallEvidence(input: unknown): TestRunCallEvidence | null {
    const command = extractShellCommand(input);
    if (!command) return null;
    const parts = readShellCommandParts(command);
    const runners = parts.map(({ source, words }) =>
        // Go's verbose flag changes the output, while keeping the same set of tests.
        isTestRun(words) ? source.replace(/^(go\s+test)\s+-v(?=\s|$)/, '$1') : undefined);
    const runner = runners.reduce((last, key, index) => key === undefined ? last : index, -1);
    if (runner < 0) return null;
    const firstWithSuccess = firstCommandWithOwnSuccess(parts);
    const status = runner < firstWithSuccess ? 'unrelated'
        : runner === parts.length - 1 ? 'runner' : 'success-only';
    // In an all-test chain, even the runner that stopped the chain owns its output.
    const runnerChain = firstWithSuccess === 0 && runners.every(Boolean);
    const invocation = runners[runner]!;
    const prelude = parts.slice(0, runner);
    const directoryChanges = prelude.filter(({ words }) => words[0] === 'cd');
    const mixedChain = prelude.some((_, index) =>
        runners[index] !== undefined && (directoryChanges.length > 0 || runners[index] !== invocation));
    // Match mixed chains exactly. For single-scope runs, put the directory identity before the invocation
    // so comparing invocation prefixes cannot cross directories.
    const invocationKey = mixedChain ? `${JSON.stringify(command)}\u0000`
        : `${JSON.stringify(directoryChanges.map(({ source, followedBy }) => [source, followedBy]))}\u0000${invocation}`;
    const ownsOutput = runnerChain || runner === readOutputOwner(parts, /^cd\s/);
    // Other commands can share the runner's output on either side. Generic
    // diagnostics could be theirs, so only a runner summary counts there.
    const output = ownsOutput ? 'runner'
        : prelude.every(({ words, followedBy }, index) =>
            !followedBy?.startsWith('|') && (runners[index] === invocation || canShareTestOutput(words.join(' '))))
            && readOutputOwner(parts.slice(runner), /^$/, canShareTestOutput) === 0
            ? 'runner-summary' : undefined;
    return output ? { command, invocationKey, status, output } : null;
}

/** Reports the runner's failure or success. An ambiguous result leaves the previous fact alone. */
export function resolveTestRunCallResult(
    { command, output: outputEvidence, status }: TestRunCallEvidence,
    output: unknown,
    isError: boolean,
    retryingFailure: boolean,
): boolean | undefined {
    const exitCode = readToolExitCode(output);
    const failed = isError || (exitCode !== undefined && exitCode !== 0);
    // Not every Agent reports how a command ended.
    const passed = !isError && exitCode === 0;
    const text = (typeof output === 'string' ? output : (JSON.stringify(output) ?? '')
        .replace(/\\[nr]|":"/g, '\n').replace(/\\t/g, '\t').replace(/\\u001b/gi, '\u001b'))
        .replace(/\u001b\[[\d;]*m/g, '')
        .replace(/[^\r\n]+/g, line => {
            const printed = line.replace(/^[\s"{}]+|[\s"{},]+$/g, '');
            return printed && command.includes(printed) ? '' : line;
        });
    // Prefer the last runner summary to failure-shaped text earlier in the output.
    const summaries = text.matchAll(runnerSummary);
    let reportedFailure: boolean | 'empty' | undefined;
    for (const { groups } of summaries) {
        const counts = groups?.js ?? groups?.pytest ?? groups?.cargo;
        if (counts && /\b[1-9]\d* (?:failed|passed)\b/.test(counts)) {
            // Cargo can continue to report more suites after one failed.
            reportedFailure = /\b[1-9]\d* failed\b/.test(counts)
                || (groups?.cargo !== undefined && reportedFailure === true);
        } else if (groups?.nodeFailed !== undefined) {
            reportedFailure = Number(groups.nodeFailed) > 0 ? true
                : Number(groups.nodePassed) > 0 ? false : 'empty';
        } else if (groups?.goTest !== undefined) {
            // Go can report a failed package before another package passes.
            reportedFailure = reportedFailure === true || !groups.goTest.startsWith('--- PASS:');
        } else if (groups?.goPackage !== undefined && reportedFailure === undefined && retryingFailure) {
            // Non-verbose Go reports only a package result, which listing can also print.
            reportedFailure = false;
        }
    }
    if (reportedFailure === 'empty') return undefined;
    if (reportedFailure !== undefined) {
        // A later command in an && chain can fail after tests passed.
        if (reportedFailure ? passed && status !== 'unrelated' : failed && status === 'runner') return undefined;
        return reportedFailure;
    }
    // Other runners word their summary differently. Their text only counts while the status doesn't say they passed.
    if (outputEvidence === 'runner' && !(status !== 'unrelated' && passed)
        && (/\b[1-9]\d*\s+(?:tests?\s+)?(?:failed|failing|failures?)\b(?=\s*(?:[,;|("]|in\b|$))/im.test(text)
            || /\bfail(?:ed|ures):\s*[1-9]/i.test(text)
            || /^[^\w\n]*(?:fail [1-9]\d*|failing tests:)$/m.test(text))) return true;
    // A run covering a failed command can pass without reporting a summary.
    if (passed && status !== 'unrelated' && retryingFailure) return false;
    if (failed || outputEvidence !== 'runner') return undefined;
    return /\b[1-9]\d*\s+(?:tests?\s+)?passed\b(?=\s*(?:[,;|("]|in\b|$))/im.test(text)
        ? false : undefined;
}
