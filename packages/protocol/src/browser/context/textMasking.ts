const REGEX_ESCAPE_RE = /[.*+?^${}()|[\]\\]/gu;
// Keep each compiled RegExp alternation well under V8 Irregexp bytecode limits.
const MAX_REGEX_BATCH_CHARS = 16_384;

export function addBrowserSensitiveTextForms(values: Set<string>, text: string | null | undefined): void {
    if (typeof text !== 'string') return;
    const trimmed = text.trim();
    if (trimmed.length === 0) return;
    values.add(text);
    values.add(trimmed);
    // Browser text projections can strip soft characters and collapse whitespace.
    const normalized = trimmed.replace(/[\u200b\u00ad]/gu, '').replace(/\s+/gu, ' ').trim();
    if (normalized.length > 0) values.add(normalized);
}

function escapeRegExp(text: string): string {
    return text.replace(REGEX_ESCAPE_RE, '\\$&');
}

/** Redact before whitespace normalization or any downstream truncation. */
export function createBrowserTextMasker(values: readonly string[], replacement = '[MASKED]'): (text: string) => string {
    if (values.length === 0) return text => text;
    const sorted = [...values]
        .filter(value => value.length > 0)
        .sort((a, b) => b.length - a.length);
    if (sorted.length === 0) return text => text;

    if (sorted.length === 1) {
        const single = sorted[0]!;
        return text => (text.length < single.length ? text : text.replaceAll(single, replacement));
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
        return text => (text.length < minLength ? text : text.replace(singleRegex, replacement));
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
            return text.slice(0, starts[0]!) + replacement + text.slice(ends[0]!);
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
                result += text.slice(cursor, activeStart) + replacement;
                cursor = activeEnd;
                activeStart = start;
                activeEnd = end;
            }
        }
        if (activeStart !== -1) {
            result += text.slice(cursor, activeStart) + replacement;
            cursor = activeEnd;
        }
        return result + text.slice(cursor);
    };
}

/** Extract the live and markup values protected by the browser field rule. */
export function collectBrowserSensitiveFieldValues(
    elements: Iterable<readonly [Element, Element | null]>,
    isSensitive: (element: Element) => boolean,
    addTextForms: typeof addBrowserSensitiveTextForms,
    values: Set<string>,
): void {
    const sensitiveElements = new WeakSet<Element>();
    for (const [element, parent] of elements) {
        const parentSensitive = parent !== null && sensitiveElements.has(parent);
        if (!parentSensitive && !isSensitive(element)) continue;
        sensitiveElements.add(element);
        const tag = element.tagName.toLowerCase();
        if ('value' in element && (tag === 'input' || tag === 'textarea' || tag === 'select') && typeof element.value === 'string') {
            addTextForms(values, element.value);
        }
        if (!parentSensitive || tag === 'option') {
            addTextForms(values, element.textContent);
        } else {
            for (const child of element.childNodes) {
                if (child.nodeType === 3) addTextForms(values, child.nodeValue);
            }
        }
        if (tag === 'option') addTextForms(values, element.getAttribute('label'));
        addTextForms(values, element.getAttribute('value'));
    }
}
