import {
  parseLocator,
  readBrowserElementContext,
  readBrowserElementName,
  readBrowserElementRole,
  resolveBrowserLocatorElements,
  type BrowserLocatorScopeElement,
} from '@happier-dev/protocol/browser/automation/locators';
import type {
  DeploymentPageEditV1,
  DeploymentPagePartV1,
  DeploymentPageTargetV1,
} from '@happier-dev/protocol/deployments/deploymentPageEditsV1';

export type PageTargetFailure = 'not_found' | 'match_count' | 'unsupported_edit' | 'unscoped_row';
type TargetMatch = {
  elements: Element[];
  names: ReadonlyMap<Element, string>;
  recheck(ownsName?: (element: Element) => boolean): PageTargetFailure | undefined;
};

function matchPageTarget(
  document: Document, target: DeploymentPageTargetV1, ownedNames?: ReadonlyMap<Element, string>,
): TargetMatch | PageTargetFailure {
  const escape = document.defaultView!.CSS.escape;
  const locator = parseLocator(target.kind === 'id' ? `#${escape(target.id)}`
    : target.kind === 'data' ? `[${escape(target.attribute)}="${escape(target.value)}"]` : target.selector);
  const resolve = (readName: typeof readBrowserElementName = readBrowserElementName) =>
    resolveBrowserLocatorElements(locator, document, readName, readBrowserElementRole, readBrowserElementContext);
  const originalName: typeof readBrowserElementName = element =>
    ownedNames?.get(element as Element) ?? readBrowserElementName(element);
  const elements = resolve(originalName);
  if (elements.length !== target.matchCount) return elements.length === 0 ? 'not_found' : 'match_count';
  const context = locator.strategy === 'role' ? locator.context : undefined;
  // Native contains() takes Nodes. The shared resolver accepts a structural page element.
  const scopeOf = (element: Element) => readBrowserElementContext(element as Element & BrowserLocatorScopeElement);
  const rowOf = (element: Element) => element.closest('tr,li,article,[role="row"],[role="listitem"],[role="article"]');
  const names = new Map(elements.map(element => [element, originalName(element)]));
  const rows = new Map(elements.map(element => [element, { row: rowOf(element), scope: scopeOf(element) }]));
  const namedGroup = locator.strategy === 'role' && !!locator.name && target.matchCount > 1;
  if (!context && !namedGroup && [...rows.values()].some(({ row, scope }) => row && (target.kind !== 'id' || !scope.inRow))) return 'unscoped_row';
  return {
    elements,
    names,
    recheck(ownsName) {
      // Only a text value still owned by this edit can stand in for the original locator name.
      const current = resolve(element => {
        const node = element as Element;
        return ownsName?.(node) ? names.get(node) ?? readBrowserElementName(element) : readBrowserElementName(element);
      });
      if (current.length !== target.matchCount) return current.length === 0 ? 'not_found' : 'match_count';
      if (!current.every(element => names.has(element))) {
        return !context && [...rows.values()].some(entry => entry.row) ? 'unscoped_row' : 'not_found';
      }
      if (!context && current.some(element => {
        const before = rows.get(element)!;
        const now = scopeOf(element);
        return before.row !== rowOf(element) || (before.row && before.scope.labels.join('\n') !== now.labels.join('\n'));
      })) return 'unscoped_row';
    },
  };
}

export function resolvePageTarget(document: Document, target: DeploymentPageTargetV1): Element[] | PageTargetFailure {
  const match = matchPageTarget(document, target);
  return typeof match === 'string' ? match : match.elements;
}

export type PageEditEffect = {
  element: Element;
  slot: string;
  hiddenBefore?: boolean;
  present(): boolean;
  undo(): void;
  recheck(ownsName?: (element: Element) => boolean): PageTargetFailure | undefined;
};

function property<T>(element: Element, slot: string, read: () => T, write: (value: T) => void, value: T): Effect {
  const before = read();
  write(value);
  const written = read();
  return { element, slot, present: () => Object.is(read(), written), undo: () => write(before) };
}

function attribute(element: Element, name: string, value: string | null): Effect {
  return property(element, name, () => element.getAttribute(name), next => {
    if (next === null) element.removeAttribute(name);
    else element.setAttribute(name, next);
  }, value);
}

export function pageUrl(document: Document, source: string): string {
  const url = new URL(source, document.baseURI);
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) throw new Error('Unsupported asset URL');
  return url.href;
}

function createPart(document: Document, part: DeploymentPagePartV1): HTMLElement {
  switch (part.kind) {
    case 'link': {
      const link = document.createElement('a');
      link.href = pageUrl(document, part.href);
      link.textContent = part.text;
      return link;
    }
    case 'image': {
      const image = document.createElement('img');
      image.src = pageUrl(document, part.src);
      image.alt = part.alt;
      return image;
    }
    case 'button': {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = part.text;
      return button;
    }
    case 'text':
    case 'box': {
      const element = document.createElement(part.kind === 'text' ? 'span' : 'div');
      element.textContent = part.text ?? '';
      return element;
    }
  }
}

type Effect = Omit<PageEditEffect, 'recheck'>;

export function preparePageEdit(
  document: Document, edit: DeploymentPageEditV1, ownedNames: Map<Element, string>,
): (() => PageEditEffect[]) | PageTargetFailure {
  const match = matchPageTarget(document, edit.target, ownedNames);
  if (typeof match === 'string') return match;
  const relative = edit.kind === 'move' ? matchPageTarget(document, edit.relativeTo, ownedNames) : undefined;
  if (typeof relative === 'string') return relative;
  const apply = prepareEditEffects(document, edit, match.elements, relative?.elements);
  if (typeof apply === 'string') return apply;
  const recheck: PageEditEffect['recheck'] = ownsName => match.recheck(ownsName) ?? relative?.recheck(ownsName);
  return () => {
    const effects = apply();
    if (edit.kind === 'text') {
      // Later edits in this revision still address the elements by their original names.
      for (const [element, name] of match.names) ownedNames.set(element, name);
    }
    return effects.map(effect => ({ ...effect, recheck }));
  };
}

export function isPageEditTextElement(document: Document, element: Element): element is HTMLElement {
  return element instanceof document.defaultView!.HTMLElement
    && !element.matches('html, head, body, script, style, template, iframe, input, select, textarea')
    && !element.isContentEditable;
}

function prepareEditEffects(document: Document, edit: DeploymentPageEditV1, elements: Element[], anchors: Element[] = []): (() => Effect[]) | PageTargetFailure {
  switch (edit.kind) {
    case 'text':
      // Text edits are for page content. Exclude active content and controls that own editable data.
      if (elements.some(element => !isPageEditTextElement(document, element))) return 'unsupported_edit';
      return () => elements.map(element => {
        const before = Array.from(element.childNodes);
        const text = document.createTextNode(edit.text);
        element.replaceChildren(text);
        return {
          element, slot: 'children',
          present: () => element.childNodes.length === 1 && element.firstChild === text && text.data === edit.text,
          undo: () => element.replaceChildren(...before),
        };
      });
    case 'style':
      if (elements.some(element => !(element instanceof document.defaultView!.HTMLElement || element instanceof document.defaultView!.SVGElement))) return 'unsupported_edit';
      return () => (elements as (HTMLElement | SVGElement)[]).map(element => property(element, `style:${edit.property}`,
        () => JSON.stringify([element.style.getPropertyValue(edit.property), element.style.getPropertyPriority(edit.property)]),
        value => {
          const [current, priority]: [string, string] = JSON.parse(value);
          element.style.setProperty(edit.property, current, priority);
        }, JSON.stringify([edit.value, ''])));
    case 'hidden':
      return () => elements.map(element => {
        const hiddenBefore = element.hasAttribute('hidden');
        return { ...attribute(element, 'hidden', edit.hidden ? '' : null), hiddenBefore };
      });
    case 'link':
    case 'image': {
      if (elements.some(element => !element.matches(edit.kind === 'image' ? 'img' : 'a'))) return 'unsupported_edit';
      const url = pageUrl(document, edit.kind === 'image' ? edit.src : edit.href);
      return () => elements.flatMap(element => edit.kind === 'link' ? [attribute(element, 'href', url)] : [
        // Clear responsive candidates so the authored image is the one the browser uses.
        ...(element.parentElement?.matches('picture')
          ? Array.from(element.parentElement.querySelectorAll(':scope > source[srcset]'), source => attribute(source, 'srcset', null))
          : []),
        attribute(element, 'srcset', null), attribute(element, 'src', url),
        ...(edit.alt === undefined ? [] : [attribute(element, 'alt', edit.alt)]),
      ]);
    }
    case 'insert': {
      const parts = elements.map(() => createPart(document, edit.part));
      return () => elements.map((anchor, index) => {
        const part = parts[index]!;
        if (edit.position === 'before') anchor.before(part);
        if (edit.position === 'after') anchor.after(part);
        if (edit.position === 'prepend') anchor.prepend(part);
        if (edit.position === 'append') anchor.append(part);
        const parent = part.parentNode;
        return { element: part, slot: 'position', present: () => part.parentNode === parent, undo: () => part.remove() };
      });
    }
    case 'move': {
      const anchor = anchors[0];
      const parent = anchor?.parentNode;
      if (anchors.length !== 1 || !anchor || !parent || elements.some(element => element.contains(anchor) || element.parentNode !== parent)) return 'unsupported_edit';
      return () => {
        const before = elements.map(element => ({ element, next: element.nextSibling }));
        const group = document.createDocumentFragment();
        group.append(...elements);
        if (edit.position === 'before') anchor.before(group);
        else anchor.after(group);
        return before.map(({ element, next }) => ({
          element, slot: 'position',
          present: () => element.parentNode === parent && anchor.parentNode === parent
            && Boolean(element.compareDocumentPosition(anchor) & (edit.position === 'before' ? 4 : 2)),
          undo: () => parent.insertBefore(element, next?.parentNode === parent ? next : null),
        }));
      };
    }
  }
}
