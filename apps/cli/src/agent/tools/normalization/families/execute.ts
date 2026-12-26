import { formatShellArgv } from '@happier-dev/protocol/activity/shellCommand';
import { parseHappierToolsShellBridgeCommand } from '@happier-dev/protocol/tools/happierToolsShellBridge';

type UnknownRecord = Record<string, unknown>;

const RETURN_CODE_TAG_RE = /<return-code>\s*([0-9]+)\s*<\/return-code>/i;
const OUTPUT_TAG_RE = /<output>\s*([\s\S]*?)\s*<\/output>/i;
const LEADING_NEWLINES_RE = /^(?:\r?\n)+/;

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function asStringArray(value: unknown): string[] | null {
    if (!Array.isArray(value)) return null;
    const out: string[] = [];
    for (const item of value) {
        if (typeof item !== 'string') return null;
        out.push(item);
    }
    return out;
}

function extractTextFromContentBlocks(value: unknown): string | null {
    if (!Array.isArray(value) || value.length === 0) return null;

    const parts: string[] = [];
    for (const item of value) {
        if (typeof item === 'string') {
            parts.push(item);
            continue;
        }
        const record = asRecord(item);
        if (!record) return null;

        if (typeof record.text === 'string') {
            parts.push(record.text);
            continue;
        }

        const nested = asRecord(record.content);
        if (nested && typeof nested.text === 'string') {
            parts.push(nested.text);
            continue;
        }

        return null;
    }

    return parts.length > 0 ? parts.join('') : null;
}

function stripShellWrapper(argv: string[]): string | null {
    if (argv.length === 3 && argv[1] === '-lc') {
        const shell = argv[0];
        if (shell.includes('bash') || shell.includes('zsh') || shell.includes('sh')) {
            const cmd = argv[2];
            return typeof cmd === 'string' && cmd.trim().length > 0 ? cmd.trim() : null;
        }
    }
    return null;
}

function extractTaggedReturnCodeOutput(value: string): { stdout?: string; exit_code?: number } | null {
    // Both tagged forms require a closing tag (`</return-code>` or `</output>`).
    if (value.indexOf('</') === -1) return null;

    const returnCodeMatch = RETURN_CODE_TAG_RE.exec(value);
    const outputMatch = OUTPUT_TAG_RE.exec(value);

    const exitCode =
        returnCodeMatch && returnCodeMatch[1]
            ? Number.parseInt(returnCodeMatch[1], 10)
            : null;
    const stdout =
        outputMatch && typeof outputMatch[1] === 'string'
            ? outputMatch[1]
            : null;

    if (exitCode == null && stdout == null) return null;
    return {
        stdout: stdout != null ? stdout.replace(LEADING_NEWLINES_RE, '') : undefined,
        exit_code: Number.isFinite(exitCode as number) ? (exitCode as number) : undefined,
    };
}

export function normalizeBashInput(rawInput: unknown): { command?: string; timeout?: number } & UnknownRecord {
    const record = asRecord(rawInput) ?? {};
    const out: UnknownRecord = { ...record };

    // agy run_command names it CommandLine.
    const commandRaw = record.command ?? record.cmd ?? record.argv ?? record.items ?? record.CommandLine;
    const fromString = typeof commandRaw === 'string' && commandRaw.trim().length > 0 ? commandRaw.trim() : null;
    const fromArray = asStringArray(commandRaw);
    const stripped = fromArray ? stripShellWrapper(fromArray) : null;

    if (stripped) {
        out.command = stripped;
    } else if (fromString) {
        out.command = fromString;
    } else if (fromArray && fromArray.length > 0) {
        out.command = formatShellArgv(fromArray);
    }

    if (typeof out.command === 'string') {
        const parsedShellBridge = parseHappierToolsShellBridgeCommand(out.command);
        if (parsedShellBridge) {
            out.happierToolsShellBridge = parsedShellBridge;
        }
    }

    const timeout = record.timeout;
    if (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0) {
        out.timeout = timeout;
    }

    return out as any;
}

export function normalizeBashResult(rawOutput: unknown): UnknownRecord {
    if (rawOutput == null) return {};

    const outputFromBlocks = extractTextFromContentBlocks(rawOutput);
    if (outputFromBlocks != null) {
        return { stdout: outputFromBlocks };
    }

    if (typeof rawOutput === 'string') {
        const extracted = extractTaggedReturnCodeOutput(rawOutput);
        if (extracted) return { ...extracted };
        return { stdout: rawOutput };
    }

    const record = asRecord(rawOutput);
    if (!record) {
        return { stdout: String(rawOutput) };
    }

    const out: UnknownRecord = { ...record };

    if (typeof out.stdout !== 'string') {
        const outputBlocks = extractTextFromContentBlocks(out.output);
        const contentBlocks = typeof out.content === 'string' ? out.content : extractTextFromContentBlocks(out.content);
        const metadata = asRecord(out.metadata);
        const candidate =
            typeof out.output === 'string'
                ? out.output
                : outputBlocks != null
                    ? outputBlocks
                    : contentBlocks != null
                        ? contentBlocks
                    : typeof metadata?.output === 'string'
                    ? metadata.output
                    : typeof out.formatted_output === 'string'
                ? out.formatted_output
                : typeof out.aggregated_output === 'string'
                    ? out.aggregated_output
                    : null;
        if (candidate != null) out.stdout = candidate;
    }

    if (typeof out.stdout === 'string') {
        const extracted = extractTaggedReturnCodeOutput(out.stdout);
        if (extracted) {
            if (typeof extracted.stdout === 'string') out.stdout = extracted.stdout;
            if (typeof extracted.exit_code === 'number' && typeof out.exit_code !== 'number') out.exit_code = extracted.exit_code;
        }
    }

    if (typeof out.stderr !== 'string') {
        if (typeof out.error === 'string' && out.error.trim().length > 0) {
            out.stderr = out.error;
        }
    }

    const exitCode =
        typeof out.exit_code === 'number'
            ? out.exit_code
            : typeof out.exitCode === 'number'
                ? out.exitCode
                : typeof (asRecord(out.metadata)?.exit) === 'number'
                    ? (asRecord(out.metadata)?.exit as number)
                : null;
    if (exitCode != null) out.exit_code = exitCode;

    return out;
}
