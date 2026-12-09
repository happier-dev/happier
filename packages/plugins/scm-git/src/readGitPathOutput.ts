/** Git terminates the path with one LF. The filename may end in whitespace. */
export function readGitPathOutput(output: string): string {
    return output.replace(/\n$/u, '');
}
