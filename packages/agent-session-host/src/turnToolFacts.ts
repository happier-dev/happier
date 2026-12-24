import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import type { AutomationSessionLifecycleFacts } from '@happier-dev/protocol/automations/automationSessionLifecycle';

export type PullRequestAction = NonNullable<AutomationSessionLifecycleFacts['prAction']>;

/** The programs one shell line starts, as leading words. Quoted text and here-documents never start one. */
function readStartedCommands(command: string): string[][] {
    const withoutHereDocuments = command.replace(
        /<<-?\s*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n[\s\S]*?(?:\n\s*\2(?=\s|\)|$)|$)/g, '$3');
    const withoutQuotedText = withoutHereDocuments.replace(/\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g, 'x');
    return withoutQuotedText.split(/[;&|\n()]+/).flatMap(part => {
        const words = part.trim().split(/\s+/).filter(Boolean);
        while (words[0] !== undefined && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
        return words.length === 0 ? [] : [words];
    });
}

function readPullRequestCommand(words: readonly string[]): PullRequestAction | null {
    if (words[0] !== 'gh' && words[0] !== 'glab') return null;
    const noun = words.indexOf(words[0] === 'gh' ? 'pr' : 'mr');
    if (noun < 1) return null;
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

/** What a tool call does to a pull request once it succeeds: a hosting command line, or a hosting tool. */
export function readToolCallPullRequestAction(toolName: string, input: unknown): PullRequestAction | null {
    const tool = /(?:^|_)(create|merge|update)_pull_request$/.exec(toolName)?.[1];
    if (tool) return tool === 'create' ? 'opened' : tool === 'merge' ? 'merged' : 'updated';
    const command = extractShellCommand(input);
    if (!command || !/\b(?:gh|glab)\b/.test(command)) return null;
    return readStartedCommands(command).map(readPullRequestCommand).reduce(strongerPullRequestAction, null);
}

const testRunnerCommand = /^(?:(?:npx|bunx|npm|pnpm|yarn|bun|uv|poetry|bundle|python3?|env|time|timeout)\s(?:(?!(?:add|install|i|remove|view|why)\s)\S+\s)*)?(?:\S*\/)?(?:vitest|jest|pytest|mocha|rspec|phpunit|playwright test|node (?:\S+ )*--test)(?:\s|$)/;
const testScriptCommand = /^(?:npm|pnpm|yarn|bun|deno|go|cargo|dotnet|swift|mix|make|rake|rails|composer|mvn|gradle|\S*\/(?:mvnw|gradlew))\s(?:.*\s)?test(?::\S+)?(?:\s|$)/;

/** Whether a tool call runs a project's tests, by its command line. */
export function isTestRunToolCall(input: unknown): boolean {
    const command = extractShellCommand(input);
    return !!command && readStartedCommands(command).map(words => words.join(' '))
        .some(line => testRunnerCommand.test(line) || testScriptCommand.test(line));
}

/**
 * Whether a test run's output reports failed tests. The exit code can't tell: it is lost when the
 * output is piped on, and a command that was refused fails too.
 */
export function reportsFailedTests(output: unknown): boolean {
    const text = (typeof output === 'string' ? output : (JSON.stringify(output) ?? '').replace(/\\[nrt]|":"/g, '\n').replace(/\\u001b/gi, '\u001b'))
        .replace(/\u001b\[[\d;]*m/g, '');
    return /\b[1-9]\d*\s+(?:tests?\s+)?(?:failed|failing|failures?)\b(?=\s*(?:[,;|("]|in\b|$))/im.test(text)
        || /\bfail(?:ed|ures):\s*[1-9]/i.test(text)
        || /^[^\w\n]*(?:--- )?FAIL(?::|\s)/m.test(text)
        || /^[^\w\n]*(?:fail [1-9]\d*|failing tests:)$/m.test(text);
}
