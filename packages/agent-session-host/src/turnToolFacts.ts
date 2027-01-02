import { posix } from 'node:path';

import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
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

function isSequentialShellSeparator(operator: string | undefined): boolean {
    return operator !== undefined && /^[;\n]+$/.test(operator);
}

function readShellOptionPrelude(source: string): boolean | undefined {
    const [command, ...options] = source.split(/[ \t]+/);
    if (command !== 'set' || options.length === 0) return undefined;
    let exitOnError = false;
    for (let index = 0; index < options.length; index += 1) {
        const match = /^([-+])([abefhkmpruvxBCEHP]*)(o?)$/.exec(options[index]!);
        if (!match || (!match[2] && !match[3])) return undefined;
        const named = match[3] ? options[++index] : undefined;
        if (match[3] && !/^(?:allexport|braceexpand|errexit|errtrace|functrace|hashall|monitor|noclobber|noglob|nounset|physical|pipefail|verbose|xtrace)$/.test(named ?? '')) {
            return undefined;
        }
        if (match[2]?.includes('e') || named === 'errexit') exitOnError = match[1] === '-';
    }
    return exitOnError;
}

function readShellCommandParts(command: string): { parts: ShellCommandPart[]; exitOnError: boolean } | null {
    const source = command.trim();
    const shell = maskShellArguments(source).replace(/;\s*$/, match => ' '.repeat(match.length))
        .replace(/\d*[<>]&\d+/g, match => ' '.repeat(match.length))
        .replace(/(&&|\|&?)[ \t]*\r?\n\s*/g, (match: string, operator: string) => operator.padEnd(match.length, ' '));
    // A shell result cannot establish an outcome inside an alternative, background job or control block.
    if (/[(){}`]|\|\||(?<![<|&])&(?![>&])|(?:^|[\s;&|])#/.test(shell)) return null;
    const tokens = shell.split(/(&&|\|&?|[;\n]+)/);
    const parts: ShellCommandPart[] = [];
    let offset = 0;
    let exitOnError = false;
    for (let index = 0; index < tokens.length; index += 2) {
        const token = tokens[index] ?? '';
        const followedBy = tokens[index + 1];
        const words = token.replace(/\u0000/g, '').trim().split(/\s+/).filter(Boolean);
        const partSource = source.slice(offset, offset + token.length).trim().replace(/;$/, '');
        offset += token.length + (followedBy?.length ?? 0);
        if (index === 0 && words[0] === 'set' && (followedBy === '&&' || isSequentialShellSeparator(followedBy))) {
            const prelude = readShellOptionPrelude(partSource);
            if (prelude !== undefined) {
                exitOnError = prelude;
                continue;
            }
        }
        while (words[0] !== undefined && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
        if (words[0] && /^(?:if|case|for|while|until|select|function|exit|return|exec|set|source|eval|\.)$/.test(words[0])) return null;
        parts.push({ source: partSource, words, followedBy });
    }
    return { parts, exitOnError };
}

/** A successful status proves the last && chain, plus preceding simple commands under errexit. */
function firstCommandWithOwnSuccess(parts: readonly ShellCommandPart[], exitOnError: boolean): number {
    let first = 0;
    let compound = false;
    for (const [index, { followedBy }] of parts.entries()) {
        if (followedBy === '&&' || followedBy?.startsWith('|')) compound = true;
        if (followedBy?.startsWith('|')) first = index + 1;
        if (isSequentialShellSeparator(followedBy)) {
            // An earlier && operand can fail without exiting. A pipeline can mask a member's status.
            if (!exitOnError || compound) first = index + 1;
            compound = false;
        }
    }
    return first;
}

function isPlainShellMessage(line: string): boolean {
    return /^(?:echo|printf) (?:[-\w.:/+@,]+|\u0002)$/.test(line);
}

const shellOutputTail = /^tail(?: (?:-n )?-?\d+)?$/;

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
            if (!shellOutputTail.test(line)) return -1;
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

function readShellExecutable(word: string | undefined): string | undefined {
    if (!word) return undefined;
    const executable = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1);
    return /\.(?:exe|cmd)$/i.test(executable) ? executable.slice(0, -4).toLowerCase() : word;
}

function readPullRequestCommand(words: readonly string[]): PullRequestObservation | null {
    const executable = readShellExecutable(words[0]);
    if ((executable !== 'gh' && executable !== 'glab') || isHelp(words)) return null;
    let noun = 1;
    while (words[noun]?.startsWith('-')) {
        noun += words[noun] === '-R' || words[noun] === '--repo' ? 2 : 1;
    }
    if (words[noun] !== (executable === 'gh' ? 'pr' : 'mr')) return null;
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
    if (!command || !/\b(?:gh|glab)\b/i.test(command)) return null;
    const parsed = readShellCommandParts(command);
    if (!parsed) return null;
    const { parts, exitOnError } = parsed;
    const candidates = parts.map(({ words }) => readPullRequestCommand(words));
    const onSuccess = candidates.slice(firstCommandWithOwnSuccess(parts, exitOnError)).filter(candidate => candidate !== null);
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

function readPackageCommand(words: readonly string[], launcherIndex: number, launcher: string) {
    let index = afterOptions(words, launcherIndex + 1, launcherOptionsWithValue);
    if (launcher === 'npx' || launcher === 'bunx') return { index, exec: true };
    if (launcher === 'yarn' && words[index] === 'workspace') index += 2;
    if (launcher === 'yarn' && words[index] === 'workspaces' && words[index + 1] === 'foreach') {
        index = afterOptions(words, index + 2, launcherOptionsWithValue);
    }
    if (launcher === 'pnpm' && words[index] === 'recursive') index++;
    const subcommand = words[index];
    const exec = subcommand === 'exec' || (subcommand === 'x' && (launcher === 'npm' || launcher === 'bun'))
        || (subcommand === 'dlx' && (launcher === 'pnpm' || launcher === 'yarn'));
    return { index: exec ? afterOptions(words, index + 1, launcherOptionsWithValue) : index, exec };
}

function readTestRunner(words: readonly string[]): string | undefined {
    if (isHelp(words) || words.includes('--version')) return undefined;
    let index = 0;
    while (index < words.length) {
        const word = words[index]!;
        const executable = word.slice(Math.max(word.lastIndexOf('/'), word.lastIndexOf('\\')) + 1);
        const command = readShellExecutable(word);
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
            case 'npm': case 'pnpm': case 'yarn': case 'bun': case 'npx': case 'bunx': {
                const target = readPackageCommand(words, index, command);
                index = target.index;
                if (target.exec) continue;
                const subcommand = words[index] ?? '';
                if (dependencyCommands.has(subcommand)) return undefined;
                if (subcommand === 'run' || subcommand === 'run-script') {
                    index = afterOptions(words, index + 1, launcherOptionsWithValue);
                }
                if (/^test(?::\S+)?$/.test(words[index] ?? '')) return command;
                if (command === 'npm' && subcommand !== 'run' && subcommand !== 'run-script') return undefined;
                continue;
            }
            case 'uv': case 'poetry': case 'bundle': {
                index = afterOptions(words, index + 1, launcherOptionsWithValue);
                if (command === 'uv' && words[index] === 'tool') index++;
                if (words[index] !== (command === 'bundle' ? 'exec' : 'run')) return undefined;
                index = afterOptions(words, index + 1, launcherOptionsWithValue);
                continue;
            }
        }

        const runner = command !== word ? command : executable;
        switch (runner) {
            case 'node': {
                const flag = afterOptions(words, index + 1, nodeOptionsWithValue, '--test');
                return words[flag] === '--test' && words[flag - 1] !== '--' ? runner : undefined;
            }
            case 'playwright':
                return words[index + 1] === 'test' ? runner : undefined;
            case 'pytest': case 'vitest': case 'jest': case 'mocha': case 'rspec': case 'phpunit':
                return runner;
            // These take a list of targets, so a test target can follow others.
            case 'make': case 'rake': case 'mvn': case 'mvnw': case 'gradle': case 'gradlew':
                return words.slice(index + 1).some(word => /^test(?::\S+)?$/.test(word)) ? runner : undefined;
            case 'deno': case 'go': case 'cargo': case 'dotnet': case 'swift': case 'mix':
            case 'rails': case 'composer':
                return /^test(?::\S+)?$/.test(words[afterOptions(words, index + 1, launcherOptionsWithValue)] ?? '') ? runner : undefined;
            default:
                return undefined;
        }
    }
    return undefined;
}

type TestRunnerEvidence = Readonly<{
    invocationKey: string;
    status: 'runner' | 'success-only' | 'unrelated';
    reporter: 'js' | 'pytest' | 'node' | 'cargo' | 'go' | undefined;
    reportsOnce: boolean;
}>;

type TestRunCallEvidence = Readonly<{
    command: string;
    workingDirectory: string | null;
    runners: readonly TestRunnerEvidence[];
    ownsOutput: boolean;
    nextRunnerOnFailure?: readonly (number | undefined)[];
}>;

type TestRunOutcome = Readonly<{ invocationKey: string; failed: boolean }>;

/** Only exact retries or a whole suite covering positional selectors can clear a prior failure. */
export function testInvocationCovers(passingKey: string, failedKey: string): boolean {
    if (passingKey === failedKey) return true;
    if (passingKey.endsWith('\u0000go test ./...')) {
        const packagePrefix = passingKey.slice(0, -3);
        return failedKey.startsWith(packagePrefix)
            && /^[\w-]+(?:\/[\w-]+)*$/.test(failedKey.slice(packagePrefix.length));
    }
    if (!/\u0000(?:vitest run|jest|pytest|(?:npm|pnpm|yarn|bun) (?:run )?test)$/.test(passingKey)
        || !failedKey.startsWith(`${passingKey} `)) return false;
    const argumentsText = failedKey.slice(passingKey.length + 1);
    const selectors = [...maskShellArguments(argumentsText).matchAll(/\S+/g)];
    return selectors.length > 0 && selectors.every(match => {
        const masked = match[0].replaceAll('\u0000', '');
        // The mask preserves the offsets of simple quoted literals containing spaces.
        const selector = masked === '\u0002'
            ? argumentsText.slice(match.index + 1, match.index + match[0].length - 1) : masked;
        // An option can change the suite's configuration, project or root even after a file selector.
        if (!/^[\w./\\: \u0002][\w./\\: \u0002-]*$/.test(selector)) return false;
        const path = selector.split('::', 1)[0]!.replaceAll('\\', '/');
        if (path === '' || path.startsWith('/') || /^[a-z]:/i.test(path)) return false;
        const relative = posix.normalize(path);
        return relative !== '..' && !relative.startsWith('../');
    });
}

function isTestRunFollowUp(line: string): boolean {
    return /^git (?:status\b|diff --stat(?:\s|$))/.test(line);
}

function isConditionalTestRunFollowUp(words: readonly string[]): boolean {
    const executable = readShellExecutable(words[0]);
    switch (executable) {
        case 'npm': case 'pnpm': case 'yarn': case 'bun': case 'npx': case 'bunx': {
            const target = readPackageCommand(words, 0, executable);
            return target.exec && readShellExecutable(words[target.index]) === 'tsc';
        }
        case 'tsc': return true;
        case 'git':
            return isTestRunFollowUp(words.join(' ')) || words[1] === 'push' || words[1] === 'commit'
                || (words[1] === 'diff' && words[2] === '--check');
        default: return readPullRequestCommand(words)?.action === 'opened';
    }
}

function canShareTestOutput(line: string): boolean {
    // Limit mixed output to routine setup and follow-up. Arbitrary commands can replay old runner summaries.
    return isPlainShellMessage(line) || /^cd\s/.test(line) || isTestRunFollowUp(line)
        || /^(?:npm|pnpm|yarn|bun) (?:run )?(?:build|install|lint|typecheck)(?:\s|$)/.test(line);
}

const runnerSummary = new RegExp(String.raw`^[ \t]*(?:${[
    String.raw`Tests(?::[ \t]*|[ \t]{2,})(?<js>[^\r\n]+)`,
    String.raw`(?:=+[ \t]*)?(?<pytest>\d+ (?:failed|passed|skipped|deselected|xfailed|xpassed|warnings?|errors?)(?:, \d+ \w+)* in \d+(?:\.\d+)?s)`,
    String.raw`(?:(?:# |\u2139 )pass (?<nodePassed>\d+)\r?\n[ \t]*)?(?:# |\u2139 )fail (?<nodeFailed>\d+)`,
    String.raw`test result: (?:ok|FAILED)\. (?<cargo>\d+ passed; \d+ failed; [^\r\n]+)`,
    String.raw`(?<goTest>--- (?:PASS|FAIL): \S+ \(\d+(?:\.\d+)?s\)|FAIL\t\S+[ \t]+\d+(?:\.\d+)?s)`,
    String.raw`(?<goPackage>ok[ \t]+\S+[ \t]+\d+(?:\.\d+)?s)`,
].join('|')})(?=[ \t=]*(?:\r?$|"))`, 'gm');

function readTestWorkingDirectory(input: unknown): string | null {
    if (typeof input !== 'object' || input === null) return null;
    if ('cwd' in input && typeof input.cwd === 'string' && input.cwd !== '') return input.cwd;
    if ('workdir' in input && typeof input.workdir === 'string' && input.workdir !== '') return input.workdir;
    const toolCall = 'toolCall' in input ? input.toolCall : undefined;
    return typeof toolCall === 'object' && toolCall !== null && 'rawInput' in toolCall
        ? readTestWorkingDirectory(toolCall.rawInput) : null;
}

export function readTestRunCallEvidence(input: unknown): TestRunCallEvidence | null {
    const command = extractShellCommand(input);
    if (!command) return null;
    const workingDirectory = readTestWorkingDirectory(maybeParseJson(input));
    const parsed = readShellCommandParts(command);
    if (!parsed) return null;
    const { parts, exitOnError } = parsed;
    const firstWithSuccess = firstCommandWithOwnSuccess(parts, exitOnError);
    const hasSequentialCommands = parts.some(({ followedBy }) => isSequentialShellSeparator(followedBy));
    // With errexit an earlier list item can supply the nonzero status, even if the last runner passed or never ran.
    const failureBelongsToLast = !exitOnError || !hasSequentialCommands;
    const finalRunnerIndex = parts.length - 2;
    const endsInTail = parts[finalRunnerIndex]?.followedBy?.startsWith('|') === true
        && shellOutputTail.test(parts.at(-1)!.words.join(' '));
    const directoryChanges: [string, string | undefined][] = [];
    const candidates = parts.map(({ source, words, followedBy }, index): TestRunnerEvidence | undefined => {
        if (words[0] === 'cd') directoryChanges.push([source, followedBy]);
        const runner = readTestRunner(words);
        if (!runner) return undefined;
        // This trailing redirection feeds the reporter output to tail without changing the test command.
        const mergedOutputAt = endsInTail && index === finalRunnerIndex
            ? maskShellArguments(source).search(/[ \t]+2>&1$/) : -1;
        const invocationSource = mergedOutputAt < 0 ? source : source.slice(0, mergedOutputAt);
        // Go's verbose flag changes the output, while keeping the same set of tests.
        const invocation = invocationSource.replace(/^(go\s+test)\s+-v(?=\s|$)/, '$1');
        return {
            invocationKey: `${JSON.stringify([workingDirectory, directoryChanges])}\u0000${invocation}`,
            status: index < firstWithSuccess ? 'unrelated'
                : index === parts.length - 1 && failureBelongsToLast ? 'runner' : 'success-only',
            reporter: readTestReporter(runner),
            // These runners can print more than one summary per invocation.
            reportsOnce: runner !== 'go' && runner !== 'cargo' && (runner !== 'node'
                || words.filter(word => /^--test-reporter(?:=|$)/.test(word)).length <= 1),
        };
    });
    const firstRunner = candidates.findIndex(candidate => candidate !== undefined);
    if (firstRunner < 0) return null;
    const ownsOutput = (firstWithSuccess === 0 && candidates.every(Boolean))
        || firstRunner === readOutputOwner(parts, /^cd\s/);
    const lastRunner = candidates.map(candidate => candidate !== undefined).lastIndexOf(true);
    const sharesOutput = parts.every(({ words }, index) => {
        if (parts[index - 1]?.followedBy?.startsWith('|')) {
            return candidates[index - 1] !== undefined && shellOutputTail.test(words.join(' '));
        }
        return candidates[index] !== undefined || canShareTestOutput(words.join(' '))
            || (firstWithSuccess === 0 && index > lastRunner && isConditionalTestRunFollowUp(words))
            || (index > firstRunner && /^git commit(?:\s|$)/.test(words.join(' ')));
    });
    if (!ownsOutput && !sharesOutput) return null;
    const orderedRunners = parts.every(({ words, followedBy }, index) => {
        if (index < firstRunner) return words[0] === 'cd' && followedBy === '&&';
        if (endsInTail && index === parts.length - 1) return lastRunner === finalRunnerIndex;
        if (index > lastRunner) return !parts[index - 1]?.followedBy?.startsWith('|');
        return candidates[index] !== undefined && (followedBy === undefined || followedBy === '&&'
            || isSequentialShellSeparator(followedBy) || (endsInTail && index === finalRunnerIndex));
    });
    const runners = candidates.filter(candidate => candidate !== undefined);
    const plainChain = firstWithSuccess === 0 && !hasSequentialCommands && parts.every(({ words }, index) =>
        candidates[index] || words[0] === 'cd' || index > lastRunner);
    const nextRunnerOnFailure = plainChain || orderedRunners
        ? readTestFailureSuccessors(parts, candidates, runners.length, exitOnError) : undefined;
    return { command, workingDirectory, runners, ownsOutput, nextRunnerOnFailure };
}

function readTestFailureSuccessors(
    parts: readonly ShellCommandPart[],
    candidates: readonly (TestRunnerEvidence | undefined)[],
    runnerCount: number,
    exitOnError: boolean,
): (number | undefined)[] {
    const successors: (number | undefined)[] = [];
    let runner = runnerCount - 1;
    let nextListRunner: number | undefined = runnerCount;
    for (let index = parts.length - 1; index >= 0; index--) {
        const { followedBy } = parts[index]!;
        const sequential = isSequentialShellSeparator(followedBy);
        // A later list item can run after a failed && operand, even under errexit.
        // If it has no tests, its exit status cannot prove where the tests stopped.
        if (sequential) nextListRunner = runner + 1 < runnerCount ? runner + 1 : undefined;
        if (!candidates[index]) continue;
        successors[runner] = followedBy === '&&' ? nextListRunner
            : sequential && exitOnError ? runnerCount : runner + 1;
        runner--;
    }
    return successors;
}

function readTestReporter(runner: string): TestRunnerEvidence['reporter'] {
    switch (runner) {
        case 'vitest': case 'jest': return 'js';
        case 'pytest': case 'node': case 'cargo': case 'go': return runner;
        default: return undefined;
    }
}

function readTestOutput(command: string, output: unknown): string {
    if (typeof output === 'object' && output !== null && 'aggregatedOutput' in output && 'stdout' in output
        && typeof output.aggregatedOutput === 'string' && output.aggregatedOutput === output.stdout) {
        const { aggregatedOutput: _duplicate, ...commandOutput } = output;
        output = commandOutput;
    }
    return (typeof output === 'string' ? output : (JSON.stringify(output) ?? '')
        .replace(/\\[nr]|":"/g, '\n').replace(/\\t/g, '\t').replace(/\\u001b/gi, '\u001b'))
        .replace(/\u001b\[[\d;]*m/g, '')
        .replace(/[^\r\n]+/g, line => {
            const printed = line.replace(/^[\s"{}]+|[\s"{},]+$/g, '');
            return printed && command.includes(printed) ? '' : line;
        });
}

function readSummaryReporter(groups: RegExpMatchArray['groups']): TestRunnerEvidence['reporter'] {
    if (groups?.js !== undefined) return 'js';
    if (groups?.pytest !== undefined) return 'pytest';
    if (groups?.nodeFailed !== undefined) return 'node';
    if (groups?.cargo !== undefined) return 'cargo';
    if (groups?.goTest !== undefined || groups?.goPackage !== undefined) return 'go';
    return undefined;
}

function redirectsTestStdout(invocationKey: string): boolean {
    // The part after the separator is the original shell fragment with its redirections.
    const invocation = invocationKey.slice(invocationKey.indexOf('\u0000') + 1);
    const redirections = maskShellArguments(invocation).matchAll(/(?:(?<![^ \t])(\d+))?(&?>>?|<>)(?:&[ \t]*(\d+|-))?/g);
    for (const [, descriptor, operator, destination] of redirections) {
        const writesStdout = operator === '&>' || operator === '&>>'
            || (descriptor ?? (operator === '<>' ? '0' : '1')) === '1';
        if (writesStdout && destination !== '1') return true;
    }
    return false;
}

/** Uses shell order when each summary identifies one invocation. */
function readOrderedTestResults(
    { runners, nextRunnerOnFailure }: TestRunCallEvidence,
    summaries: readonly RegExpMatchArray[],
    failed: boolean,
): TestRunOutcome[] | undefined {
    if (!nextRunnerOnFailure || summaries.length === 0 || summaries.length > runners.length) return undefined;
    const completeReport = summaries.length === runners.length;
    if (!completeReport && !failed) return undefined;

    const results: TestRunOutcome[] = [];
    for (const [index, summary] of summaries.entries()) {
        const runner = runners[index]!;
        if (!runner.reportsOnce || readSummaryReporter(summary.groups) !== runner.reporter) return undefined;
        const outcome = resolveTestRunnerResult('unrelated', [summary], false, false, false);
        if (outcome === undefined) return undefined;
        if (index + 1 < summaries.length && outcome && nextRunnerOnFailure[index] !== index + 1) return undefined;
        // A runner can end without a report. If the shell then went on, later reports belong to other runners.
        if (!completeReport && (redirectsTestStdout(runner.invocationKey)
            || nextRunnerOnFailure[index] !== runners.length)) return undefined;
        results.push({ invocationKey: runner.invocationKey, failed: outcome });
    }
    if (!completeReport && !results.at(-1)?.failed) return undefined;
    // A nonzero status can coexist with passing reports when it comes from a follow-up.
    if (failed && runners[0]?.status !== 'unrelated' && runners.at(-1)?.status === 'runner'
        && results.every(result => !result.failed)) return undefined;
    return results;
}

/** Reports attributable results and retains a proven failure whose invocation is unknown. */
export function resolveTestRunCallResults(
    evidence: TestRunCallEvidence,
    output: unknown,
    isError: boolean,
    isRetry: (invocationKey: string) => boolean,
): readonly TestRunOutcome[] {
    const { command, workingDirectory, runners, ownsOutput } = evidence;
    const exitCode = readToolExitCode(output);
    const failed = isError || (exitCode !== undefined && exitCode !== 0);
    // Not every Agent reports how a command ended.
    const passed = !isError && exitCode === 0;
    const lastRunner = runners.at(-1)!;
    const text = readTestOutput(command, output);
    if (runners.every(runner => runner.invocationKey === lastRunner.invocationKey)) {
        const outcome = resolveTestRunnerResult(lastRunner.status, text.matchAll(runnerSummary), failed, passed,
            isRetry(lastRunner.invocationKey), ownsOutput ? text : undefined);
        return outcome === undefined ? [] : [{ invocationKey: lastRunner.invocationKey, failed: outcome }];
    }

    // Reuse the opaque invocation key for a failure that can only be repaired by proving the whole command passed.
    const joinedKey = `${JSON.stringify([workingDirectory, command])}\u0000`;
    // Shell status proves all runners only when each has its own success evidence.
    if (passed && runners.every(({ status }) => status !== 'unrelated')) {
        return [...runners.map(({ invocationKey }) => ({ invocationKey, failed: false })), { invocationKey: joinedKey, failed: false }];
    }
    const summaries = [...text.matchAll(runnerSummary)];
    const ordered = readOrderedTestResults(evidence, summaries, failed);
    if (ordered) {
        if (ordered.every(result => !result.failed)) ordered.push({ invocationKey: joinedKey, failed: false });
        return ordered;
    }

    // Outside a complete ordered report, a format identifies a runner only when it has one possible source.
    const byReporter = new Map<TestRunnerEvidence['reporter'], RegExpMatchArray[]>();
    for (const summary of summaries) {
        const reporter = readSummaryReporter(summary.groups);
        const reports = byReporter.get(reporter);
        if (reports) reports.push(summary);
        else byReporter.set(reporter, [summary]);
    }
    const uniqueReporters = new Map<TestRunnerEvidence['reporter'], boolean>();
    for (const { reporter } of runners) uniqueReporters.set(reporter, !uniqueReporters.has(reporter));
    const hasOpaqueRunner = uniqueReporters.has(undefined);
    const hasKnownReport = runners.some(({ reporter }) => byReporter.has(reporter));
    const results: TestRunOutcome[] = [];
    for (const runner of runners) {
        const uniqueReporter = uniqueReporters.get(runner.reporter) === true
            && (runner.reporter === undefined ? !hasKnownReport : !hasOpaqueRunner);
        if (!uniqueReporter && summaries.length > 0) continue;
        const reports = runner.reporter === undefined ? summaries : byReporter.get(runner.reporter) ?? [];
        const outcome = resolveTestRunnerResult(runner.status, reports, failed, passed, isRetry(runner.invocationKey));
        if (runner.reporter === undefined && uniqueReporter) byReporter.clear();
        else if (uniqueReporter) byReporter.delete(runner.reporter);
        if (outcome !== undefined) results.push({ invocationKey: runner.invocationKey, failed: outcome });
    }
    if (results.length === runners.length && results.every(result => !result.failed)) {
        results.push({ invocationKey: joinedKey, failed: false });
    } else if (!passed || runners.some(runner => runner.status === 'unrelated')) {
        const unassigned = [...byReporter.values()].flat();
        const reportedFailure = unassigned.some(summary =>
            resolveTestRunnerResult('unrelated', [summary], false, false, false) === true);
        // A summary without an outcome says as little about a failure as no summary.
        const ownedFailure = ownsOutput && summaries.every(summary =>
            resolveTestRunnerResult('unrelated', [summary], false, false, false) === undefined)
            && resolveTestRunnerResult('unrelated', [], failed, passed, false, text) === true;
        if (reportedFailure || ownedFailure) results.push({ invocationKey: joinedKey, failed: true });
    }
    return results;
}

function resolveTestRunnerResult(
    status: TestRunnerEvidence['status'],
    summaries: Iterable<RegExpMatchArray>,
    failed: boolean,
    passed: boolean,
    retryingFailure: boolean,
    text?: string,
): boolean | undefined {
    // Prefer the last runner summary to failure-shaped text earlier in the output.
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
    if (text !== undefined && !(status !== 'unrelated' && passed)
        && (/\b[1-9]\d*\s+(?:tests?\s+)?(?:failed|failing|failures?)\b(?=\s*(?:[,;|("]|in\b|$))/im.test(text)
            || /\bfail(?:ed|ures):\s*[1-9]/i.test(text)
            || /^[^\w\n]*(?:fail [1-9]\d*|failing tests:)$/m.test(text))) return true;
    // A run covering a failed command can pass without reporting a summary.
    if (passed && status !== 'unrelated' && retryingFailure) return false;
    if (failed || text === undefined) return undefined;
    return /\b[1-9]\d*\s+(?:tests?\s+)?passed\b(?=\s*(?:[,;|("]|in\b|$))/im.test(text)
        ? false : undefined;
}
