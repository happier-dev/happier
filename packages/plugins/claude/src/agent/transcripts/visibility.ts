import type { RawJSONLines } from './rawJsonLines.js';

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readBooleanFlag(value: unknown, key: string): boolean {
    return isRecord(value) && value[key] === true;
}

export function readClaudeTranscriptMessageText(value: unknown): string | null {
    if (!isRecord(value)) return null;
    const message = isRecord(value.message) ? value.message : null;
    const content = message?.content;
    if (typeof content === 'string') return content;
    if (!Array.isArray(content)) return null;
    for (const item of content) {
        if (!isRecord(item)) continue;
        const text = item.text ?? item.content;
        if (typeof text === 'string') return text;
    }
    return null;
}

export function stripClaudeAnsiControlSequences(value: string): string {
    return value.replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, '');
}

const COMMAND_STDOUT = /^<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/iu;

export function hasClaudeSystemLocalCommandStdout(value: RawJSONLines): boolean {
    return value.type === 'system' && value.subtype === 'local_command' && typeof value.content === 'string'
        && COMMAND_STDOUT.test(stripClaudeAnsiControlSequences(value.content).trim());
}

export function readClaudeLocalCommandStderr(value: string): string | null {
    return /^<local-command-stderr>([\s\S]*)<\/local-command-stderr>$/u.exec(value)?.[1] ?? null;
}

export function isClaudeCompactHookLocalCommandStdout(value: unknown): boolean {
    const text = readClaudeTranscriptMessageText(value);
    if (!text) return false;
    const trimmed = text.trim();
    if (!trimmed.startsWith('<local-command-stdout>')) return false;
    return /\b(?:PreCompact|PostCompact)\b/u.test(stripClaudeAnsiControlSequences(trimmed));
}

export function isClaudeLocalCommandCaveatTranscriptMessage(value: RawJSONLines): boolean {
    if (value.type !== 'user') return false;
    const text = readClaudeTranscriptMessageText(value);
    if (!text) return false;
    const trimmed = text.trim();
    return trimmed.startsWith('<local-command-caveat>');
}

type ClaudeLocalCommandRow = Readonly<{
    kind: 'slash_command' | 'local_command_output';
    text: string;
}>;

const COMMAND_MESSAGE_END = '</command-message>';

// Skills and custom commands lead with a command-message wrapper but remain ordinary user input for routing.
function readClaudeLocalCommandRow(value: RawJSONLines): (ClaudeLocalCommandRow & { internal: boolean }) | null {
    const text = value.type === 'user'
        ? readClaudeTranscriptMessageText(value)
        : value.type === 'system' && value.subtype === 'local_command' && typeof value.content === 'string'
            ? value.content
            : null;
    if (!text) return null;
    const trimmed = stripClaudeAnsiControlSequences(text).trim();
    if (trimmed.startsWith('<local-command-stdout>')) return { kind: 'local_command_output', text: trimmed, internal: true };

    const hasCommandMessage = trimmed.startsWith('<command-message>');
    let command = trimmed;
    if (hasCommandMessage) {
        const end = trimmed.indexOf(COMMAND_MESSAGE_END);
        if (end === -1) return null;
        command = trimmed.slice(end + COMMAND_MESSAGE_END.length).trimStart();
    }
    if (command.startsWith('<command-name>')) return { kind: 'slash_command', text: command, internal: !hasCommandMessage };
    return null;
}

export function isClaudeLocalCommandTranscriptMessage(value: RawJSONLines): boolean {
    return isClaudeLocalCommandCaveatTranscriptMessage(value) || readClaudeLocalCommandRow(value)?.internal === true;
}

function decodeXmlEntities(value: string): string {
    return value
        .replace(/&lt;/gu, '<')
        .replace(/&gt;/gu, '>')
        .replace(/&quot;/gu, '"')
        .replace(/&apos;/gu, "'")
        .replace(/&amp;/gu, '&');
}

const SLASH_COMMAND_TAG_PATTERNS = {
    'command-name': /^<command-name>([\s\S]*?)<\/command-name>/iu,
    'command-args': /<command-args>([\s\S]*?)<\/command-args>/iu,
} as const;

function readXmlTag(source: string, tag: keyof typeof SLASH_COMMAND_TAG_PATTERNS): string | null {
    const match = SLASH_COMMAND_TAG_PATTERNS[tag].exec(source);
    const value = match?.[1];
    if (value === undefined) return null;
    const normalized = decodeXmlEntities(value).replace(/\s+/gu, ' ').trim();
    return normalized.length > 0 ? normalized : null;
}

export function readClaudeVisibleLocalCommand(value: RawJSONLines): ClaudeLocalCommandRow | null {
    const row = readClaudeLocalCommandRow(value);
    if (!row) return null;
    if (row.kind === 'slash_command') {
        const name = readXmlTag(row.text, 'command-name');
        if (!name) return null;
        const args = readXmlTag(row.text, 'command-args');
        return { kind: row.kind, text: args ? `${name} ${args}` : name };
    }
    const match = COMMAND_STDOUT.exec(row.text);
    const valueText = match?.[1];
    if (valueText === undefined) return null;
    const output = decodeXmlEntities(valueText)
        .split(/\r?\n/u)
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .join('\n')
        .trim();
    return output ? { kind: row.kind, text: output } : null;
}

export function readClaudeVisibleCompactSummaryText(value: RawJSONLines): string | null {
    if (value.type !== 'user' || !readBooleanFlag(value, 'isCompactSummary')) return null;
    const text = readClaudeTranscriptMessageText(value);
    return text ? stripClaudeAnsiControlSequences(text).replace(/\s+/gu, ' ').trim() || null : null;
}

/** Claude writes this user row itself when a turn is stopped; the turn already says so. */
export function isClaudeInterruptionMark(text: string): boolean {
    return text === '[Request interrupted by user]' || text === '[Request interrupted by user for tool use]';
}

export function isClaudeInternalTranscriptMessage(value: RawJSONLines): boolean {
    if (value.type === 'attachment' || value.type === 'result') {
        return true;
    }
    if (value.type === 'user') {
        if (
            readBooleanFlag(value, 'isCompactSummary') ||
            readBooleanFlag(value, 'isVisibleInTranscriptOnly') ||
            isClaudeLocalCommandTranscriptMessage(value)
        ) {
            return true;
        }
    }
    return isClaudeCompactHookLocalCommandStdout(value);
}
