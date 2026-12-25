const KEPT_LINES = 200;
const MAX_LENGTH = 200;
// Node prints an uncaught error as `Name: message`; a program that prints a redacted
// error object shows its own `message:`, possibly as joined strings.
const PRINTED_ERROR = /^(?:\w*Error(?: \[[^\]\n]+\])?: (?<text>[\s\S]*?)(?=\n\s+at |\n\s*\nNode\.js |(?![\s\S]))|  message:\s+(?<joined>(['"`]).*\3(?: \+\n\s+(['"`]).*\4)*),?$)/gmu;

/** Keeps the end of a child's error output and names its last printed error on one line
 * that people may read elsewhere: without private values, and short. */
export function createChildErrorLineReader(redact) {
  const lines = [];
  return {
    add(added) {
      lines.push(...added);
      lines.splice(0, lines.length - KEPT_LINES);
    },
    read() {
      const found = [...lines.join('\n').matchAll(PRINTED_ERROR)].at(-1);
      if (!found) return null;
      const text = found.groups.joined?.split(/ \+\n\s+/u).map(part => part.slice(1, -1)).join('').replaceAll('\\n', ' ') ?? found[0];
      const line = redact(text).replace(/\s+/gu, ' ').trim();
      return line.length > MAX_LENGTH ? `${line.slice(0, MAX_LENGTH - 1)}…` : line || null;
    },
  };
}

/** The one line that says why: the child's own error where it is known. */
export function failureLine(error) {
  return error?.serverError ?? String(error?.message ?? error).split('\n')[0];
}
