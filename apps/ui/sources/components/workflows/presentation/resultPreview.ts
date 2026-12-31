import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readWorkflowReturnedResultTextV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

/**
 * Single owner of workflow agent result/summary normalization (U-9/#11/U-20).
 *
 * Provider-produced agent results arrive as opaque strings: sometimes a JSON payload, sometimes
 * markdown-ish prose, sometimes a huge dump. Both the transcript workflow card and the work-state
 * popover render agent detail through the SAME renderer, so normalization lives here (one owner)
 * instead of being re-derived per surface.
 *
 * Contract: a raw string becomes `{ kind, display }`. JSON objects and arrays are pretty-printed
 * unless they contain a number outside the safe integer range, which keeps the original text.
 * Other input is trimmed text. Normalization preserves the complete value;
 * collapsed reading is a presentation concern via `clampPreviewLines` and the preview viewport.
 */

export type NormalizedResultPreview = Readonly<{
    kind: 'json' | 'text';
    display: string;
}>;

export function normalizeResultPreview(raw: string): NormalizedResultPreview {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return { kind: 'text', display: '' };

    const looksJson = trimmed.startsWith('{') || trimmed.startsWith('[');
    if (looksJson) {
        try {
            const parsed: unknown = JSON.parse(trimmed);
            if (parsed !== null && typeof parsed === 'object') {
                let hasUnsafeNumber = false;
                const formatted = JSON.stringify(parsed, (_key, value: unknown) => {
                    if (typeof value === 'number' && Math.abs(value) > Number.MAX_SAFE_INTEGER) {
                        hasUnsafeNumber = true;
                    }
                    return value;
                }, 2);
                return { kind: 'json', display: hasUnsafeNumber ? raw : formatted };
            }
        } catch {
            // Not valid JSON — fall through to text handling.
        }
    }

    return { kind: 'text', display: trimmed };
}

/** The selected Run output is nullable before it becomes display text. A result that carries a report reads as that report. */
export function normalizeWorkflowRunResultPreview(value: JsonValue | undefined): NormalizedResultPreview | null {
    if (value === null || value === undefined) return null;
    return normalizeResultPreview(readWorkflowReturnedResultTextV1(value) ?? JSON.stringify(value));
}

export type ClampedPreviewLines = Readonly<{
    text: string;
    clamped: boolean;
    hiddenLines: number;
}>;

/** Default per-preview line budget before the collapsed body shows a "Show more" affordance. */
export const RESULT_PREVIEW_MAX_LINES = 6;

/**
 * Presentation-owned line clamp: keep the first `maxLines` lines and report how many were hidden so
 * the UI can offer a local "Show more" expand without re-parsing the payload.
 */
export function clampPreviewLines(text: string, maxLines: number = RESULT_PREVIEW_MAX_LINES): ClampedPreviewLines {
    const lines = text.split('\n');
    if (lines.length <= maxLines) return { text, clamped: false, hiddenLines: 0 };
    return {
        text: lines.slice(0, maxLines).join('\n'),
        clamped: true,
        hiddenLines: lines.length - maxLines,
    };
}
