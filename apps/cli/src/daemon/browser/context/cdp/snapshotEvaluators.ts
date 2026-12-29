import type {
    BrowserContextSnapshotAxNodeV1,
    BrowserContextSnapshotInteractiveElementV1,
} from '@happier-dev/protocol';
import { synthesizeLocatorNameExpression, synthesizeLocatorRoleExpression } from '../../automation/locators';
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
    const cssEsc = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : String(s);
    const isUnique = (s) => { try { return document.querySelectorAll(s).length === 1; } catch { return false; } };
    const stableAnchor = (el, ancestor = false) => {
      if (el.id) {
        const escaped = cssEsc(el.id);
        const selector = '#' + escaped;
        // Keep ancestor attributes in literal form for the snapshot's secret-mask comparison.
        if ((!ancestor || escaped === el.id) && isUnique(selector)) return selector;
      }
      const tid = el.getAttribute?.('data-testid');
      if (tid) {
        const escaped = tid.replace(/"/g, '\\\\"');
        const selector = '[data-testid="' + escaped + '"]';
        if ((!ancestor || cssEsc(tid) === tid) && isUnique(selector)) return selector;
      }
      return '';
    };
    const synth = (el, scopeSelector = '') => {
      try {
        const own = stableAnchor(el);
        if (own) return own;
        const path = [];
        for (let child = el; scopeSelector && child.parentElement; child = child.parentElement) {
          const scope = child.parentElement;
          path.unshift(child.tagName.toLowerCase());
          if (!scope.matches(scopeSelector)) continue;
          const anchor = stableAnchor(scope, true);
          if (anchor) {
            const selector = anchor + ' > ' + path.join(' > ');
            if (isUnique(selector)) return selector;
          }
        }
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
          if (isUnique(candidate)) return candidate;
        }
        return '';
      } catch { return ''; }
    };`;

/**
 * Interactive-element evaluator: a structural list of actionable/landmark elements as
 * `{ role, name, selector, rect }` with context and disabled state when relevant.
 * Prefer stable references and preserve positional selectors for the current page.
 * `name` is label metadata and `rect` is geometry only.
 */
export function interactiveElementsExpression(): string {
    return `(() => {
    ${SYNTHESIZE_SELECTOR}
    const out = [];
    const byName = new Map();
    const scopeLabels = new Map();
    const rowSelector = 'tr,[role="row"]';
    const scopeSelector = rowSelector + ',section,fieldset,[role="region"],[role="group"]';
    const cellSelector = 'td,th,[role="cell"],[role="gridcell"]';
    const scopeLabel = (scope, control) => {
      if (!scopeLabels.has(scope)) {
        const labelledBy = (scope.getAttribute('aria-labelledby') || '').trim().split(/\\s+/);
        const referenced = labelledBy.map(id => document.getElementById(id)?.textContent || '').join(' ').trim();
        const directLabel = scope.matches(rowSelector)
          ? ':scope > th[scope="row"],:scope > [role="rowheader"]'
          : ':scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > h5,:scope > h6,:scope > legend';
        scopeLabels.set(scope, referenced || scope.getAttribute('aria-label')?.trim()
          || scope.querySelector(directLabel)?.textContent?.trim() || '');
      }
      const label = scopeLabels.get(scope);
      if (label || !scope.matches(rowSelector)) return label;
      for (const cell of scope.children) {
        if (cell.matches(cellSelector) && !cell.contains(control)) return cell.textContent?.trim() || '';
      }
      return '';
    };
    const sel = 'a,button,input,select,textarea,[role],h1,h2,h3,[aria-label]';
    const nodes = document.querySelectorAll(sel);
    for (let i = 0; i < nodes.length; i++) {
      const el = nodes[i];
      const role = ${synthesizeLocatorRoleExpression('el')};
      const name = ${synthesizeLocatorNameExpression('el')};
      let rect = { x: 0, y: 0, width: 0, height: 0 };
      try {
        const r = el.getBoundingClientRect();
        rect = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
      } catch {}
      const entry = { el, role, name, rect };
      out.push(entry);
      if (!name) continue;
      const group = byName.get(name);
      if (group) group.push(entry);
      else byName.set(name, [entry]);
    }
    for (const group of byName.values()) {
      if (group.length < 2) continue;
      const counts = new Map();
      for (const entry of group) {
        entry.labels = new Set();
        for (let parent = entry.el.parentElement; parent; parent = parent.parentElement) {
          if (!parent.matches(scopeSelector)) continue;
          const label = scopeLabel(parent, entry.el);
          if (!label || entry.labels.has(label)) continue;
          entry.labels.add(label);
          counts.set(label, (counts.get(label) || 0) + 1);
        }
      }
      for (const entry of group) {
        for (const label of entry.labels) {
          if (counts.get(label) !== 1) continue;
          entry.context = label;
          break;
        }
      }
    }
    return out.map(({ el, role, name, rect, labels, context }) => {
      const selector = synth(el, scopeSelector);
      const disabled = el.matches?.(':disabled') === true || !!el.closest?.('[aria-disabled="true"]');
      return { role, name, selector, rect, ...(context ? { context } : {}), ...(labels || disabled ? { disabled } : {}) };
    });
  })()`;
}

function numberOr(value: unknown, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function parseInteractiveElements(
    value: unknown,
): Readonly<{ elements: readonly BrowserContextSnapshotInteractiveElementV1[]; truncated: boolean }> {
    if (!Array.isArray(value)) return { elements: [], truncated: false };
    const elements: BrowserContextSnapshotInteractiveElementV1[] = [];
    for (const raw of value) {
        const r = record(raw);
        if (!r) continue;
        const role = nonEmptyString(r.role);
        // Selectors are executable code, not display text: never return a sliced selector.
        const selector = nonEmptyString(r.selector);
        if (!role || !selector) continue;
        const name = nonEmptyString(r.name);
        const context = nonEmptyString(r.context);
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
