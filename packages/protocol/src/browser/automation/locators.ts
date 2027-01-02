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
  // Beside a flat target, `value` is what an edit enters. It never names the target.
  const named: Readonly<Record<string, unknown>> = {
    css: locator.selector, selector: locator.selector, text: locator.text,
    testId: locator.testId, testid: locator.testId, role: locator.role,
  };
  const value = kind === undefined
    ? locator.selector ?? locator.value ?? locator.text ?? locator.testId ?? locator.role
    : named[String(kind)] ?? (locator === payload ? undefined : locator.value);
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

/** Whether an input asks for its own element. Without one, type and press go to the element that has the focus. */
export function namesBrowserAutomationTarget(payload: Readonly<Record<string, unknown>>): boolean {
  return (payload.locator ?? payload.selector ?? payload.kind ?? payload.type ?? null) !== null;
}

/** The text an edit enters. Zero and an explicit empty text are values; a missing one is not. */
export function readBrowserAutomationFieldValue(
  payload: Readonly<Record<string, unknown>>, action: 'type' | 'setValue' | 'select',
): string | null {
  const value = action === 'type' ? payload.text ?? payload.value : payload.value;
  if (typeof value === 'string') return value;
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : null;
}

type BrowserNameNode = Readonly<{ tagName?: string; textContent: string | null; childNodes?: ArrayLike<BrowserNameNode> }>;

type BrowserLabelNode = BrowserNameNode & Readonly<{
  parentElement?: BrowserLabelNode | null;
  ownerDocument?: Readonly<{
    defaultView?: Readonly<{
      getComputedStyle(node: BrowserLabelNode): Readonly<{ display?: string; visibility?: string }>;
    }> | null;
  }> | null;
  getAttribute?(name: string): string | null;
  isContentEditable?: boolean;
}>;

/** Read page text without including hidden descendants or values owned by controls. */
export function readBrowserLabelText(
  root: BrowserNameNode, mode: 'rendered' | 'reference' | 'row' | 'hiddenRow' = 'rendered',
): string {
  const parts: string[] = [];
  const readsHidden = mode === 'reference' || mode === 'hiddenRow';
  const readsButtons = mode === 'row' || mode === 'hiddenRow';
  // Object methods keep these readers self-contained when serialized by a source loader with keepNames.
  const dom = {
    style(element: BrowserLabelNode) {
      return element.ownerDocument?.defaultView?.getComputedStyle(element);
    },
    hidden(element: BrowserLabelNode, display?: string) {
      return element.getAttribute?.('aria-hidden') === 'true'
        || (element.getAttribute?.('hidden') ?? null) !== null || display === 'none';
    },
    visit(node: BrowserNameNode, visible: boolean): void {
      const element = node as BrowserLabelNode;
      if (node.tagName) {
        const tag = node.tagName.toLowerCase();
        if (/^(?:script|style|template|noscript|input|select|textarea)$/u.test(tag) || element.isContentEditable
          || element.getAttribute?.('role') === 'textbox'
          || (!readsButtons && node !== root && tag === 'button')) return;
        if (!readsHidden) {
          const style = dom.style(element);
          if (dom.hidden(element, style?.display)) return;
          visible = style ? style.visibility !== 'hidden' && style.visibility !== 'collapse' : visible;
        }
      }
      if (node.childNodes?.length) {
        for (const child of Array.from(node.childNodes)) dom.visit(child, visible);
      } else if (visible && node.textContent) {
        parts.push(node.textContent);
      }
    },
  };
  if (!readsHidden) {
    for (let ancestor = (root as BrowserLabelNode).parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (dom.hidden(ancestor, dom.style(ancestor)?.display)) return '';
    }
  }
  dom.visit(root, true);
  return parts.join('');
}

export type BrowserLocatorScopeElement = BrowserNameNode & Readonly<{
  parentElement: BrowserLocatorScopeElement | null;
  ownerDocument: {
    getElementById(id: string): BrowserNameNode | null;
    querySelectorAll?(selector: string): ArrayLike<BrowserLocatorScopeElement>;
  };
  children: ArrayLike<BrowserLocatorScopeElement>;
  contains?(other: BrowserLocatorScopeElement): boolean;
  matches(selector: string): boolean;
  querySelector(selector: string): BrowserNameNode | null;
  getAttribute(name: string): string | null;
}>;

type BrowserElementContext = Readonly<{
  labels: readonly string[];
  inRow: boolean;
  ambiguousName?: string;
  /** The closest row or card around the element, also when nothing names it. */
  row?: BrowserLocatorScopeElement;
  heading?: BrowserNameNode | null;
}>;

export function createBrowserElementContextReader(readText: typeof readBrowserLabelText) {
  const rowSelector = 'tr,[role="row"]';
  const listOrArticleSelector = 'li,article,[role="listitem"],[role="article"]';
  const cardSelector = listOrArticleSelector + ',section,fieldset,[role="region"],[role="group"]';
  const scopeSelector = rowSelector + ',' + cardSelector;
  const headingSelector = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
  const cardHeadingSelector = ':scope > legend,' + headingSelector.split(',').map(selector => ':scope > ' + selector).join(',');
  const wrappedHeadingSelector = headingSelector.split(',').map(selector => ':scope > header > ' + selector).join(',');
  const rowHeaderSelector = ':scope > th[scope="row"],:scope > [role="rowheader"]';
  const cellSelector = 'td,th,[role="cell"],[role="gridcell"],[role="rowheader"],[role="columnheader"]';
  // These maps belong to one observation or locator lookup. A later write reads the current DOM.
  const holdersByName = new Map<string, Map<string, Set<BrowserNameNode>>>();
  const scopeNames = new WeakMap<BrowserLocatorScopeElement, Readonly<{
    header: BrowserNameNode | null; name: string; ownName: string;
  }>>();
  const memberContexts = new WeakMap<BrowserLocatorScopeElement, BrowserElementContext>();
  const context = {
    normalize(text: string): string {
      return text.replace(/\s+/gu, ' ').trim();
    },
    explicitName(scope: BrowserLocatorScopeElement, label: BrowserNameNode | null, mode: Parameters<typeof readText>[1] = 'rendered'): string {
      const ids = scope.getAttribute('aria-labelledby')?.trim();
      const referenced = ids ? ids.split(/\s+/u).map(id => scope.ownerDocument.getElementById(id))
        .map(node => node ? readText(node, 'reference') : '').join(' ') : '';
      return context.normalize(referenced) || context.normalize(scope.getAttribute('aria-label') || '')
        || (label ? context.normalize(readText(label, mode)) : '');
    },
    heading(scope: BrowserLocatorScopeElement): BrowserNameNode | null {
      const heading = scope.matches(rowSelector) ? scope.querySelector(rowHeaderSelector)
        : scope.matches(listOrArticleSelector) ? scope.querySelector(headingSelector)
          : scope.querySelector(cardHeadingSelector) ?? scope.querySelector(wrappedHeadingSelector);
      if (heading || !scope.matches('section')) return heading;
      // A section can present its label as a single direct text span.
      let label: BrowserNameNode | null = null;
      for (const child of Array.from(scope.children)) {
        if (!child.matches('span') || child.children.length !== 0) continue;
        if (label) return null;
        label = child;
      }
      return label;
    },
    name(scope: BrowserLocatorScopeElement) {
      const known = scopeNames.get(scope);
      if (known) return known;
      const header = context.heading(scope);
      const mode = scope.matches(rowSelector) ? 'row' : 'rendered';
      const name = context.explicitName(scope, header, mode);
      // A hidden row keeps its name, so another one cannot take its place under it.
      const ownName = name || (header ? context.normalize(readText(header, 'hiddenRow')) : '');
      const result = { header, name, ownName };
      scopeNames.set(scope, result);
      return result;
    },
    /** A distinct name identifies a row or card. Otherwise its text can distinguish it. */
    member(scope: BrowserLocatorScopeElement): BrowserElementContext {
      const known = memberContexts.get(scope);
      if (known) return known;
      const isRow = scope.matches(rowSelector);
      const members = isRow ? rowSelector : cardSelector;
      const { header, name, ownName } = context.name(scope);
      let holders = holdersByName.get(members);
      if (ownName && !holders) {
        holders = new Map();
        for (const other of Array.from(scope.ownerDocument.querySelectorAll?.(members) ?? [scope])) {
          const { header: label, ownName: otherName } = context.name(other);
          if (!otherName) continue;
          // Nested items can share one heading.
          const sameName = holders.get(otherName) ?? new Set();
          holders.set(otherName, sameName.add(label ?? other));
        }
        holdersByName.set(members, holders);
      }
      const ambiguousName = ownName && holders?.get(ownName)?.size !== 1 ? ownName : undefined;
      let labels: string[] | undefined;
      const result = {
        heading: header, inRow: isRow || !!ownName, ambiguousName, row: scope,
        get labels() {
          if (labels) return labels;
          const whole = isRow
            ? [name, ...Array.from(scope.children).filter(cell => cell !== header && cell.matches(cellSelector))
              .map(cell => context.normalize(readText(cell, 'row')))].filter(Boolean).join(' ')
            : name && !ambiguousName ? '' : context.normalize(readText(scope, 'row') || readText(scope, 'hiddenRow'));
          labels = [ambiguousName ? '' : name, whole !== name ? whole : ''].filter(Boolean);
          return labels;
        },
      };
      memberContexts.set(scope, result);
      return result;
    },
    /** The part of `parent` that holds the element, and the tags from there down to it. */
    part(from: BrowserLocatorScopeElement, parent: BrowserLocatorScopeElement) {
      let shape = from.tagName;
      let block = from;
      while (block.parentElement && block.parentElement !== parent) {
        block = block.parentElement;
        shape += ' ' + block.tagName;
      }
      return { block, shape };
    },
    /** A list without list markup: blocks of the same shape beside each other, each holding one of the alike controls. */
    repeatedBlock(element: BrowserLocatorScopeElement, alike: readonly BrowserLocatorScopeElement[]) {
      const at = alike.indexOf(element);
      // In document order the nearest shared parent is the one shared with a neighbour.
      const neighbours = [alike[at - 1], alike[at + 1]].filter(other => other !== undefined);
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const shared = parent;
        const beside = neighbours.filter(other => shared.contains?.(other));
        if (beside.length === 0) continue;
        const own = context.part(element, shared);
        return own.block !== element && beside.some(other => context.part(other, shared).shape === own.shape) ? own.block : undefined;
      }
      return undefined;
    },
  };

  return (element: BrowserLocatorScopeElement, includeUnnamedCards = true,
    alike?: readonly BrowserLocatorScopeElement[]): BrowserElementContext => {
    const cardTexts: string[] = [];
    let row: BrowserLocatorScopeElement | undefined;
    for (let scope = element.parentElement; scope; scope = scope.parentElement) {
      if (!scope.matches(scopeSelector)) continue;
      const member = context.member(scope);
      row ??= scope;
      if (member.heading === element) continue;
      if (member.inRow) {
        if (scope === row) return member;
        const labels = scope.matches(rowSelector) && !row.matches(listOrArticleSelector)
          ? member.labels : [...cardTexts, ...member.labels];
        return { ...member, labels, row };
      }
      if (includeUnnamedCards || scope.matches(listOrArticleSelector)) cardTexts.push(...member.labels);
    }
    const block = row || !alike ? undefined : context.repeatedBlock(element, alike);
    const text = block && context.normalize(readText(block, 'row'));
    return { labels: text ? [text] : cardTexts, inRow: false, row };
  };
}

export function readBrowserElementContext(element: BrowserLocatorScopeElement, includeUnnamedCards = true,
  alike?: readonly BrowserLocatorScopeElement[]): BrowserElementContext {
  return createBrowserElementContextReader(readBrowserLabelText)(element, includeUnnamedCards, alike);
}

type BrowserLocatorElement = Readonly<{
  tagName: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  children?: ArrayLike<BrowserLocatorElement>;
}>;

/** The name a page read reports and a role locator matches. */
export function readBrowserElementName(element: BrowserLocatorElement, readText = readBrowserLabelText): string {
  const { labels, ownerDocument, placeholder } = element as Readonly<{
    labels?: ArrayLike<BrowserNameNode> | null; ownerDocument?: BrowserLocatorScopeElement['ownerDocument']; placeholder?: unknown;
  }>;
  const ids = element.getAttribute('aria-labelledby')?.trim();
  const referenced = ids ? ids.split(/\s+/u).map(id => ownerDocument?.getElementById(id))
    .map(node => node ? readText(node, 'reference') : '').join(' ') : '';
  return [referenced, element.getAttribute('aria-label'), Array.from(labels ?? [], label => readText(label)).join(' '),
    readText(element), placeholder]
    .map(name => typeof name === 'string' ? name.replace(/\s+/gu, ' ').trim() : '')
    .find(name => name.length > 0) ?? '';
}

/** Shared bindings for serialized locator readers. */
export const BROWSER_LOCATOR_READERS_RUNTIME = `
    const readLabelText = ${readBrowserLabelText.toString()};
    const readName = el => (${readBrowserElementName.toString()})(el, readLabelText);
    const readRole = ${readBrowserElementRole.toString()};
    const newContextReader = () => (${createBrowserElementContextReader.toString()})(readLabelText);
`;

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

type BrowserTextEntryNode = Readonly<{
  tagName: string;
  type?: string;
  readOnly?: boolean;
  isContentEditable?: boolean;
  parentElement?: BrowserTextEntryNode | null;
}>;

/** Resolve the editing host, or allow existing browser key delivery when no locator was supplied. */
export function resolveBrowserTextEntryTarget<E extends BrowserTextEntryNode>(
  element: E, isDisabled: (element: E) => boolean, mode: 'type' | 'setValue' | 'focused',
): BrowserTextEntryNode | null {
  if (isDisabled(element)) return null;
  const tag = element.tagName.toLowerCase();
  if (tag === 'input' || tag === 'textarea') {
    if (element.readOnly) return null;
    const type = tag === 'input' ? element.type ?? '' : 'text';
    // The value of a button is its caption, never something to fill in.
    if (mode === 'setValue' ? /^(submit|button|reset|image)$/.test(type)
      : !/^(text|search|tel|url|email|password|number)$/.test(type)) return null;
    return element;
  }
  if (mode !== 'setValue' && element.isContentEditable) {
    let host: BrowserTextEntryNode = element;
    while (host.parentElement?.isContentEditable) host = host.parentElement;
    return host;
  }
  // Focus can belong to a frame, canvas, or a component that handles browser input itself.
  return mode === 'focused' && tag !== 'select' ? element : null;
}

type BrowserFocusNode<E> = Readonly<{ shadowRoot?: { activeElement: E | null } | null }>;

export function readBrowserFocusedElement<E extends BrowserFocusNode<E>>(
  page: Readonly<{ activeElement: E | null }>,
): E | null {
  let element = page.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element;
}

/** Set a checkbox or radio through its native activation and read the resulting checked state. */
export function setBrowserCheckableField<E extends Readonly<{
  tagName: string; type?: string; checked?: boolean; click(): void;
}>>(field: E, value: string, targetChange: (field: E) => string | undefined):
  Readonly<{ matched: boolean; errorCode?: string }> | null {
  if (field.tagName.toLowerCase() !== 'input' || (field.type !== 'checkbox' && field.type !== 'radio')) return null;
  if (value !== 'true' && value !== 'false') return { matched: false, errorCode: 'field_value_rejected' };
  const checked = value === 'true';
  if (field.checked === checked) return { matched: false };
  // Native radio activation selects an option. It cannot deselect the selected option.
  if (!checked && field.type === 'radio') return { matched: false, errorCode: 'field_value_rejected' };
  field.click();
  const errorCode = targetChange(field) ?? (field.checked === checked ? undefined : 'field_value_rejected');
  return { matched: true, errorCode };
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

export type BrowserAutomationTargetMode = 'rendered' | 'allowHidden' | 'fileInput';

/** Resolve an edit at the point of effect. Serialized by both page runtimes. */
export function resolveBrowserPointerTarget<E extends Readonly<{
  getClientRects(): ArrayLike<Readonly<{ width: number; height: number }>>;
  tagName?: string;
  type?: string;
  closest?(selector: string): unknown;
}>>(elements: readonly E[], readVisibility: (element: E) => string, mode: BrowserAutomationTargetMode,
  locator?: ParsedLocator):
    | Readonly<{ element: E; fragmentIndex: number | null }>
    | Readonly<{ errorCode: 'selector_ambiguous' | 'selector_not_found' | 'unsupported_action' }> {
  let target: Readonly<{ element: E; fragmentIndex: number | null }> | null = null;
  for (const element of elements) {
    let fragmentIndex: number | null = null;
    if (mode === 'fileInput') {
      if (element.tagName?.toLowerCase() !== 'input' || element.type !== 'file') continue;
    } else {
      if (readVisibility(element) !== 'visible') continue;
      const rects = element.getClientRects();
      fragmentIndex = Array.prototype.findIndex.call(rects, rect => rect.width > 0 && rect.height > 0);
      if (fragmentIndex < 0) continue;
    }
    if (target) return { errorCode: 'selector_ambiguous' };
    target = { element, fragmentIndex };
  }
  if (target && locator?.strategy === 'role' && locator.context !== undefined && elements.length > 1) {
    const members = 'tr,li,article,[role="row"],[role="listitem"],[role="article"],section,fieldset,[role="region"],[role="group"]';
    const row = target.element.closest?.(members);
    // Another row fits the same reference, only hidden. The visible one may be a different row.
    if (elements.some(element => element.closest?.(members) !== row)) return { errorCode: 'selector_ambiguous' };
  }
  if (target) return target;
  if (mode === 'fileInput') return { errorCode: elements.length > 0 ? 'unsupported_action' : 'selector_not_found' };
  if (locator?.strategy === 'role' && locator.context !== undefined && elements.length > 1) {
    return { errorCode: 'selector_ambiguous' };
  }
  if (mode === 'allowHidden' && elements.length === 1) return { element: elements[0], fragmentIndex: null };
  return { errorCode: 'selector_not_found' };
}

export function browserLocatorChangeError<E>(element: E,
  current: Readonly<{ element: E }> | Readonly<{ errorCode: string }>,
): string | undefined {
  if ('errorCode' in current) return current.errorCode;
  return current.element === element ? undefined : 'selector_not_found';
}

/** Browser-safe resolution shared by CDP expressions and the installed collector; each serializes the name and role readers beside it. */
export function resolveBrowserLocatorElements<E extends BrowserLocatorElement>(locator: ParsedLocator, page: Readonly<{
  querySelectorAll(selector: string): ArrayLike<E>;
}>, readName: (element: BrowserLocatorElement) => string, readRole: (element: BrowserLocatorElement) => string,
  readContext?: typeof readBrowserElementContext, allowReadOnly = false): E[] {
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
      const matching = { read(element: BrowserLocatorElement) { return !structural.has(element.tagName.toLowerCase()) && readName(element).includes(needle); } };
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
    let unresolvedName: E | undefined;
    const alike = elements.filter(element => readRole(element) === locator.role
      && (locator.name === undefined || readName(element) === locator.name));
    const matching = alike.filter(element => {
      if (locator.context === undefined) return true;
      const scope = readContext?.(element as E & BrowserLocatorScopeElement, true,
        alike as readonly E[] as readonly (E & BrowserLocatorScopeElement)[]);
      if (!locator.context) return !scope?.inRow;
      if (scope?.labels.includes(locator.context)) return true;
      if (scope?.ambiguousName !== locator.context) return false;
      unresolvedName = element;
      return true;
    });
    // Preserve the typed ambiguity of an old explicit name, but never let it
    // name the sole matching control when the row name itself is shared.
    return matching.length === 1 && matching[0] === unresolvedName ? [] : matching;
  } catch {
    return [];
  }
}

/** Structural CSS positions for page reads, committed picks, and hover descriptions. */
export const BROWSER_ELEMENT_POSITION_RUNTIME = `
  function selectorPathFor(node, { maxDepth = Infinity, uniquelyNames, positions } = {}) {
    var parts = [];
    var candidate = '';
    var current = node;
    while (current && current.nodeType === 1 && parts.length < maxDepth) {
      var tagName = String(current.tagName || '').toLowerCase();
      if (!tagName) break;
      var position = positions?.get(current);
      var index = position?.ordinal ?? 1;
      if (!position) {
        var sibling = current;
        while ((sibling = sibling.previousElementSibling)) {
          if (String(sibling.tagName || '').toLowerCase() === tagName) index += 1;
        }
      }
      var indexedTag = tagName + ':nth-of-type(' + index + ')';
      parts.unshift(indexedTag);
      if (uniquelyNames) {
        var hasSameTagSibling = position ? position.group.count > 1 : index > 1;
        if (!position) {
          for (var next = current.nextElementSibling; next && !hasSameTagSibling; next = next.nextElementSibling) {
            hasSameTagSibling = String(next.tagName || '').toLowerCase() === tagName;
          }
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
    ${BROWSER_LOCATOR_READERS_RUNTIME}
    const resolveReferenceTarget = ${resolveBrowserPointerTarget.toString()};
    const uniquelyNames = (el, selector) => {
      try {
        const matches = document.querySelectorAll(selector);
        return matches.length === 1 && matches[0] === el;
      } catch { return false; }
    };
    const stableAnchor = (el, anchorIndex) => {
      if (!window.CSS?.escape) return null;
      if (el.id) {
        const selector = '#' + window.CSS.escape(el.id);
        const unique = anchorIndex ? anchorIndex.idOwner.get(el.id) === el : uniquelyNames(el, selector);
        if (unique) return { selector, value: el.id };
      }
      const tid = el.getAttribute?.('data-testid');
      if (tid) {
        const selector = '[data-testid="' + window.CSS.escape(tid) + '"]';
        const unique = anchorIndex ? anchorIndex.testIdOwner.get(tid) === el : uniquelyNames(el, selector);
        if (unique) return { selector, value: tid };
      }
      return null;
    };
    const stableScopeIdentity = (el, scopeSelector, anchorIndex) => {
      const path = [];
      for (let child = el; child.parentElement; child = child.parentElement) {
        const scope = child.parentElement;
        path.unshift(child.tagName.toLowerCase());
        if (!scope.matches(scopeSelector)) continue;
        const anchor = stableAnchor(scope, anchorIndex);
        if (anchor) {
          const selector = anchor.selector + ' > ' + path.join(' > ');
          if (uniquelyNames(el, selector)) return { selector, value: anchor.value };
        }
        // Above its row or item a path only says where the control sits, and another row can take that place.
        if (scope.matches('tr,li,article,[role="row"],[role="listitem"],[role="article"]')) break;
      }
      return null;
    };
    /** An input comes right after the read. The page editor keeps its references, so it never names a control by words it may change. */
    function collectBrowserElementReferences(picked, givenNodes, forInput = false) {
      const nodes = givenNodes ?? document.querySelectorAll('*');
      const readContext = newContextReader();
      const out = [];
      const byIdentity = new Map();
      const anchorIndex = !givenNodes ? { idOwner: new Map(), testIdOwner: new Map() } : undefined;
      // A full document query supplies every sibling in tree order.
      const positions = anchorIndex ? new Map() : undefined;
      const singleHtmlTagGroups = positions && document.contentType === 'text/html' ? new Map() : undefined;
      const siblingGroups = new Map();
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
        if (anchorIndex) {
          if (el.id) anchorIndex.idOwner.set(el.id, anchorIndex.idOwner.has(el.id) ? null : el);
          const tid = el.getAttribute?.('data-testid');
          if (tid) anchorIndex.testIdOwner.set(tid, anchorIndex.testIdOwner.has(tid) ? null : el);
        }
        if (positions) {
          const parent = el.parentElement;
          let groups = siblingGroups.get(parent);
          if (!groups) {
            groups = new Map();
            siblingGroups.set(parent, groups);
          }
          const tag = String(el.tagName || '').toLowerCase();
          let group = groups.get(tag);
          if (!group) {
            group = { count: 0 };
            groups.set(tag, group);
          }
          if (singleHtmlTagGroups) {
            const previous = singleHtmlTagGroups.get(tag);
            const htmlTag = el.namespaceURI === 'http://www.w3.org/1999/xhtml' && /^[a-z][\\w-]*$/u.test(tag);
            singleHtmlTagGroups.set(tag, htmlTag && (previous === undefined || previous === group) ? group : null);
          }
          group.count += 1;
          positions.set(el, { ordinal: group.count, group });
        }
        const entry = projected.get(el);
        const role = entry?.role ?? readRole(el);
        if (!roles.has(role)) continue;
        const name = entry?.name ?? readName(el);
        const key = JSON.stringify([role, name]);
        const group = byIdentity.get(key);
        if (group) group.push(entry ?? { el });
        else byIdentity.set(key, [entry ?? { el }]);
      }
      // A numbered ID can belong to the place instead of the control: after a sort the next row wears it.
      const isNumbered = anchor => /\\d/u.test(anchor.value);
      const distinguished = new Map();
      for (const group of byIdentity.values()) {
        const entriesByLabel = new Map();
        const alike = forInput && group.length > 1 ? group.map(entry => entry.el) : undefined;
        for (const entry of group) {
          entry.repeated = group.length > 1;
          const anchor = alike && stableAnchor(entry.el, anchorIndex);
          const { labels, inRow, row } = readContext(entry.el, entry.repeated, anchor && !isNumbered(anchor) ? undefined : alike);
          entry.row = row;
          // A unique control may supply all the text in its unnamed card.
          entry.labels = entry.repeated || inRow || (row && labels[0] !== entry.name) ? labels : [];
          // An ID can identify the position of a repeated control inside a card.
          entry.inRow = inRow;
          entry.placeOnly = entry.repeated && !!row;
          for (const label of entry.labels) {
            const matches = entriesByLabel.get(label);
            if (matches) matches.push(entry);
            else entriesByLabel.set(label, [entry]);
          }
        }
        const elementByLabel = new Map();
        for (const [label, matches] of entriesByLabel) {
          const first = matches[0];
          if (matches.length === 1) {
            elementByLabel.set(label, first.el);
            continue;
          }
          // Within one row, issue a reference for the same single rendered control an edit would resolve.
          if (!first.row || matches.some(entry => entry.row !== first.row)) continue;
          const target = resolveReferenceTarget(matches.map(entry => entry.el), el => window.getComputedStyle(el).visibility, 'rendered');
          if (target.element) elementByLabel.set(label, target.element);
        }
        for (const entry of group) {
          const label = entry.labels.find(label => elementByLabel.get(label) === entry.el);
          if (label) distinguished.set(entry, label);
        }
      }
      return out.map(entry => {
        const { el, role, name, repeated } = entry;
        const context = distinguished.get(entry);
        // A unique anchor can name a row's position. Prefer its distinguishing label for generated references.
        const own = context || entry.placeOnly ? null : stableAnchor(el, anchorIndex);
        const mayMove = own && forInput && name && isNumbered(own);
        const semantic = (!own || mayMove) && el.matches(projectedSelector) && /^[a-z][\\w-]*$/u.test(role) && ((repeated === false && !entry.inRow) || context)
          ? 'role=' + role + '[name=' + JSON.stringify(name) + '][context=' + JSON.stringify(context || '') + ']'
          : '';
        const anchor = semantic ? null : own || (!context && !entry.placeOnly && interactiveRole.test(role) ? stableScopeIdentity(el, scopeSelector, anchorIndex) : null);
        const selector = semantic || anchor?.selector;
        // A tag confined to one sibling group needs at most its ordinal. Otherwise the
        // full indexed path identifies its position without another document query.
        const tag = el.tagName.toLowerCase();
        const group = !selector && singleHtmlTagGroups?.get(tag);
        const position = group && positions.has(el)
          ? group.count === 1 ? tag : tag + ':nth-of-type(' + positions.get(el).ordinal + ')'
          : selectorPathFor(el, { positions, uniquelyNames: selector || positions ? undefined : uniquelyNames });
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
