export type ClaudeShellRow =
    | Readonly<{ kind: 'input'; command: string }>
    | Readonly<{ kind: 'output'; stdout: string; stderr: string }>;

const SHELL_INPUT = /^<bash-input>([\s\S]*)<\/bash-input>$/u;
const SHELL_OUTPUT = /^(?:<bash-stdout>([\s\S]*)<\/bash-stdout>)?(?:<bash-stderr>([\s\S]*)<\/bash-stderr>)?$/u;
const ESCAPED_CHARACTERS: Readonly<Record<string, string>> = { '&lt;': '<', '&gt;': '>', '&amp;': '&' };

function decodeShellOutput(text: string | undefined): string {
    return (text ?? '').replace(/&(?:lt|gt|amp);/gu, (entity) => ESCAPED_CHARACTERS[entity] ?? entity);
}

/**
 * Parses the user rows Claude Code writes for a `!` shell command. The CLI relays them verbatim, so
 * they are read here, where already stored transcripts are covered as well.
 *
 * Claude Code (checked on 2.1.334 to 2.1.358) XML-escapes the output streams but not the command.
 */
export function readClaudeShellRow(text: string): ClaudeShellRow | null {
    const trimmed = text.trim();
    if (!trimmed.startsWith('<bash-')) return null;
    const input = SHELL_INPUT.exec(trimmed);
    if (input) return { kind: 'input', command: `!${input[1] ?? ''}` };
    const output = SHELL_OUTPUT.exec(trimmed);
    if (!output) return null;
    return { kind: 'output', stdout: decodeShellOutput(output[1]), stderr: decodeShellOutput(output[2]) };
}
