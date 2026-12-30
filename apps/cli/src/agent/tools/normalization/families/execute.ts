import { formatShellArgv } from '@happier-dev/protocol/activity/shellCommand';
import { parseHappierToolsShellBridgeCommand } from '@happier-dev/protocol/tools/happierToolsShellBridge';

type UnknownRecord = Record<string, unknown>;

const LEGACY_COMMAND_RESULT_RE = /^\s*<return-code>\s*([0-9]+)\s*<\/return-code>\s*<output>\s*([\s\S]*?)\s*<\/output>\s*$/i;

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

function extractTaggedReturnCodeOutput(value: string): { stdout: string; exit_code?: number } | null {
    // Decode the entire legacy carrier. Partial tags can occur in ordinary stdout.
    const match = LEGACY_COMMAND_RESULT_RE.exec(value);
    if (!match) return null;
    const exitCode = Number.parseInt(match[1], 10);
    return { stdout: match[2], ...(Number.isFinite(exitCode) ? { exit_code: exitCode } : {}) };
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
        if (extracted) return { ...extracted, output: rawOutput };
        return { stdout: rawOutput };
    }

    const record = asRecord(rawOutput);
    if (!record) {
        return { stdout: String(rawOutput) };
    }

    const out: UnknownRecord = { ...record };

    const structured = asRecord(out.structuredContent);
    if (typeof out.stdout !== 'string') {
        const outputBlocks = extractTextFromContentBlocks(out.output);
        const contentBlocks = typeof out.content === 'string' ? out.content : extractTextFromContentBlocks(out.content);
        const metadata = asRecord(out.metadata);
        const candidate = [
            out.output, outputBlocks, contentBlocks, structured?.output, metadata?.output,
            out.formatted_output, out.aggregated_output,
        ].find((value): value is string => typeof value === 'string');
        if (candidate != null) {
            const extracted = extractTaggedReturnCodeOutput(candidate);
            out.stdout = extracted?.stdout ?? candidate;
            if (typeof extracted?.exit_code === 'number' && typeof out.exit_code !== 'number') out.exit_code = extracted.exit_code;
        }
    }

    if (typeof out.stderr !== 'string') {
        if (typeof out.error === 'string' && out.error.trim().length > 0) {
            out.stderr = out.error;
        }
    }

    const exitCode = [out.exit_code, out.exitCode, structured?.exit_code, asRecord(out.metadata)?.exit]
        .find((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (exitCode != null) out.exit_code = exitCode;

    return out;
}
