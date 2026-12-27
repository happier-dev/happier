import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import type { AutomationSessionLifecycleFacts } from '@happier-dev/protocol/automations/automationSessionLifecycle';

export type PullRequestAction = NonNullable<AutomationSessionLifecycleFacts['prAction']>;

function maskShellArguments(command: string): string {
    const withoutHereDocuments = command.replace(
        /<<-?\s*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?(?:\n\s*\2(?=\s|\)|$)|$)/g, '$3');
    return withoutHereDocuments.replace(/\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, 'x');
}

function readCommandWords(command: string): string[][] {
    return command.split(/[;&|\n()]+/).flatMap(part => {
        const words = part.trim().split(/\s+/).filter(Boolean);
        while (words[0] !== undefined && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
        return words.length === 0 || words.some(word => word === '--help' || word === '-h') ? [] : [words];
    });
}

const shellListSeparator = /((?<![&<|])&(?![&>])|[;\n])/;

function readPullRequestCommand(words: readonly string[]): PullRequestAction | null {
    if (words[0] !== 'gh' && words[0] !== 'glab') return null;
    let noun = 1;
    while (words[noun]?.startsWith('-')) {
        noun += words[noun] === '-R' || words[noun] === '--repo' ? 2 : 1;
    }
    if (words[noun] !== (words[0] === 'gh' ? 'pr' : 'mr')) return null;
    switch (words[noun + 1]) {
        case 'create': return 'opened';
        case 'merge': return 'merged';
        case 'edit': case 'update': case 'ready': case 'close': case 'reopen': case 'update-branch': return 'updated';
        default: return null;
    }
}

const pullRequestActionOrder: readonly (PullRequestAction | null)[] = [null, 'updated', 'opened', 'merged'];

/** Opening and then editing a pull request in one turn is an opened pull request. */
export function strongerPullRequestAction(left: PullRequestAction | null, right: PullRequestAction | null) {
    return pullRequestActionOrder.indexOf(right) > pullRequestActionOrder.indexOf(left) ? right : left;
}

type PullRequestCallEvidence = Readonly<{
    action: PullRequestAction | null;
    /** The command, when only a printed address can show that it opened a pull request. */
    openedWithHiddenResult?: string;
}>;

/** Read the success evidence that this hosting tool or shell call can provide. */
export function readToolCallPullRequestEvidence(toolName: string, input: unknown): PullRequestCallEvidence | null {
    const tool = /(?:^|_)(create|merge|update)_pull_request$/.exec(toolName)?.[1];
    if (tool) return { action: tool === 'create' ? 'opened' : tool === 'merge' ? 'merged' : 'updated' };
    const command = extractShellCommand(input);
    if (!command || !/\b(?:gh|glab)\b/.test(command)) return null;
    const shell = maskShellArguments(command).trim().replace(/;\s*$/, '').replace(/\d*[<>]&\d+/g, '');
    // Compound shell syntax cannot identify a foreground command from the tool result alone.
    if (/[(){}]|(?:^|[;|\n&])\s*(?:if|case|for|while|until|select|function|exit|return|exec|set)\b/.test(shell)) return null;
    const lists = shell.split(shellListSeparator);
    let action: PullRequestAction | null = null;
    // A second hosting command, such as `gh pr view`, could have printed the address instead.
    const onlyHostingCommand = shell.match(/\b(?:gh|glab)\s/g)?.length === 1;
    let openedWithHiddenResult = false;
    for (let index = 0; index < lists.length; index += 2) {
        const list = lists[index] ?? '';
        if (lists[index + 1] === '&' || list.includes('||')) continue;
        const commands = list.split(/(&&|\|&?)/);
        for (let offset = 0; offset < commands.length; offset += 2) {
            const words = readCommandWords(commands[offset] ?? '')[0];
            if (!words) continue;
            const candidate = readPullRequestCommand(words);
            if (!candidate || candidate === 'merged' && words.some(word => word === '--auto' || word.startsWith('--auto='))) continue;
            if (index < lists.length - 1 || commands[offset + 1]?.startsWith('|')) {
                openedWithHiddenResult ||= candidate === 'opened' && onlyHostingCommand;
            } else {
                action = strongerPullRequestAction(action, candidate);
            }
        }
    }
    return action || openedWithHiddenResult ? { action, ...(openedWithHiddenResult ? { openedWithHiddenResult: command } : {}) } : null;
}

export function resolvePullRequestCallResult(
    evidence: PullRequestCallEvidence,
    output: unknown,
): PullRequestAction | null {
    const command = evidence.openedWithHiddenResult;
    if (command === undefined) return evidence.action;
    const text = typeof output === 'string' ? output : JSON.stringify(output) ?? '';
    // `gh pr create` prints the address of the pull request that already exists when it refuses.
    if (/\balready exists\b/i.test(text)) return evidence.action;
    // An address the command itself spells out was only printed.
    return text.match(/https?:\/\/[^\s"'<>\\]+\/(?:pull|(?:-\/)?merge_requests)\/[1-9]\d*(?=$|[\s"'<>\\/#?)\]])/g)?.some(address => !command.includes(address))
        ? strongerPullRequestAction(evidence.action, 'opened')
        : evidence.action;
}

const testRunnerCommand = /^(?:(?:npx|bunx|npm|pnpm|yarn|bun|uv|poetry|bundle|python3?|env|time|timeout)\s(?:(?!(?:add|install|i|remove|view|why)\s)\S+\s)*)?(?:\S*\/)?(?:vitest|jest|pytest|mocha|rspec|phpunit|playwright test|node (?:\S+ )*--test)(?:\s|$)/;
const testScriptCommand = /^(?:npm|pnpm|yarn|bun|deno|go|cargo|dotnet|swift|mix|make|rake|rails|composer|mvn|gradle|\S*\/(?:mvnw|gradlew))\s(?:.*\s)?test(?::\S+)?(?:\s|$)/;

/** Whether a tool call runs a project's tests, by its command line. */
export function isTestRunToolCall(input: unknown): boolean {
    const command = extractShellCommand(input);
    if (!command) return false;
    // Aggregate output can't establish whether a command after `||` ran.
    return maskShellArguments(command).split(shellListSeparator).some((list, index) => {
        if (index % 2 !== 0) return false;
        const beforeAlternative = list.split('||', 1)[0] ?? '';
        return readCommandWords(beforeAlternative).some(words => {
            const line = words.join(' ');
            return testRunnerCommand.test(line) || testScriptCommand.test(line);
        });
    });
}

/**
 * Whether a test run's output reports failed tests. The exit code can't tell: it is lost when the
 * output is piped on, and a command that was refused fails too. A line the command itself spells
 * out, such as `echo "1 failed"`, was only printed.
 */
export function reportsFailedTests(input: unknown, output: unknown): boolean {
    const command = extractShellCommand(input) ?? '';
    const text = (typeof output === 'string' ? output : (JSON.stringify(output) ?? '').replace(/\\[nrt]|":"/g, '\n').replace(/\\u001b/gi, '\u001b'))
        .replace(/\u001b\[[\d;]*m/g, '')
        .replace(/[^\r\n]+/g, line => {
            const printed = line.replace(/^[\s"{}]+|[\s"{},]+$/g, '');
            return printed && command.includes(printed) ? '' : line;
        });
    return /\b[1-9]\d*\s+(?:tests?\s+)?(?:failed|failing|failures?)\b(?=\s*(?:[,;|("]|in\b|$))/im.test(text)
        || /\bfail(?:ed|ures):\s*[1-9]/i.test(text)
        || /^[^\w\n]*(?:--- FAIL: |FAIL\t)/m.test(text)
        || /^[^\w\n]*(?:fail [1-9]\d*|failing tests:)$/m.test(text);
}
