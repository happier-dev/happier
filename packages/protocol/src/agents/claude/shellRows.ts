export type ClaudeShellRow =
  | Readonly<{ kind: 'input'; command: string }>
  | Readonly<{ kind: 'output'; stdout: string; stderr: string }>;

const STREAM_SEPARATOR = '</bash-stdout><bash-stderr>';

function readTagBody(text: string, tag: string): string | null {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  if (text.length < open.length + close.length || !text.startsWith(open) || !text.endsWith(close)) return null;
  return text.slice(open.length, -close.length);
}

function readOutputStreams(text: string): Readonly<{ stdout: string; stderr: string }> | null {
  const stdout = readTagBody(text, 'bash-stdout');
  if (stdout !== null) return { stdout, stderr: '' };
  const stderr = readTagBody(text, 'bash-stderr');
  if (stderr !== null) return { stdout: '', stderr };
  const separator = text.lastIndexOf(STREAM_SEPARATOR);
  if (separator < 0 || !text.startsWith('<bash-stdout>') || !text.endsWith('</bash-stderr>')) return null;
  return {
    stdout: text.slice('<bash-stdout>'.length, separator),
    stderr: text.slice(separator + STREAM_SEPARATOR.length, -'</bash-stderr>'.length),
  };
}

const UNESCAPED_MARKUP = /[<>]|&(?!(?:lt|gt|amp);)/u;
const ESCAPED_CHARACTERS: Readonly<Record<string, string>> = { '&lt;': '<', '&gt;': '>', '&amp;': '&' };

/**
 * Claude Code 2.1.302 wrote literal output; 2.1.334 to 2.1.358 XML-escape it. Escaped output cannot
 * contain raw markup characters, so output that does is literal and stays as it is.
 */
function decodeShellOutput(text: string): string {
  if (UNESCAPED_MARKUP.test(text)) return text;
  return text.replace(/&(?:lt|gt|amp);/gu, (entity) => ESCAPED_CHARACTERS[entity] ?? entity);
}

/** Parses the user rows Claude Code writes for a `!` shell command and its output. */
export function readClaudeShellRow(text: string): ClaudeShellRow | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('<bash-')) return null;
  const input = readTagBody(trimmed, 'bash-input');
  if (input !== null) return { kind: 'input', command: `!${input}` };
  const output = readOutputStreams(trimmed);
  if (!output) return null;
  return { kind: 'output', stdout: decodeShellOutput(output.stdout), stderr: decodeShellOutput(output.stderr) };
}

/** Terminal output is not Markdown, so messages carry it as a code block. Null when there is nothing to show. */
export function formatClaudeShellOutputMarkdown(output: string): string | null {
  if (output.trim().length === 0) return null;
  const longestRun = Math.max(0, ...Array.from(output.matchAll(/`+/gu), (match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longestRun + 1));
  return `${fence}\n${output.replace(/\n+$/u, '')}\n${fence}`;
}
