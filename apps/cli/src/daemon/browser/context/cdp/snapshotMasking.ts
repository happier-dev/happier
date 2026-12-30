import { browserSensitiveFieldMarkers, isBrowserSensitiveField, isBrowserSensitiveTextStyle } from '@happier-dev/protocol/browser/context/sensitiveFieldRule';
import { addBrowserSensitiveTextForms, createBrowserTextMasker } from '@happier-dev/protocol/browser/context/textMasking';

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
    hasSensitiveScreenshotContent: boolean;
    values: readonly string[];
    sensitiveBackendNodeIds: ReadonlySet<number>;
    editableBackendNodeIds: ReadonlyMap<number, boolean>;
}>;

export async function captureSnapshotMasking(
    dispatch: (method: string, params: Record<string, unknown>) => Promise<unknown>,
): Promise<SnapshotMasking> {
    return readSnapshotMasking(await dispatch('DOMSnapshot.captureSnapshot', {
        computedStyles: ['-webkit-text-security'],
    }));
}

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
    let hasSensitiveScreenshotContent = false;
    const strings = census.strings;
    const stringAt = (index: number): string => {
        if (index === -1) return '';
        const text = strings[index];
        if (text === undefined) failCensus();
        return text;
    };
    const add = (text: string) => {
        if (text.length > 0) hasSensitiveScreenshotContent = true;
        addBrowserSensitiveTextForms(values, text);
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
            let nameAttr: string | undefined;
            let idAttr: string | undefined;
            let labelAttr: string | undefined;
            let valueAttr: string | undefined;
            let marked = false;
            let textbox = false;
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
                else if (attrName === 'name') nameAttr = attrValue;
                else if (attrName === 'id') idAttr = attrValue;
                else if (attrName === 'aria-label') labelAttr = attrValue;
                else if (attrName === 'role') textbox = attrValue === 'textbox';
                else if (attrName === 'value') valueAttr = attrValue;
                else if (browserSensitiveFieldMarkers.includes(attrName)) marked = true;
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

            if (isBrowserSensitiveField({ tag, type: typeAttr, autocomplete: autocompleteAttr, name: nameAttr, id: idAttr,
                label: labelAttr, editable: textbox || contentEditable[i] === 1, marked })) {
                if (tag !== 'input' || typeLower !== 'password' || marked) hasSensitiveScreenshotContent = true;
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
            if (isBrowserSensitiveTextStyle(security)) {
                // Chromium also applies text security to native password inputs. Their
                // current input value is read below, alongside other sensitive content.
                if (sensitive[nodeIndex] === 0) {
                    hasSensitiveScreenshotContent = true;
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
    return { hasSensitiveFields, hasSensitiveScreenshotContent, values: [...values].sort(),
        sensitiveBackendNodeIds, editableBackendNodeIds };
}

export function snapshotTextMasker(masking: SnapshotMasking): (text: string) => string {
    return createBrowserTextMasker(masking.values);
}
