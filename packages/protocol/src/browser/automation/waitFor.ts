import { stripBrowserDiagnosticUrlValues } from '../diagnostics/egress/url.js';
import type { ParsedLocator, resolveBrowserPointerTarget } from './locators.js';
import { browserContextSensitiveElementPredicate } from '../context/privacy.js';
import type { BrowserCheckExpectationV1, BrowserCheckOutcomeV1, BrowserCheckReasonV1, BrowserWaitCondition } from './v1.js';

function readWaitMatch(
  page: {
    locator: ParsedLocator | null;
    elements: readonly Element[];
    resolveTarget: typeof resolveBrowserPointerTarget;
    readVisibility: (element: Element) => string;
  },
  condition: BrowserWaitCondition | undefined,
): { present: true } | { text: string; revision: number } | { errorCode: 'selector_ambiguous' | 'selector_not_found' } | null {
  if (!condition) return page.elements.length > 0 ? { present: true } : null;
  const target = page.resolveTarget(page.elements, page.readVisibility, 'rendered', page.locator ?? undefined);
  if ('errorCode' in target) {
    const { errorCode } = target;
    if (errorCode === 'selector_ambiguous' || (errorCode === 'selector_not_found' && condition.since !== undefined)) {
      return { errorCode };
    }
    return null;
  }
  const { element } = target;
  const text = 'innerText' in element && typeof element.innerText === 'string'
    ? element.innerText
    : element.textContent ?? '';
  // FNV-1a over the page's text code units. The Action result redacts text at egress.
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  }
  const revision = hash >>> 0;
  return revision === condition.since ? null : { text, revision };
}

export function readBrowserCheck(
  expectation: BrowserCheckExpectationV1,
  page: { url: string } | {
    elements: readonly Element[];
    resolveTarget: typeof resolveBrowserPointerTarget;
    readVisibility: (element: Element) => string;
    isSensitive: (element: Element) => boolean;
  },
): { check: BrowserCheckOutcomeV1; protectedOperand?: true } | { errorCode: 'selector_ambiguous' } {
  const kind = expectation.kind;
  const expected = 'match' in expectation ? `${kind} ${expectation.match} ${expectation.value}`
    : 'value' in expectation ? `${kind} equals ${expectation.value}` : kind;
  let observed: string | number | boolean | undefined;
  let unavailable: BrowserCheckReasonV1 = 'no matching element';

  if (kind === 'url') {
    observed = 'url' in page ? page.url : undefined;
  } else if ('elements' in page && kind === 'count') {
    observed = page.elements.length;
  } else if ('elements' in page) {
    const { elements } = page;
    // Use the same target choice as page input. A native select can be represented by
    // a visible widget and a hidden backing field, so only a sole native select falls back.
    const target = page.resolveTarget(elements, page.readVisibility, kind === 'value'
      && elements.length === 1 && elements[0].tagName.toLowerCase() === 'select' ? 'allowHidden' : 'rendered');
    if (kind === 'visible' || kind === 'hidden') {
      const visible = !('errorCode' in target) || target.errorCode === 'selector_ambiguous';
      return { check: { met: kind === 'visible' ? visible : !visible, expected,
        observed: visible ? 'visible' : elements.length > 0 ? 'hidden' : unavailable } };
    }
    if ('errorCode' in target) {
      if (target.errorCode === 'selector_ambiguous') return { errorCode: target.errorCode };
      if (elements.length > 0) unavailable = 'no visible matching element';
    } else {
      const element = target.element;
      if (page.isSensitive(element)) {
        return { check: { met: false, expected: kind, observed: 'protected element', reason: 'protected element' },
          protectedOperand: true };
      } else if (kind === 'text') {
        observed = 'innerText' in element && typeof element.innerText === 'string'
          ? element.innerText : element.textContent ?? '';
      } else if (kind === 'value' && 'value' in element && typeof element.value === 'string') {
        observed = element.value;
      } else if (kind === 'checked' && 'checked' in element && typeof element.checked === 'boolean') {
        observed = element.checked;
      } else {
        unavailable = kind === 'checked' ? 'element has no checked' : 'element has no value';
      }
    }
  }

  const met = observed !== undefined && 'value' in expectation
    && ('match' in expectation && expectation.match === 'contains' && typeof observed === 'string'
      ? observed.includes(expectation.value) : observed === expectation.value);
  return { check: { met, expected, observed: observed === undefined ? unavailable : String(observed),
    ...(met ? {} : { reason: observed === undefined ? unavailable : 'the value was different' }) } };
}

export function readBrowserCheckUrl(expectation: Extract<BrowserCheckExpectationV1, { kind: 'url' }>, url: string) {
  return readBrowserCheck(expectation, { url: stripBrowserDiagnosticUrlValues(url) });
}

export function synthesizeBrowserCheckMatcher(): string {
  return `(${readBrowserCheck.toString()})`;
}

export function synthesizeBrowserCheckPrivacyPredicate(): string {
  return browserContextSensitiveElementPredicate;
}

/** Evaluated by both Browser Automation hosts, in the selected document. */
export function synthesizeBrowserWaitMatcher(): string {
  // The source loader can emit out-of-scope name helpers for nested declarations.
  return `(${readWaitMatch.toString()})`;
}
