export type ClaudeShellRow =
    | Readonly<{ kind: 'input'; command: string }>
    | Readonly<{ kind: 'output'; stdout: string; stderr: string }>;

const STREAM_SEPARATOR = '</bash-stdout><bash-stderr>';

/** One row has one block per tag, so a tag that closes and opens again is prose quoting the markup. */
function reopens(body: string, tag: string): boolean {
    const closed = body.indexOf(`</${tag}>`);
    return closed >= 0 && body.lastIndexOf(`<${tag}>`) > closed;
}

function readTagBody(text: string, tag: string, allowRepeatedTags = false): string | null {
    const open = `<${tag}>`;
    const close = `</${tag}>`;
    if (text.length < open.length + close.length || !text.startsWith(open) || !text.endsWith(close)) return null;
    const body = text.slice(open.length, -close.length);
    return !allowRepeatedTags && reopens(body, tag) ? null : body;
}

function readOutputStreams(text: string): Readonly<{ stdout: string; stderr: string }> | null {
    const stdout = readTagBody(text, 'bash-stdout');
    if (stdout !== null) return { stdout, stderr: '' };
    const stderr = readTagBody(text, 'bash-stderr');
    if (stderr !== null) return { stdout: '', stderr };
    const separator = text.lastIndexOf(STREAM_SEPARATOR);
    if (separator < 0 || !text.startsWith('<bash-stdout>') || !text.endsWith('</bash-stderr>')) return null;
    const streams = {
        stdout: text.slice('<bash-stdout>'.length, separator),
        stderr: text.slice(separator + STREAM_SEPARATOR.length, -'</bash-stderr>'.length),
    };
    return reopens(streams.stdout, 'bash-stdout') || reopens(streams.stderr, 'bash-stderr') ? null : streams;
}

const ESCAPED_CHARACTERS: Readonly<Record<string, string>> = { '&lt;': '<', '&gt;': '>', '&amp;': '&' };

function decodeShellOutput(text: string): string {
    return text.replace(/&(?:lt|gt|amp);/gu, (entity) => ESCAPED_CHARACTERS[entity] ?? entity);
}

/** Reads the structure without changing the recorded command or streams. */
export function readClaudeShellRow(text: string, options?: { allowRepeatedInputTags?: boolean }): ClaudeShellRow | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith('<bash-')) return null;
    const input = readTagBody(trimmed, 'bash-input', options?.allowRepeatedInputTags);
    if (input !== null) return { kind: 'input', command: `!${input}` };
    const output = readOutputStreams(trimmed);
    return output ? { kind: 'output', ...output } : null;
}

type ClaudeShellOutput = Extract<ClaudeShellRow, { kind: 'output' }>;

export function decodeClaudeShellOutput(output: ClaudeShellOutput): ClaudeShellOutput {
    // Older Claude versions wrote literal streams. Either stream can prove that the row is literal.
    const literalCharacter = /[<>]|&(?!lt;|gt;|amp;)/u;
    if (literalCharacter.test(output.stdout) || literalCharacter.test(output.stderr)) return output;
    return { kind: 'output', stdout: decodeShellOutput(output.stdout), stderr: decodeShellOutput(output.stderr) };
}

export function readClaudeRelayedShellRow(params: Readonly<{
    text: string;
    agentId?: string | null;
    sentFrom?: unknown;
}>): ClaudeShellRow | null {
    if (params.agentId !== 'claude' || (params.sentFrom !== undefined && params.sentFrom !== 'cli')) return null;
    const row = readClaudeShellRow(params.text);
    return row?.kind === 'output' ? decodeClaudeShellOutput(row) : row;
}
