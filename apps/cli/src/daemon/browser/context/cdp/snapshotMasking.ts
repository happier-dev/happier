const SOFT_CHARS_RE = /[\u200b\u00ad]/gu;
const WHITESPACE_RE = /\s+/gu;
const TOKEN_SPLIT_RE = /\s+/u;
const REGEX_ESCAPE_RE = /[.*+?^${}()|[\]\\]/gu;
// Keep each compiled RegExp alternation well under V8 Irregexp bytecode limits.
const MAX_REGEX_BATCH_CHARS = 16_384;
const MASK_REPLACEMENT = '[MASKED]';

type RareStrings = Readonly<{ index: readonly number[]; value: readonly number[] }>;
type CensusDocument = Readonly<{
    nodes: Readonly<{
        parentIndex: readonly number[];
        backendNodeId: readonly number[];
        nodeName: readonly number[];
        nodeValue: readonly number[];
        attributes: readonly (readonly number[])[];
        inputValue?: RareStrings;
        textValue?: RareStrings;
    }>;
    layout: Readonly<{
        nodeIndex: readonly number[];
        styles: readonly (readonly number[])[];
    }>;
}>;
type Census = Readonly<{
    strings: readonly string[];
    documents: readonly CensusDocument[];
}>;

export type SnapshotMasking = Readonly<{
    hasSensitiveFields: boolean;
    values: readonly string[];
    sensitiveBackendNodeIds: ReadonlySet<number>;
    editableBackendNodeIds: ReadonlyMap<number, boolean>;
}>;

function failCensus(): never {
    throw new Error('Incomplete browser privacy census');
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function assertIntArray(value: unknown): readonly number[] {
    if (!Array.isArray(value)) failCensus();
    for (let i = 0; i < value.length; i += 1) {
        if (typeof value[i] !== 'number' || !Number.isInteger(value[i])) failCensus();
    }
    return value as readonly number[];
}

function assertIntArrayList(value: unknown): readonly (readonly number[])[] {
    if (!Array.isArray(value)) failCensus();
    for (let i = 0; i < value.length; i += 1) {
        assertIntArray(value[i]);
    }
    return value as readonly (readonly number[])[];
}

function assertOptionalRareStrings(value: unknown): RareStrings | undefined {
    if (value === undefined) return undefined;
    if (!isRecord(value)) failCensus();
    const index = assertIntArray(value.index);
    const val = assertIntArray(value.value);
    if (index.length !== val.length) failCensus();
    return { index, value: val };
}

// Structural boundary check over Chromium's DOMSnapshot.captureSnapshot payload
// (flattened shadow DOM, child documents, and computed styles) without per-element Zod cloning.
function parseCensus(value: unknown): Census {
    if (!isRecord(value)) failCensus();
    const rawStrings = value.strings;
    if (!Array.isArray(rawStrings)) failCensus();
    for (let i = 0; i < rawStrings.length; i += 1) {
        if (typeof rawStrings[i] !== 'string') failCensus();
    }
    const rawDocuments = value.documents;
    if (!Array.isArray(rawDocuments) || rawDocuments.length === 0) failCensus();
    const documents: CensusDocument[] = new Array(rawDocuments.length);
    for (let i = 0; i < rawDocuments.length; i += 1) {
        const doc = rawDocuments[i];
        if (!isRecord(doc) || !isRecord(doc.nodes) || !isRecord(doc.layout)) failCensus();
        const nodes = doc.nodes;
        const layout = doc.layout;
        const parentIndex = assertIntArray(nodes.parentIndex);
        const backendNodeId = assertIntArray(nodes.backendNodeId);
        const nodeName = assertIntArray(nodes.nodeName);
        const nodeValue = assertIntArray(nodes.nodeValue);
        const attributes = assertIntArrayList(nodes.attributes);
        const inputValue = assertOptionalRareStrings(nodes.inputValue);
        const textValue = assertOptionalRareStrings(nodes.textValue);
        const nodeIndex = assertIntArray(layout.nodeIndex);
        const styles = assertIntArrayList(layout.styles);
        const count = nodeName.length;
        if (parentIndex.length !== count || backendNodeId.length !== count || nodeValue.length !== count
            || attributes.length !== count || nodeIndex.length !== styles.length) {
            failCensus();
        }
        documents[i] = {
            nodes: { parentIndex, backendNodeId, nodeName, nodeValue, attributes, inputValue, textValue },
            layout: { nodeIndex, styles },
        };
    }
    return { strings: rawStrings as readonly string[], documents };
}

/** One privacy census per boundary, never one CDP request per field. Raw values stay in memory. */
export function readSnapshotMasking(value: unknown): SnapshotMasking {
    const census = parseCensus(value);
    const values = new Set<string>();
    const sensitiveBackendNodeIds = new Set<number>();
    const editableBackendNodeIds = new Map<number, boolean>();
    let hasSensitiveFields = false;
    const strings = census.strings;
    const stringAt = (index: number): string => {
        if (index === -1) return '';
        const text = strings[index];
        if (text === undefined) failCensus();
        return text;
    };
    const add = (text: string) => {
        if (text.length === 0) return;
        if (text.trim().length === 0) return;
        values.add(text);
        // AX normalizes whitespace/soft characters, while visible text can retain them.
        const normalized = text.replace(SOFT_CHARS_RE, '').replace(WHITESPACE_RE, ' ').trim();
        if (normalized.length > 0) values.add(normalized);
    };

    for (const { nodes, layout } of census.documents) {
        const count = nodes.nodeName.length;
        const sensitive = new Uint8Array(count);
        const contentEditable = new Uint8Array(count);
        let documentSensitiveCount = 0;

        for (let i = 0; i < count; i += 1) {
            const parent = nodes.parentIndex[i]!;
            if (parent >= i || parent < -1) failCensus();
            const raw = nodes.attributes[i]!;
            if (raw.length % 2 !== 0) failCensus();

            let contenteditableAttr: string | undefined;
            let typeAttr: string | undefined;
            let autocompleteAttr: string | undefined;
            let valueAttr: string | undefined;
            let hasReadonly = false;
            let hasDisabled = false;
            for (let j = 0; j < raw.length; j += 2) {
                const attrName = stringAt(raw[j]!).toLowerCase();
                const attrValue = stringAt(raw[j + 1]!);
                if (attrName === 'contenteditable') contenteditableAttr = attrValue;
                else if (attrName === 'type') typeAttr = attrValue;
                else if (attrName === 'readonly') hasReadonly = true;
                else if (attrName === 'disabled') hasDisabled = true;
                else if (attrName === 'autocomplete') autocompleteAttr = attrValue;
                else if (attrName === 'value') valueAttr = attrValue;
            }

            const contenteditable = contenteditableAttr?.toLowerCase();
            if (contenteditable === '' || contenteditable === 'true' || contenteditable === 'plaintext-only'
                || (contenteditable !== 'false' && parent >= 0 && contentEditable[parent] === 1)) {
                contentEditable[i] = 1;
            }

            const tag = stringAt(nodes.nodeName[i]!).toLowerCase();
            const typeLower = typeAttr !== undefined ? typeAttr.toLowerCase() : 'text';
            const textInput = tag === 'input' && (
                typeLower === 'text' || typeLower === 'search' || typeLower === 'email'
                || typeLower === 'url' || typeLower === 'tel'
            );
            editableBackendNodeIds.set(
                nodes.backendNodeId[i]!,
                !hasReadonly && !hasDisabled && (textInput || tag === 'textarea' || contentEditable[i] === 1),
            );

            const isPassword = typeLower === 'password';
            const isOtp = autocompleteAttr !== undefined
                && autocompleteAttr.toLowerCase().split(TOKEN_SPLIT_RE).includes('one-time-code');
            if (isPassword || isOtp) {
                if (sensitive[i] === 0) {
                    sensitive[i] = 1;
                    documentSensitiveCount += 1;
                }
                if (valueAttr !== undefined) add(valueAttr);
            }
        }

        for (let i = 0; i < layout.nodeIndex.length; i += 1) {
            const nodeIndex = layout.nodeIndex[i]!;
            if (nodeIndex < 0 || nodeIndex >= count) failCensus();
            const style = layout.styles[i]!;
            // Chromium's document LayoutView has no Element/computed style.
            if (style.length === 0 && nodes.parentIndex[nodeIndex] === -1
                && stringAt(nodes.nodeName[nodeIndex]!) === '#document') continue;
            if (style.length !== 1) failCensus();
            const security = stringAt(style[0]!);
            if (security && security !== 'none') {
                if (sensitive[nodeIndex] === 0) {
                    sensitive[nodeIndex] = 1;
                    documentSensitiveCount += 1;
                }
            }
        }

        if (documentSensitiveCount === 0) {
            for (const rare of [nodes.inputValue, nodes.textValue]) {
                if (!rare) continue;
                for (let i = 0; i < rare.index.length; i += 1) {
                    const idx = rare.index[i]!;
                    if (idx < 0 || idx >= count) failCensus();
                }
            }
            continue;
        }
        hasSensitiveFields = true;

        // Parent indices precede descendants in Chromium's flattened DOM. Inherited
        // masking protects text nodes inside a CSS-masked contenteditable as well.
        // Join descendant text once per sensitive subtree root in O(N) rather than
        // O(K * depth) across every intermediate ancestor.
        const sensitiveRoot = new Int32Array(count).fill(-1);
        const rootTextParts = new Map<number, string[]>();
        for (let i = 0; i < count; i += 1) {
            const parent = nodes.parentIndex[i]!;
            if (parent >= 0 && sensitive[parent] === 1) {
                sensitive[i] = 1;
                sensitiveRoot[i] = sensitiveRoot[parent]!;
            } else if (sensitive[i] === 1) {
                sensitiveRoot[i] = i;
            }
            if (sensitive[i] === 0) continue;
            sensitiveBackendNodeIds.add(nodes.backendNodeId[i]!);
            const text = stringAt(nodes.nodeValue[i]!);
            if (text.length > 0) {
                add(text);
                const root = sensitiveRoot[i]!;
                let parts = rootTextParts.get(root);
                if (!parts) {
                    parts = [];
                    rootTextParts.set(root, parts);
                }
                parts.push(text);
            }
            const raw = nodes.attributes[i]!;
            for (let j = 0; j < raw.length; j += 2) {
                if (stringAt(raw[j]!).toLowerCase() === 'value') add(stringAt(raw[j + 1]!));
            }
        }
        // Text split across descendants also appears joined in AX names and innerText.
        for (const parts of rootTextParts.values()) {
            if (parts.length > 1) add(parts.join(''));
        }
        for (const rare of [nodes.inputValue, nodes.textValue]) {
            if (!rare) continue;
            for (let i = 0; i < rare.index.length; i += 1) {
                const idx = rare.index[i]!;
                if (idx < 0 || idx >= count) failCensus();
                if (sensitive[idx] === 1) add(stringAt(rare.value[i]!));
            }
        }
    }
    return { hasSensitiveFields, values: [...values].sort(), sensitiveBackendNodeIds, editableBackendNodeIds };
}

function escapeRegExp(text: string): string {
    return text.replace(REGEX_ESCAPE_RE, '\\$&');
}

/** Redact before whitespace normalization or any downstream truncation. */
export function snapshotTextMasker(masking: SnapshotMasking): (text: string) => string {
    if (masking.values.length === 0) return text => text;
    const sorted = [...masking.values]
        .filter(value => value.length > 0)
        .sort((a, b) => b.length - a.length);
    if (sorted.length === 0) return text => text;

    if (sorted.length === 1) {
        const single = sorted[0]!;
        return text => (text.length < single.length ? text : text.replaceAll(single, MASK_REPLACEMENT));
    }

    const minLength = sorted[sorted.length - 1]!.length;
    const regexBatches: RegExp[] = [];
    const literalPatterns: string[] = [];
    let currentBatch: string[] = [];
    let currentBatchChars = 0;

    const flushBatch = () => {
        if (currentBatch.length === 0) return;
        regexBatches.push(new RegExp(currentBatch.join('|'), 'gu'));
        currentBatch = [];
        currentBatchChars = 0;
    };

    for (let i = 0; i < sorted.length; i += 1) {
        const value = sorted[i]!;
        const escaped = escapeRegExp(value);
        if (escaped.length > MAX_REGEX_BATCH_CHARS) {
            literalPatterns.push(value);
            continue;
        }
        const added = currentBatch.length === 0 ? escaped.length : escaped.length + 1;
        if (currentBatchChars + added > MAX_REGEX_BATCH_CHARS) {
            flushBatch();
        }
        currentBatch.push(escaped);
        currentBatchChars += currentBatch.length === 1 ? escaped.length : escaped.length + 1;
    }
    flushBatch();

    if (regexBatches.length === 1 && literalPatterns.length === 0) {
        const singleRegex = regexBatches[0]!;
        return text => (text.length < minLength ? text : text.replace(singleRegex, MASK_REPLACEMENT));
    }

    return text => {
        if (text.length < minLength) return text;
        const starts: number[] = [];
        const ends: number[] = [];

        for (let i = 0; i < literalPatterns.length; i += 1) {
            const literal = literalPatterns[i]!;
            if (text.length < literal.length) continue;
            let from = 0;
            while (from <= text.length - literal.length) {
                const idx = text.indexOf(literal, from);
                if (idx < 0) break;
                starts.push(idx);
                ends.push(idx + literal.length);
                from = idx + literal.length;
            }
        }

        for (let i = 0; i < regexBatches.length; i += 1) {
            const regex = regexBatches[i]!;
            regex.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = regex.exec(text)) !== null) {
                const matchLen = match[0].length;
                if (matchLen === 0) {
                    regex.lastIndex += 1;
                    continue;
                }
                starts.push(match.index);
                ends.push(match.index + matchLen);
            }
        }

        if (starts.length === 0) return text;
        if (starts.length === 1) {
            return text.slice(0, starts[0]!) + MASK_REPLACEMENT + text.slice(ends[0]!);
        }

        const order = new Array<number>(starts.length);
        for (let i = 0; i < starts.length; i += 1) order[i] = i;
        order.sort((a, b) => (starts[a]! - starts[b]!) || (ends[b]! - ends[a]!));

        let result = '';
        let cursor = 0;
        let activeStart = -1;
        let activeEnd = -1;
        for (let i = 0; i < order.length; i += 1) {
            const idx = order[i]!;
            const start = starts[idx]!;
            const end = ends[idx]!;
            if (activeStart === -1) {
                activeStart = start;
                activeEnd = end;
            } else if (start < activeEnd) {
                // Merge overlapping spans so no tail of an overlapping secret leaks.
                if (end > activeEnd) activeEnd = end;
            } else {
                result += text.slice(cursor, activeStart) + MASK_REPLACEMENT;
                cursor = activeEnd;
                activeStart = start;
                activeEnd = end;
            }
        }
        if (activeStart !== -1) {
            result += text.slice(cursor, activeStart) + MASK_REPLACEMENT;
            cursor = activeEnd;
        }
        return result + text.slice(cursor);
    };
}
