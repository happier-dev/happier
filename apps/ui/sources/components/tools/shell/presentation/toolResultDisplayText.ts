import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { resolveToolEnvelopeMeta } from '@happier-dev/protocol/tools/v2/meta';
import { extractStdStreams } from '@happier-dev/session-core/tools';
import { parseToolUseError } from '@/utils/errors/toolErrorParser';

function asRecord(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function readText(value: unknown): string | null {
    return typeof value === 'string' ? value.trim() || null : null;
}

export function readResultTextFields(result: Readonly<Record<string, unknown>>): string | null {
    return [result.text, result.message, result.result, result.output]
        .find((value): value is string => typeof value === 'string' && Boolean(value.trim())) ?? null;
}

export function resolveToolResultPreview(result: unknown): string | null {
    if (typeof result === 'string') return result;
    const record = asRecord(result);
    if (!record) return readAcpToolResultText(result);
    const streams = extractStdStreams(record);
    return [streams?.stdout, streams?.stderr].find((text) => text?.trim()) ?? readResultTextFields(record)
        ?? readAcpToolResultText(record);
}

function readContentText(value: unknown, shape: 'tool' | 'acp' = 'tool'): string | null {
    if (!Array.isArray(value)) return shape === 'tool' ? readText(value) : null;
    const lines: string[] = [];
    for (const block of value) {
        let record = asRecord(block);
        if (record?.type === 'content' && Object.keys(record).every((key) => key === 'type' || key === 'content')) {
            record = asRecord(record.content);
        } else if (shape === 'acp') {
            return null;
        }
        if (!record || record.type !== 'text' || typeof record.text !== 'string'
            || Object.keys(record).some(key => key !== 'type' && key !== 'text')) return null;
        lines.push(record.text);
    }
    return readText(lines.join('\n'));
}

export function readAcpToolResultText(result: unknown): string | null {
    // External replay delivers native blocks, import may put those blocks in value,
    // and live tool events put them in output beside ACP metadata.
    if (Array.isArray(result)) return readContentText(result, 'acp');
    const record = asRecord(result);
    if (!record) return null;
    const slot = asRecord(record._acp) && record.output !== undefined ? 'output'
        : Array.isArray(record.value) && resolveToolEnvelopeMeta(record)?.protocol === 'acp' ? 'value' : null;
    if (!slot || Object.keys(record).some((key) => key !== slot
        && key !== '_acp' && key !== '_happier' && key !== '_happy' && key !== '_mcp')) return null;
    const output = record[slot];
    if (slot === 'output' && typeof output === 'string' && output.trim()) return output;
    return readContentText(output, 'acp');
}

function withoutErrorPrefix(text: string): string {
    return text.replace(/^error:\s*/i, '').trim();
}

function onlyRepeatsReason(record: Record<string, unknown>, reason: string): boolean {
    // Metadata and textual mirrors can be omitted from the reason. Keep independent result fields
    // and non-text content available in the expanded body.
    return Object.entries(record).every(([key, value]) => {
        switch (key) {
            case '_happier':
            case '_happy':
            case '_acp':
            case '_mcp':
                return true;
            case 'content':
            case 'output':
            case 'tool_use_result': {
                const text = readContentText(value);
                return text !== null && withoutErrorPrefix(text) === reason;
            }
            case 'error':
            case 'errorMessage':
            case 'message': {
                const text = readText(value);
                return text !== null && withoutErrorPrefix(text) === reason;
            }
            case 'file': {
                const file = asRecord(value);
                return file !== null && Object.keys(file).length === 1 && readText(file.content) === reason;
            }
            default:
                return false;
        }
    });
}

export function readToolFailure(result: unknown, parsed = parseToolUseError(result)) {
    const typedReason = parsed.errorMessage;
    const acpText = typedReason === null ? readAcpToolResultText(result) : null;
    const acpReason = acpText === null ? null : withoutErrorPrefix(acpText);
    if (acpReason) return { text: acpReason, reasonOnly: true, typedReason };
    const record = asRecord(result);
    if (!record) {
        const text = readText(result);
        return { text: typedReason ?? (text && withoutErrorPrefix(text)), reasonOnly: false, typedReason };
    }

    const nativeText = readText(record.tool_use_result);
    const nativeError = nativeText && /^error:/i.test(nativeText) ? withoutErrorPrefix(nativeText) : null;
    const content = readContentText(record.content);
    const text = typedReason ?? nativeError ?? readText(record.error) ?? readText(asRecord(record.error)?.message)
        ?? readText(record.message) ?? content ?? readContentText(record.output);
    const reason = text && withoutErrorPrefix(text);
    if (reason && typeof maybeParseJson(reason) !== 'object' && onlyRepeatsReason(record, reason)) {
        return { text: reason, reasonOnly: true, typedReason };
    }
    return { text, reasonOnly: false, typedReason };
}

export function resolveToolFailureReason(result: unknown): string | null {
    return readToolFailure(result).text;
}

export function formatRawResult(result: unknown): string {
    return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
}

export function resolveToolErrorDetailsDisplay(result: unknown): Readonly<{ text: string; reasonOnly: boolean }> {
    const failure = readToolFailure(result);
    return failure.reasonOnly && failure.text
        ? { text: failure.text, reasonOnly: true }
        : { text: formatRawResult(result), reasonOnly: false };
}
