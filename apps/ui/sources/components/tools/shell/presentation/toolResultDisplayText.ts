import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { resolveToolEnvelopeMeta, UNANSWERED_TOOL_RESULT_ERROR } from '@happier-dev/protocol/tools/v2/meta';
import { extractStdStreams } from '@happier-dev/session-core/tools';
import { t } from '@/text';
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

export function readToolResultTextPart(block: unknown, shape: 'tool' | 'acp' = 'tool'): string | null {
    let record = asRecord(block);
    if (record?.type === 'content' && Object.keys(record).every((key) => key === 'type' || key === 'content')) {
        record = asRecord(record.content);
    } else if (shape === 'acp') {
        return null;
    }
    if (!record || record.type !== 'text' || typeof record.text !== 'string'
        || Object.keys(record).some(key => key !== 'type' && key !== 'text')) return null;
    return record.text;
}

function readContentParts(value: unknown, shape: 'tool' | 'acp'): string[] | null {
    if (!Array.isArray(value)) return shape === 'tool' && typeof value === 'string' ? [value] : null;
    const lines: string[] = [];
    for (const block of value) {
        const text = readToolResultTextPart(block, shape);
        if (text === null) return null;
        lines.push(text);
    }
    return lines;
}

function readContentText(value: unknown, shape: 'tool' | 'acp' = 'tool'): string | null {
    return readContentParts(value, shape)?.join('\n').trim() ?? null;
}

export function readAcpToolResultText(result: unknown): string | null {
    // External replay delivers native blocks, import may put those blocks in value,
    // and live tool events put them in output beside ACP metadata.
    if (Array.isArray(result)) return readContentText(result, 'acp') || null;
    const record = asRecord(result);
    if (!record) return null;
    const slot = asRecord(record._acp) && record.output !== undefined ? 'output'
        : Array.isArray(record.value) && resolveToolEnvelopeMeta(record)?.protocol === 'acp' ? 'value' : null;
    if (!slot || Object.keys(record).some((key) => key !== slot
        && key !== '_acp' && key !== '_happier' && key !== '_happy' && key !== '_mcp')) return null;
    const output = record[slot];
    if (slot === 'output' && typeof output === 'string' && output.trim()) return output;
    return readContentText(output, 'acp') || null;
}

function withoutErrorPrefix(text: string): string {
    return text.replace(/^error:\s*/i, '').trim();
}

function readNativeMcpResultParts(value: unknown): string[] | null {
    const record = asRecord(value);
    if (!record || Object.entries(record).some(([key, field]) =>
        key !== 'content' && key !== '_meta' && !(key === 'isError' && field === true))) return null;
    return record.content === undefined ? [] : readContentParts(record.content, 'tool');
}

function onlyRepeatsReason(
    record: Record<string, unknown>, reason: string, nativeMcpText: string | null, contentPreview: string | null,
): boolean {
    // Metadata and textual mirrors can be omitted from the reason. Keep independent result fields
    // and non-text content available in the expanded body.
    return Object.entries(record).every(([key, value]) => {
        switch (key) {
            case '_happier':
            case '_happy':
            case '_acp':
            case '_mcp':
            case '_meta':
                return true;
            case 'isError':
                return value === true;
            case 'content': {
                const text = readContentText(value);
                return text !== null && (withoutErrorPrefix(text) === reason || contentPreview === text);
            }
            case 'output':
            case 'tool_use_result': {
                const text = key === 'tool_use_result' && nativeMcpText !== null ? nativeMcpText : readContentText(value);
                return text !== null && withoutErrorPrefix(text) === reason;
            }
            case 'error':
            case 'errorMessage':
            case 'message': {
                return typeof value === 'string' && withoutErrorPrefix(value.trim()) === reason;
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
    if (record?.errorCode === 'opencode_background_shell_restarted') {
        return { text: t('toolView.backgroundCommandRestarted'), reasonOnly: true, typedReason };
    }
    if (record?.error === UNANSWERED_TOOL_RESULT_ERROR) {
        return { text: t('toolView.turnEndedWithoutResult'), reasonOnly: true, typedReason };
    }
    if (!record) {
        const text = typedReason ?? (typeof result === 'string' ? withoutErrorPrefix(result.trim()) : null);
        const reasonOnly = typeof result === 'string' && !parsed.isToolUseError && typeof maybeParseJson(text) !== 'object';
        return { text: text || null, reasonOnly, typedReason };
    }

    const nativeText = readText(record.tool_use_result);
    const nativeError = nativeText && /^error:/i.test(nativeText) ? withoutErrorPrefix(nativeText) : null;
    const nativeMcpParts = readNativeMcpResultParts(record.tool_use_result);
    const nativeMcpText = nativeMcpParts?.join('\n').trim() ?? null;
    const nativeMcpReason = withoutErrorPrefix(nativeMcpText ?? '');
    const content = readContentText(record.content);
    const contentReason = withoutErrorPrefix(content ?? '');
    // Claude can put a preview or the concatenated MCP blocks in the outer content.
    const contentMirrorsMcp = nativeMcpParts !== null && (
        !contentReason || nativeMcpReason.startsWith(contentReason + '\n')
        || contentReason === withoutErrorPrefix(nativeMcpParts.join('').trim())
    );
    const displayContent = contentMirrorsMcp ? nativeMcpReason : content;
    const text = typedReason ?? nativeError ?? readText(record.error) ?? readText(asRecord(record.error)?.message)
        ?? readText(record.message) ?? (displayContent || nativeMcpReason || readContentText(record.output) || null);
    const reason = text ? withoutErrorPrefix(text) : '';
    if ((!reason || typeof maybeParseJson(reason) !== 'object')
        && onlyRepeatsReason(record, reason, nativeMcpText, contentMirrorsMcp && nativeMcpReason === reason ? content : null)) {
        return { text: reason || null, reasonOnly: true, typedReason };
    }
    return { text, reasonOnly: false, typedReason };
}

export function resolveToolFailureReason(result: unknown): string | null {
    return readToolFailure(result).text;
}

export function formatRawResult(result: unknown): string {
    return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
}

export function resolveToolErrorDetailsDisplay(
    result: unknown, failure = readToolFailure(result),
): Readonly<{ text: string; reasonOnly: boolean }> {
    return failure.reasonOnly
        ? { text: failure.text ?? t('common.error'), reasonOnly: true }
        : { text: formatRawResult(result), reasonOnly: false };
}
