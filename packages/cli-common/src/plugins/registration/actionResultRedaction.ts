import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { projectTargetActionDiagnosticIssue, type TargetActionDiagnosticConfidentiality } from './actionDiagnosticRedaction.js';

const isJsonArray = (candidate: JsonValue): candidate is readonly JsonValue[] => Array.isArray(candidate);

/**
 * Projects already-admitted JSON through the invocation's existing redactor.
 * Admission remains with the Action/MCP owner. An iterative work list preserves
 * valid deep results without introducing a depth quota or call-stack boundary.
 */
export function redactPluginInvocationResultData(
    value: JsonValue,
    redact: (value: string) => string,
    confidentiality?: TargetActionDiagnosticConfidentiality,
): JsonValue {
    const confidentialPaths = new Set(confidentiality?.paths);
    type Frame = { path: readonly string[]; index: number } & (
        { kind: 'array'; source: readonly JsonValue[]; copy?: JsonValue[] }
        | { kind: 'record'; source: Readonly<Record<string, JsonValue>>; entries: [string, JsonValue][];
            redactedKey: string; copy?: Record<string, JsonValue> }
    );
    const pending: Frame[] = [];
    let candidate = value;
    let path: readonly string[] = [];
    let frame: Frame | undefined;
    let projected: JsonValue = null;

    // Keep a container's original entries until a key or child changes. The
    // stack carries only the current branch, including for deeply nested JSON.
    for (;;) {
        if (!frame) {
            const inDetails = path[0] === 'details';
            if (inDetails && confidentialPaths.has(path.slice(1).join('.'))) {
                projected = '[REDACTED]';
            } else {
                const issue = inDetails && confidentiality ? projectTargetActionDiagnosticIssue(candidate, confidentiality) : null;
                const source = issue ? { path: [...issue.path], code: issue.code, message: issue.message } : candidate;
                if (typeof source === 'string') projected = redact(source);
                else if (source === null || typeof source !== 'object') projected = source;
                else {
                    const redactWholeLeafValue = inDetails && confidentialPaths.has([...path.slice(1), 'value'].join('.'));
                    const leaf = redactWholeLeafValue ? undefined : projectRedactedTypedLeaf(source, redact);
                    if (leaf !== undefined) projected = leaf;
                    else if (isJsonArray(source)) frame = { kind: 'array', source, path, index: 0 };
                    else frame = { kind: 'record', source, path, index: 0, entries: Object.entries(source), redactedKey: '' };
                }
            }
        }
        if (frame) {
            const index = frame.index;
            const length = frame.kind === 'array' ? frame.source.length : frame.entries.length;
            if (index < length) {
                path = frame.path;
                if (frame.kind === 'array') {
                    candidate = frame.source[index]!;
                    if (confidentialPaths.size > 0) path = [...path, String(index)];
                } else {
                    const [key, value] = frame.entries[index]!;
                    frame.redactedKey = redact(key);
                    candidate = value;
                    if (confidentialPaths.size > 0) path = [...path, key];
                }
                pending.push(frame);
                frame = undefined;
                continue;
            }
            projected = frame.copy ?? frame.source;
        }
        frame = pending.pop();
        if (!frame) return projected;
        const index = frame.index++;
        if (frame.kind === 'array') {
            if (!frame.copy && frame.source[index] !== projected) frame.copy = frame.source.slice(0, index);
            if (frame.copy) frame.copy[index] = projected;
        } else {
            const [key, previousValue] = frame.entries[index]!;
            if (!frame.copy && (key !== frame.redactedKey || previousValue !== projected)) {
                frame.copy = Object.fromEntries(frame.entries.slice(0, index));
            }
            if (frame.copy) Object.defineProperty(frame.copy, frame.redactedKey, {
                value: projected, enumerable: true, configurable: true, writable: true,
            });
        }
    }
}

/**
 * A typed leaf ({ type, value }) constrains its value's format by its tag. When the redactor
 * replaces part of a non-text leaf's value, keeping that tag would publish an invalid value,
 * so the leaf becomes the plain text carrying the redacted string. Text leaves keep their shape.
 */
function projectRedactedTypedLeaf(candidate: JsonValue, redact: (value: string) => string): JsonValue | undefined {
    if (isJsonArray(candidate) || candidate === null || typeof candidate !== 'object') return undefined;
    const { type, value } = candidate;
    if (typeof type !== 'string' || typeof value !== 'string') return undefined;
    if (type === 'text' && Object.keys(candidate).length === 2) return undefined;
    const redacted = redact(value);
    return redacted === value ? undefined : { type: 'text', value: redacted };
}
