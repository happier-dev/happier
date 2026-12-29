import type {
    BrowserContextSnapshotAxNodeV1,
    BrowserContextSnapshotInteractiveElementV1,
} from '@happier-dev/protocol';
import { readBrowserElementContext, readBrowserElementName, readBrowserElementRole } from '@happier-dev/protocol/browser/automation/locators';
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

/** Page statements that declare `synth(el)`: a selector only this element matches, or '' without one. */
export const SYNTHESIZE_SELECTOR = `
    const uniquelyNames = (el, selector) => {
      try {
        const matches = document.querySelectorAll(selector);
        return matches.length === 1 && matches[0] === el;
      } catch { return false; }
    };
    const stableAnchor = el => {
      if (!window.CSS?.escape) return null;
      if (el.id) {
        const selector = '#' + window.CSS.escape(el.id);
        if (uniquelyNames(el, selector)) return { selector, value: el.id };
      }
      const tid = el.getAttribute?.('data-testid');
      if (tid) {
        const selector = '[data-testid="' + window.CSS.escape(tid) + '"]';
        if (uniquelyNames(el, selector)) return { selector, value: tid };
      }
      return null;
    };
    const stableIdentity = (el, scopeSelector = '') => {
      const own = stableAnchor(el);
      if (own) return own;
      const path = [];
      for (let child = el; scopeSelector && child.parentElement; child = child.parentElement) {
        const scope = child.parentElement;
        path.unshift(child.tagName.toLowerCase());
        if (!scope.matches(scopeSelector)) continue;
        const anchor = stableAnchor(scope);
        if (anchor) {
          const selector = anchor.selector + ' > ' + path.join(' > ');
          if (uniquelyNames(el, selector)) return { selector, value: anchor.value };
        }
        // Above its row or item a path only says where the control sits, and another row can take that place.
        if (scope.matches('tr,li,article,[role="row"],[role="listitem"],[role="article"]')) break;
      }
      return null;
    };
    const positionOf = (el) => {
        const parts = [];
        let node = el;
        while (node && node.nodeType === 1) {
          let part = node.tagName.toLowerCase();
          const parent = node.parentElement;
          if (parent) {
            const sibs = Array.prototype.filter.call(parent.children, (c) => c.tagName === node.tagName);
            if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(node) + 1) + ')';
          }
          parts.unshift(part);
          node = parent;
          const candidate = parts.join(' > ');
          if (uniquelyNames(el, candidate)) return candidate;
        }
        return '';
    };
    const synth = el => {
      try { return stableIdentity(el)?.selector || positionOf(el); } catch { return ''; }
    };`;

/**
 * Interactive-element evaluator: a structural list of actionable/landmark elements as
 * `{ role, name, selector, rect }` with context and disabled state when relevant.
 * Position-only references remain available for reading and cannot target an effect.
 */
export function interactiveElementsExpression(): string {
    return `(() => {
    ${SYNTHESIZE_SELECTOR}
    const readName = ${readBrowserElementName.toString()};
    const readRole = ${readBrowserElementRole.toString()};
    const readContext = ${readBrowserElementContext.toString()};
    const out = [];
    const byIdentity = new Map();
    const scopeSelector = 'tr,[role="row"],li,article,[role="listitem"],[role="article"],section,fieldset,[role="region"],[role="group"]';
    const interactive = 'a,button,input,select,textarea,[role],h1,h2,h3,[aria-label]';
    const nodes = document.querySelectorAll('*');
    const roles = new Set();
    for (const el of nodes) {
      if (!el.matches(interactive)) continue;
      const role = readRole(el);
      roles.add(role);
      out.push({ el, role, name: readName(el) });
    }
    const projected = new Map(out.map(entry => [entry.el, entry]));
    for (const el of nodes) {
      const entry = projected.get(el);
      const role = entry?.role ?? readRole(el);
      if (!roles.has(role)) continue;
      const name = entry?.name ?? readName(el);
      const key = JSON.stringify([role, name]);
      const group = byIdentity.get(key);
      if (group) group.push(entry ?? { el });
      else byIdentity.set(key, [entry ?? { el }]);
    }
    const distinguished = new Map();
    for (const group of byIdentity.values()) {
      const byLabel = new Map();
      for (const entry of group) {
        entry.repeated = group.length > 1;
        const { labels, inRow } = readContext(entry.el);
        entry.labels = entry.repeated || inRow ? labels : [];
        for (const label of entry.labels) {
          const prior = byLabel.get(label);
          byLabel.set(label, prior === undefined ? entry : null);
        }
      }
      for (const entry of group) {
        const label = entry.labels.find(label => byLabel.get(label) === entry);
        if (label) distinguished.set(entry, label);
      }
    }
    return out.map(entry => {
      const { el, role, name, repeated } = entry;
      const context = distinguished.get(entry);
      const semantic = /^[a-z][\\w-]*$/u.test(role) && (!repeated || context)
        ? 'role=' + role + '[name=' + JSON.stringify(name) + '][context=' + JSON.stringify(context || '') + ']'
        : '';
      const stable = stableIdentity(el, scopeSelector);
      const selector = stable?.selector || semantic;
      const position = positionOf(el);
      let rect = { x: 0, y: 0, width: 0, height: 0 };
      try {
        const r = el.getBoundingClientRect();
        rect = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
      } catch {}
      const disabled = el.matches(':disabled') || !!el.closest('[aria-disabled="true"]');
      return { role, name, selector, position, anchorValue: stable?.value, rect,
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
        // Keep executable selectors intact. A tainted identity has only a read-only position.
        const selector = identity && mask(identity) === identity && name === rawName && safeContext
            && (!anchorValue || mask(anchorValue) === anchorValue) ? identity
            : position && mask('read-only=' + position) === 'read-only=' + position ? 'read-only=' + position : undefined;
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
