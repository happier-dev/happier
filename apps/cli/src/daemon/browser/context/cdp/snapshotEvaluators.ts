import type {
    BrowserContextSnapshotAxNodeV1,
    BrowserContextSnapshotInteractiveElementV1,
} from '@happier-dev/protocol';
import { BROWSER_ELEMENT_POSITION_RUNTIME, BROWSER_ELEMENT_REFERENCE_RUNTIME, isBrowserElementDisabled, safeBrowserElementReference } from '@happier-dev/protocol/browser/automation/locators';
import type { SnapshotMasking } from './snapshotMasking';

/**
 * Combined-snapshot extraction shared by context capture and automation semantic snapshots.
 * Preserve complete valid page content rather than clipping it to a second local budget.
 * Secret values still require affirmative DOM evidence; missing evidence marks values incomplete.
 */

function record(value: unknown): Record<string, unknown> | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : null;
}

function nonEmptyString(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    if (trimmed.length === 0) return undefined;
    return trimmed;
}

// Reviewed-form proposals carry a CSS locator for the control they already hold.
export const SYNTHESIZE_SELECTOR = `${BROWSER_ELEMENT_POSITION_RUNTIME}
    ${BROWSER_ELEMENT_REFERENCE_RUNTIME}
    const synth = el => {
      try { return stableAnchor(el)?.selector || selectorPathFor(el, { uniquelyNames }); } catch { return ''; }
    };`;

/**
 * Interactive-element evaluator: a structural list of actionable/landmark elements as
 * `{ role, name, selector, rect }` with context and disabled state when relevant.
 * Position-only references remain available for reading and cannot target an effect.
 */
export function interactiveElementsExpression(): string {
    return `(() => {
    ${BROWSER_ELEMENT_POSITION_RUNTIME}
    ${BROWSER_ELEMENT_REFERENCE_RUNTIME}
    return collectBrowserElementReferences(undefined, undefined, true).map(({ el, role, name, context, selector, position, anchorValue, repeated }) => {
      let rect = { x: 0, y: 0, width: 0, height: 0 };
      try {
        const r = el.getBoundingClientRect();
        rect = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
      } catch {}
      const disabled = (${isBrowserElementDisabled.toString()})(el);
      return { role, name, selector, position, anchorValue, rect,
        ...(context ? { context } : {}), ...(repeated || disabled ? { disabled } : {}) };
    });
  })()`;
}

function numberOr(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function parseInteractiveElements(
    value: unknown,
    mask: (value: string) => string,
): Readonly<{ elements: readonly BrowserContextSnapshotInteractiveElementV1[]; truncated: boolean }> {
    if (!Array.isArray(value)) return { elements: [], truncated: false };
    const elements: BrowserContextSnapshotInteractiveElementV1[] = [];
    for (const raw of value) {
        const r = record(raw);
        if (!r) continue;
        const role = nonEmptyString(r.role);
        if (!role || mask(role) !== role) continue;
        const rawName = nonEmptyString(r.name) ?? '';
        const rawContext = nonEmptyString(r.context) ?? '';
        const name = mask(rawName);
        const safeContext = mask(rawContext) === rawContext;
        const identity = nonEmptyString(r.selector);
        const anchorValue = nonEmptyString(r.anchorValue);
        const position = nonEmptyString(r.position);
        const selector = safeBrowserElementReference({ selector: identity, position, anchorValue, name: rawName, context: rawContext, role },
            value => mask(value) === value);
        if (!selector) continue;
        const context = safeContext ? rawContext : '';
        const rectRecord = record(r.rect);
        const rect = {
            x: numberOr(rectRecord?.x, 0),
            y: numberOr(rectRecord?.y, 0),
            width: Math.max(0, numberOr(rectRecord?.width, 0)),
            height: Math.max(0, numberOr(rectRecord?.height, 0)),
        };
        elements.push({ role, selector, rect, ...(name ? { name } : {}), ...(context ? { context } : {}),
            ...(typeof r.disabled === 'boolean' ? { disabled: r.disabled } : {}) });
    }
    return { elements, truncated: value.length > elements.length };
}

function axValue(node: Record<string, unknown>, field: string): string | undefined {
    const wrapped = record(node[field]);
    return nonEmptyString(wrapped?.value);
}

/**
 * AX supplies current values; DOM metadata establishes which editable fields may disclose them.
 * Unknown metadata fails closed for values while preserving the structural snapshot.
 */
export function parseAxNodes(
    value: unknown,
    masking?: SnapshotMasking,
): Readonly<{ nodes: readonly BrowserContextSnapshotAxNodeV1[]; truncated: boolean }> {
    const raw = record(value)?.nodes;
    if (!Array.isArray(raw)) return { nodes: [], truncated: false };
    const nodes: BrowserContextSnapshotAxNodeV1[] = [];
    let valuesTruncated = false;
    for (const entry of raw) {
        const node = record(entry);
        if (!node) continue;
        if (node.ignored === true) continue;
        const role = axValue(node, 'role');
        if (!role) continue;
        const name = axValue(node, 'name');
        const rawValue = record(node.value)?.value;
        const isEditable = Array.isArray(node.properties) && node.properties.some((property) => {
            const entry = record(property);
            const kind = record(entry?.value)?.value;
            return entry?.name === 'editable' && (kind === 'plaintext' || kind === 'richtext');
        });
        const allowed = typeof node.backendDOMNodeId === 'number'
            ? masking?.sensitiveBackendNodeIds.has(node.backendDOMNodeId) ? false
                : masking?.editableBackendNodeIds.get(node.backendDOMNodeId)
            : undefined;
        const fieldValue = isEditable && allowed === true && typeof rawValue === 'string'
            ? rawValue : undefined;
        if (isEditable && typeof rawValue === 'string' && allowed === undefined) valuesTruncated = true;
        nodes.push({ role, ...(name ? { name } : {}), ...(fieldValue !== undefined ? { value: fieldValue } : {}) });
    }
    return { nodes, truncated: valuesTruncated };
}
