/** The browser locator grammar shared by automation and human-facing action references. */
export type ParsedLocator =
  | Readonly<{ strategy: 'role'; role: string; name?: string; context?: string }>
  | Readonly<{ strategy: 'text'; text: string }>
  | Readonly<{ strategy: 'testid'; testId: string }>
  | Readonly<{ strategy: 'read-only'; selector: string }>
  | Readonly<{ strategy: 'css'; selector: string }>;

/** Self-contained so the installed collector executes the same parser as managed Chromium. */
export function parseLocator(rawInput: string | ParsedLocator): ParsedLocator {
  if (typeof rawInput !== 'string') return rawInput;
  const ROLE_NAME_PATTERN = /^([A-Za-z][\w-]*)(?:\[name=(?:"([^"]*)"|'([^']*)'|([^\]]*))\])?$/u;
  const input = rawInput.trim();
  if (input.startsWith('read-only=')) return { strategy: 'read-only', selector: input.slice(10) };
  // Snapshot references use JSON strings so page labels can include quotes and brackets.
  const snapshotRole = /^role=([A-Za-z][\w-]*)\[name=("(?:[^"\\]|\\.)*")\]\[context=("(?:[^"\\]|\\.)*")\]$/u.exec(input);
  if (snapshotRole) {
    try {
      return { strategy: 'role', role: snapshotRole[1].toLowerCase(), name: JSON.parse(snapshotRole[2]),
        context: JSON.parse(snapshotRole[3]) };
    } catch { return { strategy: 'css', selector: '' }; }
  }
  const roleBody = input.startsWith('role=') ? input.slice(5) : null;
  if (roleBody !== null) {
    const match = ROLE_NAME_PATTERN.exec(roleBody.trim());
    if (match) {
      const name = match[2] ?? match[3] ?? match[4];
      return name
        ? { strategy: 'role', role: match[1].toLowerCase(), name }
        : { strategy: 'role', role: match[1].toLowerCase() };
    }
    return { strategy: 'role', role: roleBody.trim().toLowerCase() };
  }
  const text = input.startsWith('text=');
  let body: string | null = null;
  if (text) body = input.slice(5);
  else if (input.startsWith('data-testid=')) body = input.slice(12);
  else if (input.startsWith('testid=')) body = input.slice(7);
  if (body !== null) {
    let value = body.trim();
    const first = value[0], last = value[value.length - 1];
    if (value.length >= 2 && ((first === '"' && last === '"') || (first === "'" && last === "'"))) value = value.slice(1, -1);
    return text ? { strategy: 'text', text: value } : { strategy: 'testid', testId: value };
  }
  return { strategy: 'css', selector: input };
}

/** Normalize the retained structured input at the boundary, never the Action's field value. */
export function normalizeBrowserAutomationLocator(payload: Readonly<Record<string, unknown>>): ParsedLocator | null {
  const input = payload.locator ?? payload.selector;
  if (typeof input === 'string') return input.trim() ? parseLocator(input) : null;
  const locator = input && typeof input === 'object' && !Array.isArray(input)
    ? input as Readonly<Record<string, unknown>>
    : payload;
  const kind = locator.kind ?? locator.type;
  const value = locator.selector ?? locator.value ?? locator.text ?? locator.testId ?? locator.role;
  if (typeof value !== 'string' || !value.trim()) return null;
  switch (kind) {
    case 'css':
    case 'selector': return { strategy: 'css', selector: value };
    case 'text': return { strategy: 'text', text: value };
    case 'testId':
    case 'testid': return { strategy: 'testid', testId: value };
    case 'role': return { strategy: 'role', role: value.toLowerCase(),
      ...(typeof locator.name === 'string' ? { name: locator.name } : {}) };
    default:
      // Retain explicit structured selectors without turning type/setValue's content into a target.
      if (kind === undefined && locator !== payload) {
        if (typeof locator.text === 'string') return { strategy: 'text', text: locator.text };
        if (typeof locator.testId === 'string') return { strategy: 'testid', testId: locator.testId };
        return parseLocator(value);
      }
      return null;
  }
}

export type BrowserLocatorScopeElement = Readonly<{
  parentElement: BrowserLocatorScopeElement | null;
  ownerDocument: { getElementById(id: string): Readonly<{ textContent: string | null }> | null };
  children: ArrayLike<BrowserLocatorScopeElement>;
  matches(selector: string): boolean;
  querySelector(selector: string): Readonly<{ textContent: string | null }> | null;
  getAttribute(name: string): string | null;
  contains(node: BrowserLocatorScopeElement): boolean;
  textContent: string | null;
}>;

/** Read the same row or section labels at observation and at the point of effect. */
export function readBrowserElementContext(element: BrowserLocatorScopeElement): Readonly<{
  labels: readonly string[];
  inRow: boolean;
}> {
  const rowSelector = 'tr,[role="row"]';
  const listOrArticleSelector = 'li,article,[role="listitem"],[role="article"]';
  const scopeSelector = rowSelector + ',section,fieldset,[role="region"],[role="group"],' + listOrArticleSelector;
  const cellSelector = 'td,th,[role="cell"],[role="gridcell"]';
  const labels = new Set<string>();
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const scope = parent;
    if (!scope.matches(scopeSelector)) continue;
    const row = scope.matches(rowSelector);
    const listOrArticle = scope.matches(listOrArticleSelector);
    const labelledBy = (scope.getAttribute('aria-labelledby') || '').trim().split(/\s+/u);
    const referenced = labelledBy.map(id => scope.ownerDocument.getElementById(id)?.textContent || '').join(' ');
    const heading = ':scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > h5,:scope > h6';
    const directLabel = row ? ':scope > th[scope="row"],:scope > [role="rowheader"]'
      : listOrArticle ? 'h1,h2,h3,h4,h5,h6,[role="heading"]' : heading + ',:scope > legend';
    const own = scope.querySelector(directLabel);
    const label = referenced.trim() || scope.getAttribute('aria-label')?.trim() || own?.textContent?.trim();
    const normalized = label?.replace(/\s+/gu, ' ');
    if (row) {
      // Rows can share their first cell. Each further label adds the next cell, so the shortest one that is unique names the row.
      const texts = Array.from(scope.children)
        .filter(cell => cell !== own && cell.matches(cellSelector) && !cell.contains(element))
        .map(cell => cell.textContent?.replace(/\s+/gu, ' ').trim());
      const parts = [normalized, ...texts].filter(Boolean);
      if (parts.length === 0) continue;
      return { labels: parts.map((_, index) => parts.slice(0, index + 1).join(' ')), inRow: true };
    }
    if (!normalized) continue;
    if (listOrArticle) return { labels: [normalized], inRow: true };
    labels.add(normalized);
  }
  return { labels: [...labels], inRow: false };
}

type BrowserLocatorElement = Readonly<{
  tagName: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  children?: ArrayLike<BrowserLocatorElement>;
}>;
type BrowserNameNode = Readonly<{ tagName?: string; textContent: string | null; childNodes?: ArrayLike<BrowserNameNode> }>;

/**
 * The name a page read reports and a role locator matches: what a person reads beside the control.
 * Self-contained, because it is also serialized into the page.
 */
export function readBrowserElementName(element: BrowserLocatorElement): string {
  const { labels, placeholder, isContentEditable } = element as Readonly<{
    labels?: ArrayLike<BrowserNameNode> | null; placeholder?: unknown; isContentEditable?: boolean;
  }>;
  // A label may wrap its control; the control's own options or value are not part of its name.
  let label = '';
  const pending = Array.from(labels ?? []);
  while (pending.length > 0) {
    const node = pending.shift()!;
    if (/^(?:button|input|select|textarea)$/iu.test(node.tagName ?? '')) continue;
    if (node.childNodes && node.childNodes.length > 0) pending.unshift(...Array.from(node.childNodes));
    else label += node.textContent ?? '';
  }
  // The text inside a field is what somebody typed or can choose, not its name.
  const text = isContentEditable || /^(?:select|textarea)$/iu.test(element.tagName) ? '' : element.textContent;
  return [element.getAttribute('aria-label'), label, text, placeholder]
    .map(name => typeof name === 'string' ? name.replace(/\s+/gu, ' ').trim() : '')
    .find(name => name.length > 0) ?? '';
}

/** The role a page read reports and a role locator matches. Self-contained, because it is also serialized into the page. */
export function readBrowserElementRole(element: BrowserLocatorElement): string {
  const explicit = element.getAttribute('role');
  if (explicit) return explicit.toLowerCase();
  const tag = element.tagName.toLowerCase();
  const type = tag === 'input' ? (element.getAttribute('type') || '').toLowerCase() : '';
  if (type === 'checkbox' || type === 'radio') return type;
  if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return 'button';
  const implicit: Readonly<Record<string, string>> = { a: 'link', button: 'button', input: 'textbox', textarea: 'textbox',
    select: 'combobox', h1: 'heading', h2: 'heading', h3: 'heading', nav: 'navigation' };
  return implicit[tag] || tag;
}

/** The disabled state reported to the requester and used by page effects. */
export function isBrowserElementDisabled(element: Readonly<{
  matches(selector: string): boolean;
  closest(selector: string): unknown;
}>): boolean {
  return element.matches(':disabled') || !!element.closest('[aria-disabled="true"]');
}

/** Determine a native field's accepted value without touching the live control. Serialized by both page runtimes. */
export function prepareBrowserFieldValue(
  field: Readonly<{ cloneNode(deep: boolean): unknown }>, value: string, valuePrototype: object,
): Readonly<{ value: string; set: (this: unknown, value: string) => void }> | null {
  const set = Object.getOwnPropertyDescriptor(valuePrototype, 'value')?.set;
  if (!set) return null;
  const copy = field.cloneNode(false) as Readonly<{ value: string }>;
  try {
    set.call(copy, value);
    const expected = copy.value;
    if (expected === '' && value !== '') {
      if (value.trim() !== '') return null;
      // Some text controls trim whitespace. A field that also rejects ordinary text did not accept the input.
      set.call(copy, 'x');
      if (copy.value === '') return null;
    }
    return { value: expected, set };
  } catch {
    return null;
  }
}

/** Resolve an edit at the point of effect. Serialized by both page runtimes. */
export function resolveBrowserPointerTarget<E extends Readonly<{
  getClientRects(): ArrayLike<Readonly<{ width: number; height: number }>>;
}>>(elements: readonly E[], readVisibility: (element: E) => string, allowHidden: boolean,
  locator?: ParsedLocator, legacyFirstMatch = false, requireUniqueMatch = false):
    | Readonly<{ element: E; fragmentIndex: number | null }>
    | Readonly<{ errorCode: 'selector_ambiguous' | 'selector_not_found' }> {
  const snapshotIdentity = locator?.strategy === 'role' && locator.context !== undefined;
  if (requireUniqueMatch && elements.length > 1) return { errorCode: 'selector_ambiguous' };
  if (!snapshotIdentity && legacyFirstMatch && elements[0]) return { element: elements[0], fragmentIndex: null };
  let target: Readonly<{ element: E; fragmentIndex: number }> | null = null;
  for (const element of elements) {
    if (readVisibility(element) !== 'visible') continue;
    const rects = element.getClientRects();
    const fragmentIndex = Array.prototype.findIndex.call(rects, rect => rect.width > 0 && rect.height > 0);
    if (fragmentIndex < 0) continue;
    if (target) return { errorCode: 'selector_ambiguous' };
    target = { element, fragmentIndex };
  }
  if (target) return target;
  if (snapshotIdentity && elements.length > 1) return { errorCode: 'selector_ambiguous' };
  if (allowHidden && elements.length === 1) return { element: elements[0], fragmentIndex: null };
  return { errorCode: 'selector_not_found' };
}

/** Browser-safe resolution shared by CDP expressions and the installed collector; each serializes the name and role readers beside it. */
export function resolveBrowserLocatorElements<E extends BrowserLocatorElement>(locator: ParsedLocator, page: Readonly<{
  querySelectorAll(selector: string): ArrayLike<E>;
}>, readName: (element: BrowserLocatorElement) => string, readRole: (element: BrowserLocatorElement) => string,
  readContext?: typeof readBrowserElementContext, allowReadOnly = false): E[] {
  // Methods keep this function serializable even when a source runner preserves function names.
  const names = { read(element: BrowserLocatorElement) { return (element.getAttribute('aria-label') || element.textContent || '').replace(/\s+/gu, ' ').trim(); } };
  try {
    if (locator.strategy === 'read-only' && !allowReadOnly) return [];
    if (locator.strategy === 'css' || locator.strategy === 'read-only') {
      return Array.from(page.querySelectorAll(locator.selector));
    }
    if (locator.strategy === 'testid') {
      return Array.from(page.querySelectorAll('[data-testid]')).filter(element => element.getAttribute('data-testid') === locator.testId);
    }
    const elements = Array.from(page.querySelectorAll('*'));
    if (locator.strategy === 'text') {
      const structural = new Set(['html', 'body', 'head', 'script', 'style', 'noscript']);
      const needle = locator.text;
      const matching = { read(element: BrowserLocatorElement) { return !structural.has(element.tagName.toLowerCase()) && names.read(element).includes(needle); } };
      return elements.filter(element => {
        if (!matching.read(element)) return false;
        const descendants = Array.from(element.children ?? []);
        while (descendants.length > 0) {
          const child = descendants.shift()!;
          if (matching.read(child)) return false;
          descendants.push(...Array.from(child.children ?? []));
        }
        return true;
      });
    }
    return elements.filter(element => readRole(element) === locator.role
      && (locator.name === undefined || readName(element) === locator.name)
      && (!locator.context || readContext?.(element as E & BrowserLocatorScopeElement).labels.includes(locator.context)));
  } catch {
    return [];
  }
}

/** Structural CSS positions for page reads, committed picks, and hover descriptions. */
export const BROWSER_ELEMENT_POSITION_RUNTIME = `
  function selectorPathFor(node, { maxDepth = Infinity, uniquelyNames } = {}) {
    var parts = [];
    var candidate = '';
    var current = node;
    while (current && current.nodeType === 1 && parts.length < maxDepth) {
      var tagName = String(current.tagName || '').toLowerCase();
      if (!tagName) break;
      var index = 1;
      var sibling = current;
      while ((sibling = sibling.previousElementSibling)) {
        if (String(sibling.tagName || '').toLowerCase() === tagName) index += 1;
      }
      var indexedTag = tagName + ':nth-of-type(' + index + ')';
      parts.unshift(indexedTag);
      if (uniquelyNames) {
        var hasSameTagSibling = index > 1;
        for (var next = current.nextElementSibling; next && !hasSameTagSibling; next = next.nextElementSibling) {
          hasSameTagSibling = String(next.tagName || '').toLowerCase() === tagName;
        }
        var part = hasSameTagSibling ? indexedTag : tagName;
        candidate = candidate ? part + ' > ' + candidate : part;
        if (uniquelyNames(node, candidate)) return candidate;
      }
      if (tagName === 'html') break;
      current = current.parentElement;
    }
    return parts.join(' > ');
  }
`;

/** Shared page runtime for snapshot references and a committed pick. */
export const BROWSER_ELEMENT_REFERENCE_RUNTIME = `
    const readName = ${readBrowserElementName.toString()};
    const readRole = ${readBrowserElementRole.toString()};
    const readContext = ${readBrowserElementContext.toString()};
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
    const stableScopeIdentity = (el, scopeSelector) => {
      const path = [];
      for (let child = el; child.parentElement; child = child.parentElement) {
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
    function collectBrowserElementReferences(picked, nodes = document.querySelectorAll('*')) {
      const out = [];
      const byIdentity = new Map();
      const scopeSelector = 'tr,[role="row"],li,article,[role="listitem"],[role="article"],section,fieldset,[role="region"],[role="group"]';
      const projectedSelector = 'a,button,input,select,textarea,[role],h1,h2,h3,[aria-label]';
      const interactiveRole = /^(?:button|checkbox|combobox|link|listbox|menuitem|menuitemcheckbox|menuitemradio|option|radio|scrollbar|searchbox|slider|spinbutton|summary|switch|tab|textbox|treeitem)$/u;
      const roles = new Set();
      for (const el of picked ? [picked] : nodes) {
        if (!picked && !el.matches(projectedSelector)) continue;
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
          // An ID inside a row or item that nothing tells apart may only number its place.
          entry.placeOnly = entry.repeated && inRow;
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
        // A unique anchor can name a row's position. Prefer its distinguishing label for generated references.
        const own = context || entry.placeOnly ? null : stableAnchor(el);
        const semantic = !own && el.matches(projectedSelector) && /^[a-z][\\w-]*$/u.test(role) && (repeated === false || context)
          ? 'role=' + role + '[name=' + JSON.stringify(name) + '][context=' + JSON.stringify(context || '') + ']'
          : '';
        const anchor = own || (!semantic && !context && !entry.placeOnly && interactiveRole.test(role) ? stableScopeIdentity(el, scopeSelector) : null);
        const selector = semantic || anchor?.selector;
        const position = selectorPathFor(el, { uniquelyNames });
        return { el, role, name, context, selector, position, anchorValue: anchor?.value, repeated };
      });
    }
`;

export function safeBrowserElementReference(
  reference: Readonly<{ selector?: string; position?: string; anchorValue?: string; name?: string; context?: string; role?: string }>,
  isSafe: (value: string) => boolean,
): string | undefined {
  const { selector, position, anchorValue, name, context, role } = reference;
  if (selector && [selector, anchorValue, name, context, role].every(value => !value || isSafe(value))) return selector;
  // The fallback contains only DOM tags and indexes.
  return position ? 'read-only=' + position : undefined;
}
