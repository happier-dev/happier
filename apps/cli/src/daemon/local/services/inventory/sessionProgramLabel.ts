import { parseWindowsCommandLine } from '@/daemon/platform/windows/windowsCommandLine';
import { redactProcessCommand } from '@/processes/redaction/redactProcessCommand';

const POSIX_SHELL = /^-?(?:ba|da|z|k|fi|a)?sh$/u;
const POWERSHELL = /^(?:powershell|pwsh)$/iu;
/** These start the command that follows `--` in a sandbox. */
const SANDBOX = /^(?:bwrap|sandbox-exec|[\w-]+-linux-sandbox)$/u;
const POSIX_COMMAND_OPTION = /^-[a-z]*c[a-z]*$/iu;
/** Shell options that take the next argument as their value. */
const POSIX_VALUE_OPTION = /^(?:[-+][a-z]*o|--rcfile|--init-file)$/iu;

function programName(argument: string): string {
    return (argument.split(/[\\/]/u).at(-1) ?? argument).replace(/\.exe$/iu, '');
}

/** The command text a shell was started to run, or undefined when it runs a script or waits for input. */
function readShellCommand(argv: readonly string[]): string | undefined {
    const shell = programName(argv[0] ?? '');
    const args = argv.slice(1);
    if (SANDBOX.test(shell)) {
        const separator = args.indexOf('--');
        return separator < 0 ? undefined : readShellCommand(args.slice(separator + 1));
    }
    if (POWERSHELL.test(shell)) {
        const option = args.findIndex(argument => /^-c(?:ommand)?$/iu.test(argument));
        return option < 0 ? undefined : args.slice(option + 1).join(' ');
    }
    if (/^cmd$/iu.test(shell)) {
        const option = args.findIndex(argument => /^\/[ck]$/iu.test(argument));
        return option < 0 ? undefined : args.slice(option + 1).join(' ');
    }
    if (!POSIX_SHELL.test(shell)) return undefined;
    let runsCommand = false;
    for (let index = 0; index < args.length; index++) {
        const argument = args[index]!;
        if (!/^[-+]/u.test(argument)) return runsCommand ? argument : undefined;
        if (POSIX_COMMAND_OPTION.test(argument)) runsCommand = true;
        if (POSIX_VALUE_OPTION.test(argument)) index++;
    }
    return undefined;
}

/**
 * An Agent's shell may first load a saved environment and then `eval` what it was asked to run:
 * the evaluated text is the command.
 */
function unwrapSavedEnvironment(command: string): string {
    if (!/^(?:source|\.)\s/u.test(command)) return command;
    const evaluated = / && eval '((?:[^']|'"'"'|'\\'')*)/u.exec(command)?.[1];
    return evaluated ? evaluated.replace(/'"'"'|'\\''/gu, "'") : command;
}

/** The first line that does something: not a comment or a shell setting. */
function firstCommandLine(command: string): string | undefined {
    const lines = command.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
    return lines.find(line => !/^(?:#|set\s+[-+]\S*(?:\s+\w+)?$)/u.test(line)) ?? lines[0];
}

/**
 * The name ends before the word that starts a command inside the command: `$(…)`, backticks or a later `(…)`.
 * This comes before redaction, which can take the beginning of such a command as a secret's value.
 */
function endAtInnerCommand(line: string): string {
    const text = line.replace(/^\(+\s*|\)+$/gu, '');
    const inner = text.search(/[(`]/u);
    return inner < 0 ? text : `${text.slice(0, text.lastIndexOf(' ', inner) + 1)}…`;
}

/** One word of a command with its quotes, or what separates two commands. */
const SHELL_WORD = /(?:"(?:\\.|[^"\\])*(?:"|$)|'[^']*(?:'|$)|\\.|[^\s"'\\;|&])+|[;|&]+/gu;

/**
 * Redaction knows the usual forms of a secret, not every program's own (`mysql -p…`, `curl -u …`). So the name
 * never shows where such values stand: after an option, after `=` or `?`, in quoted text, or what `echo` prints.
 */
function hideValues(line: string): string {
    let valueFollows = false;
    let prints = false;
    return line.replace(SHELL_WORD, word => {
        if (/^[;|&]/u.test(word)) {
            valueFollows = prints = false;
            return word;
        }
        const text = word.replace(/["'\\]/gu, '');
        const option = /^(?:--[\w-]*|-\w?|<<<)/u.exec(text)?.[0];
        if (option) {
            const attached = text.slice(option.length);
            valueFollows = option !== '-' && option !== '--' && !attached.startsWith('=');
            return attached ? `${option}${attached.startsWith('=') ? '=' : ''}…` : option;
        }
        if (valueFollows || prints || /\s|^\{./u.test(text)) {
            valueFollows = false;
            return '…';
        }
        prints = /(?:^|\/)(?:echo|printf)$/u.test(text);
        const value = text.search(/[=?]/u);
        return value < 0 ? word : `${text.slice(0, value + 1)}…`;
    }).replace(/\u2026(?:\s+\u2026)+/gu, '…');
}

function compactProgramLabel(command: string): string {
    const [program, argument] = command.trim().split(/\s+/u);
    if (!program) return 'Background process';
    const head = program.split(/[\\/]/u).at(-1) ?? program;
    const second = argument && hideValues(argument).split(/[\\/]/u).at(-1);
    return second ? `${head} ${second}` : head;
}

/**
 * What a person recognizes a running program by: the command a shell runs, otherwise program and first argument.
 * It never holds a value, so it is the only form of the command that a program's row sends.
 * `command` is the redacted text; a shell's command is redacted here too, because the name reaches other devices.
 */
export function describeSessionProgram(input: Readonly<{ command: string; argv?: readonly string[]; commandLine?: string }>): string {
    const argv = input.argv ?? (input.commandLine === undefined ? [] : parseWindowsCommandLine(input.commandLine));
    const shellCommand = readShellCommand(argv);
    const line = shellCommand && firstCommandLine(unwrapSavedEnvironment(shellCommand));
    const name = line ? hideValues(redactProcessCommand(endAtInnerCommand(line))) : '';
    return /\w/u.test(name) ? name : compactProgramLabel(input.command);
}
