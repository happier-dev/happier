import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { BrowserActiveTargetV1Schema, normalizeBrowserActiveTargetRect, readBrowserActiveTargetLabel } from '@happier-dev/protocol/browser/events/activeTarget';
import { browserViewContextId, browserViewKey } from '@happier-dev/protocol/browser/view/key';
import type { BrowserCheckExpectationV1 } from '@happier-dev/protocol/browser/automation/v1';
import { browserLocatorChangeError, isBrowserElementDisabled, namesBrowserAutomationTarget, normalizeBrowserAutomationLocator, parseLocator, prepareBrowserFieldValue, readBrowserAutomationFieldValue, readBrowserFocusedElement, resolveBrowserPointerTarget, resolveBrowserTextEntryTarget, setBrowserCheckableField, type ParsedLocator } from '@happier-dev/protocol/browser/automation/locators';
import { readBrowserCheckUrl, synthesizeBrowserCheckMatcher, synthesizeBrowserCheckPrivacyPredicate, synthesizeBrowserWaitMatcher } from '@happier-dev/protocol/browser/automation/waitFor';
import type { BrowserAutomationSecretFillRequestV1, BrowserAutomationActionRequestV1, BrowserAutomationJavaScriptDialogSummaryV1 } from '@happier-dev/protocol/browser/automation/v1';
import type { SecretFillSettlementV1 } from '@happier-dev/protocol/computer/v1';
import type { ConfidentialSecretFillTarget } from '../../../surfaces/confidentialSecretFill';

import type {
  BrowserCdpInputPoint,
  BrowserSidecarCdpPageHandle,
  BrowserSidecarContextCaptureSurface,
} from '../../sidecar/controlAdapter';
import { captureSnapshotMasking, snapshotTextMasker } from '../../context/cdp/snapshotMasking';
import type { BrowserContextRoutes } from '../../context/routes';
import type { BrowserDaemonControlAdapter } from '../../control/types';
import { BrowserSidecarCdpContextGoneError, BrowserSidecarCdpTransportError, isBrowserSidecarCdpCommandNotDispatched } from '../../sidecar/cdpTransport';
import { browserCdpOperationFailure } from '../cdpOperationFailure';
import { BrowserHttpUrlV1Schema } from '@happier-dev/protocol/browser/url';
import { redactSidecarContextUrl } from '../../sidecar/diagnostics/redaction';
import { readBrowserNamedKeyCode } from './namedKeys';
import type { BrowserAutomationAdapterExecuteResult, BrowserAutomationAdapterExecutionContext } from './types';
import { readBrowserPrintablePressKey, BrowserInteractionResultV1Schema, BrowserReviewedFormV1Schema, type BrowserReviewedFormV1 } from '@happier-dev/protocol/browser/automation/v1';
import type { BrowserAutomationViewRef } from '../owners';
import { holdSentFormsExpression, readReviewedFormExpression, readSentFormExpression, releaseHeldFormExpression, reviewedClickExpression, reviewedOutcomeExpression } from './reviewedForm';
import {
  synthesizeFirstLocatorReadExpression,
  synthesizeLocatorElementsExpression,
  synthesizeBrowserClickHitCheck,
  synthesizeLocatorNameExpression,
  synthesizeLocatorTargetExpression,
} from '../locators';
import type {
  BrowserAutomationCdpInputInput,
  BrowserAutomationCdpInputResult,
  BrowserAutomationCdpPageQueryInput,
  BrowserAutomationCdpPageQueryResult,
  BrowserAutomationCdpTransport,
} from './cdp';

function cdpModifiers(value: unknown): number | null {
  if (!Array.isArray(value)) return 0;
  let mask = 0;
  for (const modifier of value) {
    if (modifier === 'alt') mask |= 1;
    else if (modifier === 'control') mask |= 2;
    else if (modifier === 'meta') mask |= 4;
    else if (modifier === 'shift') mask |= 8;
    else return null; // CDP has no Fn modifier bit.
  }
  return mask;
}

function pressText(payload: Readonly<Record<string, unknown>>, modifiers: number): string {
  if (modifiers & ~8) return '';
  return payload.key === 'Enter' ? '\r' : readBrowserPrintablePressKey(payload) ?? '';
}

/**
 * Bridges the chromiumSidecar control adapter into the automation CDP transport seam (MCH-3).
 *
 * Navigation/mutation rides the real control-command producer. Read-only page queries
 * (snapshot/semanticSnapshot/queryElements/getStatus/getDiagnosticsSummary/waitFor) ride the SAME
 * live CDP transport the control adapter already opened — exposed via the optional
 * `BrowserSidecarContextCaptureSurface` (page handle + `dispatchPageCommand`). No second Chromium
 * connection is opened. When no context-capture surface is present (in-memory/QA adapters), queries
 * fail closed honestly (`runtime_unavailable`) — the navigation bit stays real either way.
 */

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringField(value: unknown, field: string): string | undefined {
  const r = record(value);
  const v = r?.[field];
  return typeof v === 'string' && v.length > 0 ? v : undefined;
}

function evaluateValue(result: unknown): unknown {
  const r = record(result);
  const evalResult = record(r?.result);
  if (!evalResult) return undefined;
  return evalResult.value;
}

function readCurrentHistoryEntry(history: unknown): Record<string, unknown> | null {
  const r = record(history);
  const currentIndex = r?.currentIndex;
  const entries = r?.entries;
  if (typeof currentIndex !== 'number' || !Number.isInteger(currentIndex) || !Array.isArray(entries)) {
    return null;
  }
  return record(entries[currentIndex]);
}

function queryLocatorExpression(selector: string | ParsedLocator): string {
  const locator = parseLocator(selector);
  return `(() => {
    const nodes = ${synthesizeLocatorElementsExpression(locator, true)};
    const elements = nodes.map(el => ({ tag: el.tagName.toLowerCase(), name: ${synthesizeLocatorNameExpression('el')} }));
    return { count: elements.length, elements, truncated: false };
  })()`;
}

function credentialElementExpression(locator: ParsedLocator): string {
  return `(${synthesizeLocatorTargetExpression(locator, 'allowHidden')}.element ?? null)`;
}

function waitForLocatorExpression(selector: string | ParsedLocator, condition: unknown): string {
  const locator = parseLocator(selector);
  if (condition === undefined) return `(() => !!(${synthesizeFirstLocatorReadExpression(locator)}))()`;
  return `${synthesizeBrowserWaitMatcher()}({
    locator: ${JSON.stringify(locator)},
    elements: ${synthesizeLocatorElementsExpression(locator, true)},
    resolveTarget: (${resolveBrowserPointerTarget.toString()}),
    readVisibility: element => getComputedStyle(element).visibility,
  }, ${JSON.stringify(condition)})`;
}

function checkLocatorExpression(selector: ParsedLocator, expectation: BrowserCheckExpectationV1): string {
  return `${synthesizeBrowserCheckMatcher()}(${JSON.stringify(expectation)}, {
    elements: ${synthesizeLocatorElementsExpression(selector, true)},
    resolveTarget: (${resolveBrowserPointerTarget.toString()}),
    readVisibility: element => getComputedStyle(element).visibility,
    isSensitive: ${synthesizeBrowserCheckPrivacyPredicate()},
  })`;
}

function activeTargetExpression(locator: ParsedLocator): string {
  const locatorLabel = locator.strategy === 'role' ? locator.name : locator.strategy === 'text' ? locator.text : undefined;
  return `
    const w = typeof innerWidth === 'number' ? innerWidth : 0;
    const h = typeof innerHeight === 'number' ? innerHeight : 0;
    const rect = (${normalizeBrowserActiveTargetRect.toString()})({ x: r.left, y: r.top, width: r.width, height: r.height }, { width: w, height: h });
    const label = (${readBrowserActiveTargetLabel.toString()})(el, 512, ${JSON.stringify(locatorLabel ?? '')});
    const activeTarget = rect ? { ...rect, ...(label ? { label } : {}) } : undefined;`;
}

// The page's own globals, as far as the function below reads them there. This program has no DOM types.
type PageElement = Readonly<{ id: string; getClientRects(): ArrayLike<Readonly<{ width: number; height: number }>> }>;
declare const document: Readonly<{ querySelectorAll(selector: string): ArrayLike<PageElement> }>;
declare const getComputedStyle: (element: PageElement) => Readonly<{ visibility: string }>;
declare const CSS: Readonly<{ escape(value: string): string }>;
declare const Element: Readonly<{ prototype: Readonly<{ getAttribute(this: PageElement, name: string): string | null }> }>;

function readPortableCredentialLocator(element: PageElement, resolve: typeof resolveBrowserPointerTarget): string | null {
  // This function runs from its serialized source in the page. A named local
  // function can acquire a source-loader helper that exists only in the host.
  for (const attribute of ['id', 'data-testid']) {
    const value = attribute === 'id' ? element.id : Element.prototype.getAttribute.call(element, attribute);
    if (!value) continue;
    const selector = attribute === 'id' ? '#' + CSS.escape(value) : '[data-testid="' + CSS.escape(value) + '"]';
    const target = resolve(Array.from(document.querySelectorAll(selector)), el => getComputedStyle(el).visibility, 'allowHidden');
    if ('element' in target && target.element === element) return selector;
  }
  return null;
}

const portableCredentialLocator = (el: string) => `(${readPortableCredentialLocator.toString()})(${el}, ${resolveBrowserPointerTarget.toString()})`;
const protectedOperandExpression = `const protectedOperand = (${synthesizeBrowserCheckPrivacyPredicate()})(el);`;
const protectedFieldLocatorExpression = `protectedFieldLocator: protectedOperand && el.tagName !== 'IFRAME' && el.tagName !== 'FRAME' ? ${portableCredentialLocator('el')} : null`;

// A field inside a frame counts as protected because this predicate reads one document.
function protectedOperandEvidence(value: Readonly<{ protectedOperand?: unknown; protectedFieldLocator?: unknown }> | null | undefined) {
  if (value?.protectedOperand !== true) return {};
  const locator = value.protectedFieldLocator;
  return { protectedOperand: true as const,
    ...(typeof locator === 'string' && locator.length > 0 ? { protectedFieldLocator: locator } : {}) };
}

const focusedOperandExpression = (typing: boolean) => `(() => {
    const el = (${readBrowserFocusedElement.toString()})(document);
    if (!el) return {};
    const protectedOperand = el.tagName === 'IFRAME' || el.tagName === 'FRAME' || (${synthesizeBrowserCheckPrivacyPredicate()})(el);
    return {
      protectedOperand, ${protectedFieldLocatorExpression},
      ${typing ? `rejected: !(${resolveBrowserTextEntryTarget.toString()})(el, ${isBrowserElementDisabled.toString()}, 'focused')` : ''}
    };
  })()`;

type ClickLookup = 'beforeMove' | 'afterMove' | BrowserCdpInputPoint;

// Positions the rendered target for input and reads its center without carrying field values.
function elementCenterReader(
  locator: ParsedLocator,
  focus: 'none' | 'attempt' | 'require',
  observeOperand = false,
  typing = false,
  clickLookup?: ClickLookup,
  activatesLabel = false,
  forPress = false,
  reviewKey?: 'Enter' | 'Space',
): string {
  return `(${forPress ? 'async ' : ''}target => {
    if ('errorCode' in target) return target;
    const el = target.element;
    ${clickLookup ? `if ((${isBrowserElementDisabled.toString()})(el)) return { errorCode: 'field_value_rejected' };` : ''}
    ${typing ? `const resolveField = () => (${resolveBrowserTextEntryTarget.toString()})(el, ${isBrowserElementDisabled.toString()}, 'type');
    const focusTarget = resolveField();
    if (!focusTarget) return { errorCode: 'field_value_rejected' };` : focus === 'none' ? '' : 'const focusTarget = el;'}
    ${typeof clickLookup === 'object' ? '' : clickLookup === 'afterMove'
      ? "el.scrollIntoView({ block: 'nearest', inline: 'nearest' });" : "el.scrollIntoView({ block: 'center', inline: 'center' });"}
    ${focus === 'none' ? '' : `
    if (typeof focusTarget.focus === 'function') { try { focusTarget.focus(); } catch {} }
    ${forPress ? 'await new Promise(next => setTimeout(next)); // A page that moves focus on focus often does so in its next task; the key must not land there.\n    ' : ''}const current = locate();
    const errorCode = (${browserLocatorChangeError.toString()})(el, current);
    if (errorCode) return { errorCode, afterFocus: true };`}
    ${typing ? `if (resolveField() !== focusTarget) return { errorCode: 'field_value_rejected', afterFocus: true };` : ''}
    const r = el.getBoundingClientRect();
    // An inline element can wrap: its union rectangle's center may hit empty
    // space between lines. Pointer input belongs inside an actual fragment.
    const pointRect = el.getClientRects()[${focus === 'none' ? 'target' : 'current'}.fragmentIndex];
    if (!pointRect || pointRect.width <= 0 || pointRect.height <= 0) return null;
    ${focus === 'require' ? `if (${typing || forPress ? `(${readBrowserFocusedElement.toString()})(document)` : 'document.activeElement'} !== focusTarget)
      return ${forPress ? "{ errorCode: 'selector_not_found', afterFocus: true }" : 'null'};` : ''}
    const point = ${typeof clickLookup === 'object' ? JSON.stringify(clickLookup)
      : '{ x: pointRect.left + pointRect.width / 2, y: pointRect.top + pointRect.height / 2 }'};
    ${clickLookup && clickLookup !== 'beforeMove'
      ? `if (!${synthesizeBrowserClickHitCheck('point.x', 'point.y', activatesLabel)}) return { errorCode: 'selector_not_found' };` : ''}
    ${!clickLookup || clickLookup === 'afterMove' ? activeTargetExpression(locator) : ''}
    ${observeOperand ? protectedOperandExpression : ''}
    return { ...point ${!clickLookup || clickLookup === 'afterMove' ? ', activeTarget' : ''}
      ${observeOperand ? `, protectedOperand, ${protectedFieldLocatorExpression}` : ''}
      ${reviewKey ? `, sentForm: ${readSentFormExpression(reviewKey, undefined, 'focusTarget')}` : ''} };
  })`;
}

/**
 * Lets the next text or key reach only this control, and remembers whether it did. The page can move its focus between
 * the last look and the input; what arrives elsewhere is stopped before the other control hears of it.
 */
const guardInputDelivery = `(control, kind) => {
  const page = document.defaultView;
  const guard = {
    // What a frame receives is not seen here.
    control, before: control.value, delivered: /^I?FRAME$/.test(control.tagName),
    // The browser cuts off what a field with a maxlength has no room for.
    room: control.maxLength >= 0 ? control.maxLength - control.value.length + control.selectionEnd - control.selectionStart : Infinity,
    handleEvent(event) {
      page.removeEventListener(kind, guard, true);
      const receiver = event.composedPath()[0];
      if (receiver === control || receiver instanceof Node && control.contains(receiver)) guard.delivered = true;
      else { event.preventDefault(); event.stopImmediatePropagation(); }
    },
    end() { page.removeEventListener(kind, guard, true); return guard.delivered; },
  };
  page.addEventListener(kind, guard, true);
  return guard;
}`;

function dragPointsExpression(source: ParsedLocator | null, destination: ParsedLocator | null): string {
  return `(() => {
    // Resolving both endpoints before preparing either keeps a refused drag from scrolling the page.
    const source = ${source ? synthesizeLocatorTargetExpression(source, 'rendered') : 'null'};
    if (source && 'errorCode' in source) return source;
    const destination = ${destination ? synthesizeLocatorTargetExpression(destination, 'rendered') : 'null'};
    if (destination && 'errorCode' in destination) return destination;
    return {
      from: ${source ? `${elementCenterReader(source, 'none')}(source)` : 'null'},
      to: ${destination ? `${elementCenterReader(destination, 'none')}(destination)` : 'null'},
    };
  })()`;
}

function fieldEditExpression(selector: string | ParsedLocator, value: string, action: 'setValue' | 'select'): string {
  const locator = parseLocator(selector);
  return `(() => {
    const locate = () => ${synthesizeLocatorTargetExpression(locator, 'allowHidden')};
    const target = locate();
    if ('errorCode' in target) return { result: target.errorCode };
    const el = target.element;
    const r = el.getBoundingClientRect();
    ${activeTargetExpression(locator)}
    ${protectedOperandExpression}
    const value = ${JSON.stringify(value)};
    const isDisabled = ${isBrowserElementDisabled.toString()};
    const locatorChangeError = ${browserLocatorChangeError.toString()};
    const notify = () => {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      const errorCode = el.isConnected && locatorChangeError(el, locate());
      if (errorCode) return { errorCode };
      el.dispatchEvent(new Event('change', { bubbles: true }));
      const current = locate();
      // A change listener may render a replacement. Success still requires the value on the named control.
      if ('errorCode' in current || !el.isConnected) return current;
      const changed = locatorChangeError(el, current);
      return changed ? { errorCode: changed } : current;
    };
    let matched = false;
    const protectedFieldLocator = ${action === 'setValue' ? `protectedOperand ? ${portableCredentialLocator('el')} : null` : 'null'};
    const result = (() => {
      ${action === 'setValue' ? setValueBody : selectOptionBody}
    })();
    return { result, activeTarget, protectedOperand, matched, protectedFieldLocator };
  })()`;
}

const setValueBody = `
    const isField = el => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
    if (!(${resolveBrowserTextEntryTarget.toString()})(el, isDisabled, 'setValue')) return 'field_value_rejected';
    const checkable = (${setBrowserCheckableField.toString()})(el, value, field => locatorChangeError(field, locate()));
    if (checkable) {
      matched = checkable.matched;
      return checkable.errorCode ?? true;
    }
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const prepared = (${prepareBrowserFieldValue.toString()})(el, value, proto);
    if (!prepared) return 'field_value_rejected';
    const expected = prepared.value;
    if (el.value === expected) return true;
    prepared.set.call(el, expected);
    matched = true;
    const target = notify();
    if ('errorCode' in target) return target.errorCode;
    const current = target.element;
    return isField(current) && current.value === expected ? true : 'field_value_rejected';
`;

const selectOptionBody = `
    if (!(el instanceof HTMLSelectElement) || isDisabled(el)) return 'field_value_rejected';
    const matches = option => option.value === value && !isDisabled(option);
    // Several options can share a value; one of them that is chosen already stays.
    if (el.selectedOptions.length === 1 && matches(el.selectedOptions[0])) return true;
    const index = Array.from(el.options).findIndex(matches);
    if (index === -1) return 'field_value_rejected';
    // The single-value action selects just one option, including on a multiple select.
    el.selectedIndex = index;
    matched = true;
    const target = notify();
    if ('errorCode' in target) return target.errorCode;
    const current = target.element;
    return current instanceof HTMLSelectElement && current.selectedOptions.length === 1 && current.value === value
      ? true : 'field_value_rejected';
`;

function readPoint(value: unknown): BrowserCdpInputPoint | null {
  const r = record(value);
  if (!r) return null;
  const x = r.x;
  const y = r.y;
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
    return null;
  }
  return { x, y };
}

export function createControlAdapterAutomationTransport(input: Readonly<{
  adapter: BrowserDaemonControlAdapter;
  /**
   * Optional rich browser-context route. Production startup passes the canonical context route when
   * `browser.context` is enabled, so agent snapshot verbs consume the same producer as context
   * attach/capture instead of rebuilding a parallel snapshot path in automation.
   */
  browserContext?: Pick<BrowserContextRoutes, 'captureSnapshot'>;
  /**
   * Optional live CDP read surface (MCH-3). When present, read-only page queries dispatch over the
   * SAME transport + view bindings the control adapter opened. Absent ⇒ queries fail closed.
   */
  contextCapture?: BrowserSidecarContextCaptureSurface;
  /**
   * Optional diagnostics summarizer for `getDiagnosticsSummary` queries. Reads the redacted
   * diagnostics ring; never a live DOM query.
   */
  summarizeDiagnostics?: (input: Readonly<{
    browserSessionId: string;
    viewId: string;
    navigationGeneration: number;
  }>) => Readonly<{ summary: string; truncated?: boolean }> | null;
}>): BrowserAutomationCdpTransport {
  const contextCapture = input.contextCapture;
  // A viewer's held pointer spans admitted commands; its custody owner releases this on yield/close.
  const viewerPointers = new Map<string, { handle: BrowserSidecarCdpPageHandle; mouse: Record<string, unknown> }>();
  const releaseInput = async (view: BrowserAutomationViewRef): Promise<void> => {
    const key = browserViewKey(view);
    const held = viewerPointers.get(key);
    if (!held) return;
    await dispatchPageCommand(held.handle, 'Input.dispatchMouseEvent', { ...held.mouse, type: 'mouseReleased', buttons: 0 });
    viewerPointers.delete(key);
  };

  type CredentialTarget = Pick<BrowserAutomationSecretFillRequestV1,
    'browserSessionId' | 'viewId' | 'tabId' | 'frameId' | 'documentId' | 'navigationGeneration' | 'origin' | 'field'>;
  type Refusal = Extract<SecretFillSettlementV1, { status: 'refused' }>;

  // The installed browser reports 'idle': its document identity and origin are still proven on every read.
  const documentSettled = (state: string | undefined) => state === 'ready' || state === 'idle';

  function currentCredentialHandle(target: CredentialTarget): BrowserSidecarCdpPageHandle | null {
    if (!contextCapture || !input.adapter.ownsView(target)) return null;
    const handle = contextCapture.resolvePageHandle(target);
    const navigation = contextCapture.getNavigationState?.(target);
    return handle?.targetId === target.tabId && navigation?.navigationGeneration === target.navigationGeneration
      && documentSettled(navigation.loadingState) ? handle : null;
  }

  function findFrame(tree: unknown, frameId: string): Record<string, unknown> | null {
    const node = record(tree);
    const frame = record(node?.frame);
    if (frame?.id === frameId) return frame;
    for (const child of Array.isArray(node?.childFrames) ? node.childFrames : []) {
      const found = findFrame(child, frameId);
      if (found) return found;
    }
    return null;
  }

  async function releaseCredentialObjects(handle: BrowserSidecarCdpPageHandle, objects: string[]): Promise<void> {
    for (const objectId of objects.splice(0)) {
      try { await dispatchPageCommand(handle, 'Runtime.releaseObject', { objectId }); } catch { /* No private error escapes cleanup. */ }
    }
  }

  async function proveCredentialTarget(target: CredentialTarget, objects: string[], signal?: AbortSignal,
    focus: 'require' | 'acquire' | 'ignore' = 'require'): Promise<Readonly<{
    handle: BrowserSidecarCdpPageHandle; fieldObjectId: string; executionContextId: number;
  }> | null> {
    const handle = currentCredentialHandle(target);
    if (!handle || signal?.aborted || !/^[1-9]\d*$/u.test(target.field.fieldId)
      || target.field.focusId !== target.field.fieldId) return null;
    const isCurrent = () => {
      const current = currentCredentialHandle(target);
      return !signal?.aborted && current?.targetId === handle.targetId && current?.sessionId === handle.sessionId;
    };
    const read = async (method: string, params?: Record<string, unknown>) => {
      if (!isCurrent()) return undefined;
      const result = await dispatchPageCommand(handle, method, params);
      return isCurrent() ? result : undefined;
    };
    const frame = findFrame(record(await read('Page.getFrameTree'))?.frameTree, target.frameId);
    if (frame?.loaderId !== target.documentId || frame?.securityOrigin !== target.origin) return null;
    // Isolated-world DOM bindings prevent page-defined getters/methods from supplying the proof.
    const world = record(await read('Page.createIsolatedWorld', { frameId: target.frameId, worldName: 'happier-confidential-input' }));
    const executionContextId = world?.executionContextId;
    if (typeof executionContextId !== 'number') return null;
    const elementExpression = credentialElementExpression(parseLocator(target.field.locator));
    const resolve = async (expression: string) => {
      const remote = record(await read('Runtime.evaluate', { expression, contextId: executionContextId,
        returnByValue: false, awaitPromise: false, silent: true }));
      const objectId = stringField(remote?.result, 'objectId');
      if (objectId) objects.push(objectId);
      return objectId;
    };
    const fieldObjectId = await resolve(elementExpression);
    if (!fieldObjectId || !isCurrent()) return null;
    const matchesField = async (objectId: string) => {
      const node = record(record(await read('DOM.describeNode', { objectId, depth: 0 }))?.node);
      return String(node?.backendNodeId) === target.field.fieldId;
    };
    if (!await matchesField(fieldObjectId)) return null;
    if (focus === 'acquire') {
      // Query discovery can identify an unfocused input. Focus only that proven node,
      // through isolated-world native bindings, before the final delivery proof.
      await read('Runtime.callFunctionOn', { objectId: fieldObjectId, returnByValue: true, silent: true,
        functionDeclaration: 'function() { HTMLElement.prototype.focus.call(this); }' });
    }
    if (focus !== 'ignore') {
      const activeObjectId = await resolve('document.activeElement');
      if (!activeObjectId || !await matchesField(activeObjectId)) return null;
    }
    const finalFrame = findFrame(record(await read('Page.getFrameTree'))?.frameTree, target.frameId);
    if (finalFrame?.loaderId !== target.documentId || finalFrame?.securityOrigin !== target.origin) return null;
    const valid = evaluateValue(await read('Runtime.callFunctionOn', {
      objectId: fieldObjectId, returnByValue: true, silent: true,
      functionDeclaration: `function() { return this.isConnected && this.ownerDocument === document
        ${focus !== 'ignore' ? '&& document.hasFocus() && document.activeElement === this' : ''} && (${elementExpression}) === this
        && location.origin === ${JSON.stringify(target.origin)} && !this.disabled && !this.readOnly
        && (this instanceof HTMLTextAreaElement || (this instanceof HTMLInputElement
          && ['text','password','email','search','tel','url','number'].includes(this.type))); }`,
    }));
    return valid === true && isCurrent() ? { handle, fieldObjectId, executionContextId } : null;
  }

  async function prepareConfidentialFill(request: BrowserAutomationSecretFillRequestV1): Promise<ConfidentialSecretFillTarget | Refusal> {
    if (!contextCapture?.getNavigationState) return { status: 'refused', code: 'field_verification_unsupported' };
    const handle = contextCapture.resolvePageHandle(request);
    if (!handle) return { status: 'refused', code: 'target_unavailable' };
    const objects: string[] = [];
    let finished = false;
    let fillStarted = false;
    let settlement: SecretFillSettlementV1 | undefined;
    let submitStarted = false;
    let submitSettlement: NonNullable<Extract<SecretFillSettlementV1, { status: 'filled' }>['submit']> | undefined;
    return {
      ...(contextCapture.resolveNativeObservation?.(request) === 'not_observable'
        ? { nativeObservation: 'not_observable' as const } : {}),
      async isSafe() {
        // A live invocation still needs its hold. Clearing a field or changing loaders cannot
        // establish safety after delivery: page script and Chromium's back/forward cache can retain it.
        return finished && settlement?.status !== 'filled' && settlement?.status !== 'unknown';
      },
      async fill(value, signal) {
        let text: string | undefined;
        let parameters: Record<string, unknown> | undefined;
        let issued = false;
        try {
          if (fillStarted) return settlement ?? { status: 'unknown', code: 'delivery_unknown' };
          fillStarted = true;
          if (signal?.aborted) return settlement = { status: 'canceled', code: 'canceled' };
          if (finished) return settlement = { status: 'refused', code: 'target_changed' };
          if (!await proveCredentialTarget(request, objects, signal, 'acquire')) {
            return settlement = signal?.aborted ? { status: 'canceled', code: 'canceled' }
              : { status: 'refused', code: 'target_changed' };
          }
          // The service's input owner serializes this sequence. The installed browser records
          // the tab hold before delivery. D46 accepts the residual verify→insert micro-race.
          text = new TextDecoder('utf-8', { fatal: true }).decode(value);
          parameters = { text };
          issued = true;
          await dispatchPageCommand(handle, 'Input.insertText', parameters, {}, { confidential: true });
          return settlement = { status: 'filled', code: 'filled' };
        } catch (error) {
          return settlement = issued && !isBrowserSidecarCdpCommandNotDispatched(error) ? { status: 'unknown', code: 'delivery_unknown' }
            : signal?.aborted ? { status: 'canceled', code: 'canceled' }
              : { status: 'refused', code: 'target_changed' };
        } finally {
          value.fill(0);
          if (parameters) delete parameters.text;
          parameters = undefined;
          text = undefined;
        }
      },
      ...(request.submit ? { async submit(signal?: AbortSignal) {
        if (submitStarted) return submitSettlement ?? { status: 'unknown' as const, code: 'submit_unknown' as const };
        if (finished || settlement?.status !== 'filled' || signal?.aborted) {
          return { status: 'refused' as const, code: 'submit_refused' as const };
        }
        const submit = request.submit!;
        let issued = false;
        try {
          const proof = await proveCredentialTarget(request, objects, signal);
          if (!proof || !/^[1-9]\d*$/u.test(submit.controlId)) return { status: 'refused' as const, code: 'submit_refused' as const };
          const controlExpression = `(${synthesizeLocatorTargetExpression(parseLocator(submit.locator), 'rendered')}.element ?? null)`;
          const remote = await dispatchPageCommand(handle, 'Runtime.evaluate', { expression: controlExpression,
            contextId: proof.executionContextId, returnByValue: false, awaitPromise: false, silent: true });
          const objectId = stringField(record(remote)?.result, 'objectId');
          if (objectId) objects.push(objectId);
          if (!objectId || !currentCredentialHandle(request) || signal?.aborted) return { status: 'refused' as const, code: 'submit_refused' as const };
          const node = record(record(await dispatchPageCommand(handle, 'DOM.describeNode', { objectId, depth: 0 }))?.node);
          if (String(node?.backendNodeId) !== submit.controlId || !currentCredentialHandle(request) || signal?.aborted) {
            return { status: 'refused' as const, code: 'submit_refused' as const };
          }
          const finalProof = await proveCredentialTarget(request, objects, signal);
          if (!finalProof) return { status: 'refused' as const, code: 'submit_refused' as const };
          submitStarted = true;
          issued = true;
          // Only the separately reviewed exact control is activated. There is no generic Enter
          // fallback, coordinate click, caller script or credential argument in this step.
          const response = await dispatchPageCommand(handle, 'Runtime.callFunctionOn', {
            objectId, arguments: [{ objectId: finalProof.fieldObjectId }], returnByValue: true, silent: true,
            functionDeclaration: `function(field) {
              if (!this.isConnected || this.ownerDocument !== document || !field.isConnected
                || field.ownerDocument !== document || !document.hasFocus() || document.activeElement !== field
                || (${credentialElementExpression(parseLocator(request.field.locator))}) !== field
                || (${controlExpression}) !== this || location.origin !== ${JSON.stringify(request.origin)}
                || this.matches(':disabled') || !(this instanceof HTMLButtonElement || (this instanceof HTMLInputElement
                  && ['submit','button'].includes(this.type)))) return false;
              HTMLElement.prototype.click.call(this); return true;
            }`,
          });
          const clicked = record(response)?.exceptionDetails ? undefined : evaluateValue(response);
          return submitSettlement = clicked === true ? { status: 'submitted', code: 'submitted' }
            : clicked === false ? { status: 'refused', code: 'submit_refused' }
              : { status: 'unknown', code: 'submit_unknown' };
        } catch (error) {
          return submitSettlement = issued && !isBrowserSidecarCdpCommandNotDispatched(error) ? { status: 'unknown', code: 'submit_unknown' }
            : { status: 'refused', code: 'submit_refused' };
        }
      } } : {}),
      async finish() {
        finished = true;
        await releaseCredentialObjects(handle, objects);
      },
    };
  }

  async function readFocusedCredentialTarget(view: BrowserAutomationViewRef, requestedLocator?: ParsedLocator): Promise<CredentialTarget | undefined> {
    const handle = contextCapture?.resolvePageHandle(view);
    const navigation = contextCapture?.getNavigationState?.(view);
    if (!handle || !navigation || !documentSettled(navigation.loadingState) || !input.adapter.ownsView(view)) return undefined;
    const objects: string[] = [];
    const current = () => {
      const bound = contextCapture?.resolvePageHandle(view);
      const state = contextCapture?.getNavigationState?.(view);
      return input.adapter.ownsView(view) && bound?.targetId === handle.targetId && bound?.sessionId === handle.sessionId
        && state?.navigationGeneration === navigation.navigationGeneration && documentSettled(state.loadingState);
    };
    try {
      const tree = record(await dispatchPageCommand(handle, 'Page.getFrameTree'));
      if (!current()) return undefined;
      const frame = record(record(tree?.frameTree)?.frame);
      const frameId = stringField(frame, 'id');
      const documentId = stringField(frame, 'loaderId');
      const origin = stringField(frame, 'securityOrigin');
      if (!frameId || !documentId || !origin || !/^https?:\/\//u.test(origin)) return undefined;
      const world = record(await dispatchPageCommand(handle, 'Page.createIsolatedWorld', { frameId, worldName: 'happier-confidential-input' }));
      if (!current() || typeof world?.executionContextId !== 'number') return undefined;
      const remote = await dispatchPageCommand(handle, 'Runtime.evaluate', {
        expression: requestedLocator ? credentialElementExpression(requestedLocator) : 'document.activeElement',
        contextId: world.executionContextId, returnByValue: false, awaitPromise: false, silent: true });
      const objectId = stringField(record(remote)?.result, 'objectId');
      if (objectId) objects.push(objectId);
      if (!objectId || !current()) return undefined;
      const node = record(record(await dispatchPageCommand(handle, 'DOM.describeNode', { objectId, depth: 0 }))?.node);
      if (!current() || typeof node?.backendNodeId !== 'number' || !Number.isSafeInteger(node.backendNodeId) || node.backendNodeId < 1) return undefined;
      const locator = evaluateValue(await dispatchPageCommand(handle, 'Runtime.callFunctionOn', {
        objectId, returnByValue: true, silent: true,
        functionDeclaration: `function() {
          return ${portableCredentialLocator('this')};
        }`,
      }));
      if (!current() || typeof locator !== 'string' || !locator || locator.length > 256) return undefined;
      const target: CredentialTarget = { browserSessionId: view.browserSessionId, viewId: view.viewId,
        tabId: handle.targetId, frameId, documentId,
        navigationGeneration: navigation.navigationGeneration, origin,
        field: { fieldId: String(node.backendNodeId), focusId: String(node.backendNodeId), locator } };
      // Query discovery identifies the requested field without moving focus. Delivery still
      // proves the exact focused node after the person's confidential choice.
      return await proveCredentialTarget(target, objects, undefined, requestedLocator === undefined ? 'require' : 'ignore') ? target : undefined;
    } catch { return undefined; }
    finally { await releaseCredentialObjects(handle, objects); }
  }

  async function dispatchRichSnapshot(
    query: BrowserAutomationCdpPageQueryInput,
    options?: Readonly<{ includeScreenshot?: boolean }>,
  ): Promise<BrowserAutomationCdpPageQueryResult> {
    if (!input.browserContext?.captureSnapshot) return { ok: false, errorCode: 'runtime_unavailable' };
    const document = await contextCapture?.awaitInitialDocument?.(query);
    if (document && document !== 'committed') return { ok: false, errorCode: document };
    const snapshot = await input.browserContext.captureSnapshot({
      browserSessionId: query.browserSessionId,
      viewId: query.viewId,
      navigationGeneration: query.navigationGeneration,
      contextId: browserViewContextId(query),
      ...(options?.includeScreenshot === undefined ? {} : { includeScreenshot: options.includeScreenshot }),
    }, { signal: query.signal, deadlineMs: query.deadlineMs });
    const payload = record(snapshot);
    if (!payload) {
      return { ok: false, errorCode: 'runtime_unavailable' };
    }
    if (payload.ok === false) {
      return {
        ok: false,
        errorCode: payload.errorCode === 'invalid_parameters' ? 'unsupported_action' : 'runtime_unavailable',
      };
    }
    return { ok: true, data: payload };
  }

  async function dispatchPageCommand(
    handle: BrowserSidecarCdpPageHandle,
    method: string,
    params?: Record<string, unknown>,
    context: BrowserAutomationAdapterExecutionContext = {},
    inputFacts?: Readonly<{ agentPointer?: BrowserCdpInputPoint; confidential?: true }>,
  ): Promise<unknown> {
    if (!contextCapture) return undefined;
    if (context.signal?.aborted) throw new DOMException('Browser automation canceled', 'AbortError');
    if (context.deadlineMs !== undefined && Date.now() >= context.deadlineMs) {
      throw new BrowserSidecarCdpTransportError('cdp_request_timeout', 'Browser automation deadline elapsed before dispatch.', 'not_dispatched');
    }
    return contextCapture.transport.dispatchPageCommand({
      ...(context.signal ? { signal: context.signal } : {}),
      ...(context.deadlineMs !== undefined ? { deadlineMs: context.deadlineMs } : {}),
      ...(context.requester ? { requester: context.requester } : {}),
      ...(context.sessionBrowserAccess ? { sessionBrowserAccess: context.sessionBrowserAccess } : {}),
      ...(context.sessionBrowserPolicy ? { sessionBrowserPolicy: context.sessionBrowserPolicy } : {}),
      ...handle,
      method,
      ...(params ? { params } : {}),
      ...inputFacts,
    });
  }

  async function evaluate(handle: BrowserSidecarCdpPageHandle, expression: string, context: BrowserAutomationAdapterExecutionContext = {}, contextId?: number, awaitPromise = false): Promise<unknown> {
    return dispatchPageCommand(handle, 'Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise,
      ...(contextId === undefined ? {} : { contextId }),
    }, context);
  }

  /** The main frame's isolated world for reviewed submits; Chromium keeps one per document and name. */
  async function reviewedWorld(handle: BrowserSidecarCdpPageHandle, context: BrowserAutomationAdapterExecutionContext): Promise<number | null> {
    const tree = record(await dispatchPageCommand(handle, 'Page.getFrameTree', undefined, context));
    const frameId = stringField(record(tree?.frameTree)?.frame, 'id');
    if (!frameId) return null;
    const world = record(await dispatchPageCommand(handle, 'Page.createIsolatedWorld', {
      frameId, worldName: 'happier-reviewed-click',
    }, context));
    return typeof world?.executionContextId === 'number' ? world.executionContextId : null;
  }

  /** Look at the page until it answers the reviewed click. The action's own deadline ends the look, never the click. */
  async function observeReviewedOutcome(
    handle: BrowserSidecarCdpPageHandle, locator: string, form: BrowserReviewedFormV1, context: BrowserAutomationAdapterExecutionContext,
  ): Promise<BrowserAutomationCdpInputResult> {
    let last = BrowserInteractionResultV1Schema.parse({ kind: 'submission', outcome: 'unconfirmed', messages: [] });
    let formEmptied = false;
    // An acknowledged activation gets one look even if Take over stopped further observation.
    const { signal, ...scope } = context;
    const look = signal?.aborted ? scope : context;
    do {
      if (context.deadlineMs !== undefined && Date.now() >= context.deadlineMs) break;
      try {
        const contextId = await reviewedWorld(handle, look);
        const seen = contextId === null ? null
          : record(evaluateValue(await evaluate(handle, reviewedOutcomeExpression(locator, form), look, contextId)));
        const parsed = BrowserInteractionResultV1Schema.safeParse({ kind: 'submission', outcome: seen?.outcome, messages: seen?.messages });
        if (parsed.success) {
          last = parsed.data;
          formEmptied = seen?.formEmptied === true;
        }
        if (seen?.settled === true) break;
      } catch {
        // A navigation replaces the document mid-look; the next look reads the new one.
      }
      // Direct seam callers have no containing action; they get a single look.
      if (signal?.aborted || context.deadlineMs === undefined) break;
      await delay(Math.min(100, Math.max(0, context.deadlineMs - Date.now())));
    } while (!signal?.aborted);
    return { ok: true, interactionResult: last, ...(formEmptied ? { data: { formEmptied } } : {}) };
  }

  async function withHandledDialogs(
    handle: BrowserSidecarCdpPageHandle,
    context: BrowserAutomationAdapterExecutionContext,
    execute: () => Promise<BrowserAutomationAdapterExecuteResult>,
    response?: BrowserAutomationActionRequestV1['dialogResponse'],
  ): Promise<BrowserAutomationAdapterExecuteResult> {
    type Dialog = NonNullable<BrowserAutomationJavaScriptDialogSummaryV1['dialogs']>[number];
    const handlings: Promise<Dialog | null>[] = [];
    let responseUsed = false;
    let failed = false;
    let uncertainHandling = false;
    const unsubscribe = contextCapture?.subscribeCdpEvents?.(event => {
      if (event.method !== 'Page.javascriptDialogOpening' || event.sessionId !== handle.sessionId) return;
      const type = event.params?.type;
      const kind = type === 'alert' || type === 'confirm' || type === 'prompt' || type === 'beforeunload' ? type : 'unknown';
      const message = typeof event.params?.message === 'string' ? event.params.message : '';
      const matches = typeof event.params?.message === 'string' && !context.signal?.aborted
        && !responseUsed && response?.kind === kind && response.message === message;
      // Claim synchronously: resuming this page can open another dialog before the CDP ack arrives.
      if (matches) responseUsed = true;
      const accept = matches && response?.accept === true;
      const dialog: Dialog = { kind, message, handling: accept ? 'accepted' : 'dismissed' };
      const handling = dispatchPageCommand(handle, 'Page.handleJavaScriptDialog', { accept,
        ...(accept && kind === 'prompt' && response?.promptText !== undefined ? { promptText: response.promptText } : {}),
      }, { ...context, signal: undefined })
        .then(() => dialog, error => {
          failed = true;
          if (!isBrowserSidecarCdpCommandNotDispatched(error)) uncertainHandling = true;
          return null;
        });
      handlings.push(handling);
    });
    try {
      const result = await execute();
      const dialogs: Dialog[] = [];
      // Handling can resume page script which immediately opens another dialog.
      for (let index = 0; index < handlings.length; index += 1) {
        const dialog = await handlings[index];
        if (dialog) dialogs.push(dialog);
      }
      if (failed) {
        const error = browserCdpOperationFailure(context);
        return { ...result, status: context.signal?.aborted ? 'canceled' : error.ok === false && error.errorCode === 'timed_out' ? 'timed_out' : 'failed', errorCode: error.ok === false ? error.errorCode : 'runtime_unavailable',
          interruptionCompletion: uncertainHandling || result.interruptionCompletion === 'uncertain' ? 'uncertain' : 'stopped' };
      }
      if (dialogs.length === 0) return result;
      const handling = dialogs.every(dialog => dialog.handling === dialogs[0].handling) ? dialogs[0].handling : 'mixed';
      return { ...result, resultSummary: { ...result.resultSummary, javascriptDialogs: {
        count: dialogs.length, kinds: [...new Set(dialogs.map(dialog => dialog.kind))], handling, dialogs,
      } } };
    } finally {
      unsubscribe?.();
      for (const handling of handlings) await handling;
    }
  }

  async function inspectSentForm(
    handle: BrowserSidecarCdpPageHandle,
    context: BrowserAutomationAdapterExecutionContext,
    expression: string,
  ): Promise<BrowserAutomationCdpPageQueryResult> {
    const contextId = await reviewedWorld(handle, context);
    if (contextId === null) return { ok: false, errorCode: 'view_closed' };
    return readSentFormResult(evaluateValue(await evaluate(handle, expression, context, contextId)));
  }

  function readSentFormResult(sent: unknown): BrowserAutomationCdpPageQueryResult {
    if (sent === false) return { ok: true, data: {} };
    if (sent === 'selector_not_found' || sent === 'selector_ambiguous') return { ok: false, errorCode: sent };
    const snapshot = record(sent);
    const review = BrowserInteractionResultV1Schema.safeParse({ kind: 'form', form: snapshot?.form, locator: snapshot?.locator });
    const formReviewId = stringField(snapshot, 'formReviewId');
    return review.success && formReviewId
      ? { ok: true, interactionResult: review.data, data: { formReviewId } }
      : { ok: false, errorCode: 'policy_denied' };
  }

  async function dispatchPageQuery(
    query: BrowserAutomationCdpPageQueryInput,
  ): Promise<BrowserAutomationCdpPageQueryResult> {
    if (query.actionKind === 'clipboardRead' || query.actionKind === 'download' || query.actionKind === 'getInteractionState') {
      return contextCapture?.interactions?.execute(query) ?? { ok: false, errorCode: 'runtime_unavailable' };
    }
    if (query.actionKind === 'snapshot') {
      return dispatchRichSnapshot(query);
    }
    if (query.actionKind === 'semanticSnapshot') {
      const richSnapshot = await dispatchRichSnapshot(query, { includeScreenshot: false });
      if (!richSnapshot.ok) return richSnapshot;
      const snapshot = record(richSnapshot.data) ?? {};
      return { ok: true, data: { ...snapshot,
        elements: Array.isArray(snapshot.interactiveElements) ? snapshot.interactiveElements : [],
      } };
    }

    if (!contextCapture) {
      return { ok: false, errorCode: 'runtime_unavailable' };
    }
    const handle = contextCapture.resolvePageHandle({
      browserSessionId: query.browserSessionId,
      viewId: query.viewId,
    });
    if (!handle) {
      return { ok: false, errorCode: 'view_closed' };
    }

    try {
      switch (query.actionKind) {
        case 'getStatus': {
          const history = await dispatchPageCommand(handle, 'Page.getNavigationHistory', undefined, query);
          const entry = readCurrentHistoryEntry(history);
          const url = redactSidecarContextUrl(stringField(entry, 'url'));
          return {
            ok: true,
            data: {
              ...(url ? { url } : {}),
              ...(stringField(entry, 'title') ? { title: stringField(entry, 'title') } : {}),
              navigationGeneration: query.navigationGeneration,
            },
          };
        }
        case 'queryElements': {
          const selector = normalizeBrowserAutomationLocator(query.payload);
          if (query.payload.reviewForm === 'tap' || query.payload.reviewForm === 'press') {
            const mask = cdpModifiers(query.payload.modifiers);
            if (mask === null) return { ok: false, errorCode: 'unsupported_action' };
            if (query.payload.reviewForm === 'press') {
              const text = pressText(query.payload, mask);
              if (text === '\r' || text === ' ') return inspectSentForm(handle, query, readSentFormExpression(text === '\r' ? 'Enter' : 'Space', selector ?? undefined));
            } else if (query.payload.button !== 'right' && query.payload.button !== 'middle') {
              const coordinates = query.payload.x !== undefined || query.payload.y !== undefined;
              const point = coordinates ? readPoint(query.payload) : null;
              if (point) return inspectSentForm(handle, query, readSentFormExpression(point));
              if (!coordinates && selector) return inspectSentForm(handle, query, readSentFormExpression('tap', selector));
            }
            return { ok: true, data: {} };
          }
          if (!selector) {
            return { ok: false, errorCode: 'unsupported_action' };
          }
          if (query.payload.form === true) {
            const contextId = await reviewedWorld(handle, query);
            const form = contextId === null ? null
              : evaluateValue(await evaluate(handle, readReviewedFormExpression(selector), query, contextId));
            const snapshot = record(form);
            const parsed = BrowserReviewedFormV1Schema.safeParse(snapshot?.form);
            const formReviewId = stringField(snapshot, 'formReviewId');
            if (parsed.success && formReviewId) return { ok: true, interactionResult: { kind: 'form', form: parsed.data }, data: { formReviewId } };
            return { ok: false, errorCode: form === 'selector_not_found' || form === 'selector_ambiguous' || form === 'policy_denied' || form === 'unsupported_action'
              ? form : 'runtime_unavailable' };
          }
          const result = evaluateValue(await evaluate(handle, queryLocatorExpression(selector), query));
          const r = record(result);
          if (r?.error === 'invalid_selector') {
            return { ok: false, errorCode: 'selector_not_found' };
          }
          let elements = Array.isArray(r?.elements) ? r.elements : [];
          if (elements.length > 0) {
            const masking = await captureSnapshotMasking((method, params) => dispatchPageCommand(handle, method, params, query));
            const mask = snapshotTextMasker(masking);
            elements = elements.map(element => {
              const entry = record(element);
              return typeof entry?.name === 'string' ? { ...entry, name: mask(entry.name) } : element;
            });
          }
          // Reuse snapshot's isolated-world identity producer for the exact queried input.
          // Discovery proves the node, frame and document; focus is proved at delivery.
          const focusedCredentialTarget = r && Array.isArray(r.elements)
            && r.elements.some(element => ['input', 'textarea'].includes(String(record(element)?.tag)))
            ? await readFocusedCredentialTarget(query, selector) : undefined;
          return {
            ok: true,
            data: {
              count: typeof r?.count === 'number' ? r.count : 0,
              elements,
              ...(focusedCredentialTarget ? { focusedCredentialTarget } : {}),
              truncated: r?.truncated === true || typeof r?.count === 'number' && Array.isArray(r.elements) && r.count > r.elements.length,
            },
          };
        }
        case 'getDiagnosticsSummary': {
          if (!input.summarizeDiagnostics) {
            return { ok: false, errorCode: 'runtime_unavailable' };
          }
          const summary = input.summarizeDiagnostics({
            browserSessionId: query.browserSessionId,
            viewId: query.viewId,
            navigationGeneration: query.navigationGeneration,
          });
          if (!summary) {
            return { ok: false, errorCode: 'runtime_unavailable' };
          }
          return {
            ok: true,
            data: { summary: summary.summary, ...(summary.truncated ? { truncated: true } : {}) },
          };
        }
        case 'check':
        case 'waitFor': {
          // The Action schema validates the expectation before dispatch to either page host.
          const expectation = query.actionKind === 'check' ? query.payload.expect as BrowserCheckExpectationV1 : undefined;
          const selector = normalizeBrowserAutomationLocator(query.payload);
          const isUrl = expectation?.kind === 'url';
          const expression = isUrl ? 'location.href' : selector
            ? expectation ? checkLocatorExpression(selector, expectation) : waitForLocatorExpression(selector, query.payload.condition)
            : null;
          if (!expression) return { ok: false, errorCode: 'unsupported_action' };
          let lastCheck: Extract<BrowserAutomationCdpPageQueryResult, { ok: true }> | null = null;
          while (true) {
            if (lastCheck && query.deadlineMs !== undefined && Date.now() >= query.deadlineMs) {
              return lastCheck;
            }
            let value: unknown;
            try {
              value = evaluateValue(await evaluate(handle, expression, query));
            } catch (error) {
              const failure = browserCdpOperationFailure(query, error);
              return lastCheck && failure.errorCode === 'timed_out' ? lastCheck : failure;
            }
            if (query.signal?.aborted) return browserCdpOperationFailure(query);
            if (expectation) {
              const observation = expectation.kind === 'url' && typeof value === 'string'
                ? readBrowserCheckUrl(expectation, value)
                : record(value);
              const observationData = record(observation);
              if (observationData?.errorCode === 'selector_ambiguous') return { ok: false, errorCode: 'selector_ambiguous' };
              const check = record(observationData?.check);
              if (!check) return { ok: false, errorCode: 'runtime_unavailable' };
              lastCheck = {
                ok: true, data: { check },
                ...(observationData?.protectedOperand === true ? { protectedOperand: true } : {}),
              };
              if (check.met === true || lastCheck.protectedOperand || query.deadlineMs === undefined) return lastCheck;
            } else {
              if (query.deadlineMs !== undefined && Date.now() >= query.deadlineMs) return browserCdpOperationFailure(query);
              const match = value === true ? { present: true } : record(value);
              if (match?.errorCode === 'selector_ambiguous' || match?.errorCode === 'selector_not_found') {
                return { ok: false, errorCode: match.errorCode };
              }
              if (match) return { ok: true, data: match };
            }
            // Direct seam callers have no containing action; they can only request a single probe.
            if (query.deadlineMs === undefined) return { ok: false, errorCode: 'timed_out' };
            await delay(Math.min(100, Math.max(0, query.deadlineMs - Date.now())), undefined, { signal: query.signal });
          }
        }
        default:
          return { ok: false, errorCode: 'unsupported_action' };
      }
    } catch (error) {
      return browserCdpOperationFailure(query, error);
    }
  }

  async function dispatchInputCommand(
    command: BrowserAutomationCdpInputInput,
  ): Promise<BrowserAutomationCdpInputResult> {
    if (command.actionKind === 'clipboardWrite' || command.actionKind === 'clipboardCut' || command.actionKind === 'answerDialog') {
      return contextCapture?.interactions?.execute(command) ?? { ok: false, errorCode: 'runtime_unavailable' };
    }
    if (!contextCapture) {
      return { ok: false, errorCode: 'runtime_unavailable' };
    }
    const handle = contextCapture.resolvePageHandle({
      browserSessionId: command.browserSessionId,
      viewId: command.viewId,
    });
    if (!handle) {
      return { ok: false, errorCode: 'view_closed' };
    }
    const selector = normalizeBrowserAutomationLocator(command.payload) ?? '';
    if (!selector && ['type', 'press', 'scroll'].includes(command.actionKind) && namesBrowserAutomationTarget(command.payload)) {
      return { ok: false, errorCode: 'selector_not_found' };
    }
    const pointerKey = browserViewKey(command);
    const pointerPhase = command.actionKind === 'drag' && typeof command.payload.phase === 'string' ? command.payload.phase : null;
    const initialNavigation = contextCapture.getNavigationState?.(command);
    if (initialNavigation && initialNavigation.navigationGeneration !== command.navigationGeneration) {
      return { ok: false, errorCode: 'stale_navigation' };
    }
    const initialLoaderId = contextCapture.getDocumentLoaderId?.(command);
    // An input that looks for its element straight after Open waits for that page, as a read does.
    if (selector || (command.actionKind === 'drag' && !pointerPhase)) {
      const document = await contextCapture.awaitInitialDocument?.(command);
      if (document && document !== 'committed') return { ok: false, errorCode: document };
    }
    // A just-opened view may acquire its first loader during the initial wait. The extension's
    // navigation generation already tracks document commits only.
    const document = initialLoaderId ?? (contextCapture.getNavigationState?.(command)?.navigationGeneration === command.navigationGeneration
      ? contextCapture.getDocumentLoaderId?.(command) ?? command.navigationGeneration : command.navigationGeneration);
    const currentDocument = () => {
      if (!contextCapture.getNavigationState) return true;
      const current = contextCapture.getDocumentLoaderId?.(command)
        ?? contextCapture.getNavigationState(command)?.navigationGeneration;
      return current === document;
    };
    if (command.actionKind === 'upload' && (typeof command.payload.chooserId === 'string' || 'x' in command.payload)) {
      return contextCapture.interactions?.execute({ ...command, isCurrentDocument: currentDocument })
        ?? { ok: false, errorCode: 'runtime_unavailable' };
    }
    const staleDocument = Symbol();
    const requireCurrentDocument = () => {
      if (!currentDocument()) throw staleDocument;
    };
    const priorPointer = pointerPhase ? viewerPointers.get(pointerKey) : undefined;
    // Await dispatched input across abort, retaining custody for all resulting commands.
    const { requester, sessionBrowserAccess, sessionBrowserPolicy, deadlineMs } = command;
    const custody = { requester, sessionBrowserAccess, sessionBrowserPolicy };
    const effectScope = { ...custody, deadlineMs };
    const heldInput: { mouse: Record<string, unknown> | null; key: Record<string, unknown> | null } = { mouse: priorPointer?.mouse ?? null, key: null };
    let uncertainEffect = false;
    let effectAcknowledged = false;
    let cleanupFailed = false;
    const inputFailure = (error: unknown): Extract<BrowserAutomationCdpInputResult, { ok: false }> => {
      if (error !== staleDocument) return browserCdpOperationFailure(command, error);
      return effectAcknowledged
        ? { ok: false, errorCode: 'stale_navigation', interruptionCompletion: 'uncertain', data: { completion: 'uncertain' } }
        : { ok: false, errorCode: 'stale_navigation' };
    };
    const send = async (method: string, params?: Record<string, unknown>, agentPointer?: BrowserCdpInputPoint) => {
      command.signal?.throwIfAborted();
      // Object-bound follow-ups already address the original document's object, even across a commit.
      if (method !== 'Runtime.callFunctionOn') requireCurrentDocument();
      const sendsInput = method.startsWith('Input.') || method === 'DOM.setFileInputFiles';
      const previousMouse = heldInput.mouse;
      const previousKey = heldInput.key;
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mousePressed') heldInput.mouse = { ...params };
      if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseMoved' && heldInput.mouse) heldInput.mouse = { ...heldInput.mouse, x: params.x, y: params.y };
      if (method === 'Input.dispatchKeyEvent' && params?.type === 'keyDown' && typeof params.key === 'string') {
        heldInput.key = { ...params };
      }
      try {
        // Once sent, an abort cannot retract CDP input. Await its acknowledgement, then stop at
        // the next checkpoint. Dropping this promise on abort would free admission too early.
        const result = await dispatchPageCommand(handle, method, params, effectScope, { agentPointer });
        const preparesClick = method === 'Input.dispatchMouseEvent' && params?.type === 'mouseMoved'
          && (command.actionKind === 'click' || command.actionKind === 'tap');
        if (sendsInput && !preparesClick) effectAcknowledged = true;
        if (method === 'Input.dispatchMouseEvent' && params?.type === 'mouseReleased') heldInput.mouse = null;
        if (method === 'Input.dispatchKeyEvent' && params?.type === 'keyUp') heldInput.key = null;
        return result;
      } catch (error) {
        if (isBrowserSidecarCdpCommandNotDispatched(error)) {
          heldInput.mouse = previousMouse;
          heldInput.key = previousKey;
        } else if (sendsInput) {
          uncertainEffect = true;
        }
        throw error;
      }
    };
    const read = async (expression: string, affectsPage = false, contextId?: number, awaitPromise = false) => {
      command.signal?.throwIfAborted();
      requireCurrentDocument();
      try {
        return await evaluate(handle, expression, effectScope, contextId, awaitPromise);
      } catch (error) {
        if (affectsPage && !isBrowserSidecarCdpCommandNotDispatched(error)) {
          uncertainEffect = true;
        }
        throw error;
      }
    };

    const readAndCheck = async (expression: string, affectsPage = false, contextId?: number, awaitPromise = false) => {
      const result = await read(expression, affectsPage, contextId, awaitPromise);
      command.signal?.throwIfAborted();
      return result;
    };

    /** An element can still be on its way while the page loads, so a missing one is looked for until loading ends. */
    const lookWhileLoading = async (look: () => Promise<unknown>, missing: (value: unknown) => boolean) => {
      for (let loaded = false; ; ) {
        const value = await look();
        if (!missing(value) || loaded || (command.deadlineMs === undefined && !command.signal)
          || (command.deadlineMs !== undefined && Date.now() >= command.deadlineMs)) return value;
        const readiness = evaluateValue(await readAndCheck('document.readyState'));
        loaded = readiness !== 'loading' && readiness !== 'interactive';
        if (!loaded) await delay(100, undefined, { signal: command.signal });
        // The lookup itself checks the pinned document again before crossing into Chromium.
      }
    };

    const publishActiveTarget = (value: unknown) => {
      const target = BrowserActiveTargetV1Schema.safeParse(record(value)?.activeTarget);
      if (target.success) command.onActiveTarget?.(target.data);
    };

    const resolveTargetPoint = async (
      locator: string | ParsedLocator,
      focus: 'none' | 'attempt' | 'require',
      { observeOperand = false, clickLookup, review = false, activatesLabel = false }: Readonly<{
        observeOperand?: boolean; clickLookup?: ClickLookup; review?: boolean | 'Enter' | 'Space'; activatesLabel?: boolean;
      }> = {},
    ) => {
      const parsed = parseLocator(locator);
      const target = synthesizeLocatorTargetExpression(parsed, 'rendered');
      const typing = command.actionKind === 'type';
      const forPress = command.actionKind === 'press';
      const center = elementCenterReader(parsed, focus, observeOperand, typing, clickLookup, activatesLabel, forPress,
        typeof review === 'string' ? review : undefined);
      const position = focus === 'none' ? `${center}(${target})`
        : `(() => { const locate = () => ${target}; return ${center}(locate()); })()`;
      const expression = review === true ? `(() => {
        const position = ${position};
        return position?.x === undefined ? position : { ...position, sentForm: ${readSentFormExpression('resolvedPoint')} };
      })()` : position;
      const contextId = review ? await reviewedWorld(handle, effectScope) : undefined;
      if (contextId === null) return { ok: false, errorCode: 'view_closed' } as const;
      const look = async () => evaluateValue(await readAndCheck(expression, typeof clickLookup !== 'object', contextId, forPress));
      const value = clickLookup && clickLookup !== 'beforeMove' ? await look() : await lookWhileLoading(
        look,
        found => {
          const result = record(found);
          return result?.afterFocus !== true && !readPoint(found)
            && (result?.errorCode === undefined || result.errorCode === 'selector_not_found');
        });
      const point = readPoint(value);
      const errorCode = record(value)?.errorCode;
      if (!point) return { ok: false, errorCode: errorCode === 'selector_ambiguous' || errorCode === 'field_value_rejected'
        ? errorCode : 'selector_not_found' } as const;
      if (!clickLookup || clickLookup === 'afterMove') publishActiveTarget(value);
      return { ok: true, point, protectedOperand: record(value)?.protectedOperand === true,
        protectedFieldLocator: record(value)?.protectedFieldLocator, sentForm: record(value)?.sentForm } as const;
    };
    const observeOperand = async (target: Readonly<{ protectedOperand: boolean; protectedFieldLocator: unknown }> | null, typing = false) => {
      const operand = target ?? record(evaluateValue(await readAndCheck(focusedOperandExpression(typing))));
      return {
        rejected: operand && 'rejected' in operand && operand.rejected === true,
        protection: protectedOperandEvidence(operand),
      };
    };
    /** Holds the control which `resolveField` names as `field`, if it has the focus, for one text or key. */
    const guardDelivery = async (kind: 'beforeinput' | 'keydown', resolveField: string) => {
      const reply = await send('Runtime.evaluate', { returnByValue: false, expression: `(() => {
        ${resolveField}
        if (!field || field !== (${readBrowserFocusedElement.toString()})(document)) return 'selector_not_found';
        return (${guardInputDelivery})(field, '${kind}');
      })()` });
      const objectId = stringField(record(record(reply)?.result), 'objectId');
      if (objectId) return { ok: true, objectId } as const;
      const reason = evaluateValue(reply);
      return { ok: false, errorCode: reason === 'selector_ambiguous' || reason === 'selector_not_found' ? reason : 'runtime_unavailable' } as const;
    };
    const reviewsForms = command.payload.reviewForm === true;
    const asStop = (review: BrowserAutomationCdpPageQueryResult): BrowserAutomationCdpInputResult | null =>
      !review.ok ? review : review.interactionResult ? { ...review, ok: false, errorCode: 'policy_denied' } : null;

    /**
     * With `payload.reviewForm`, a tap or key that would send a form is not delivered: its form comes back for the
     * person's review, and `reviewedClick` sends it. Null when the step sends none. A form that only turns out to be
     * sent during the press is held in the page and comes back the same way.
     */
    const stopBeforeSending = async (step: Readonly<{ x: number; y: number }> | 'Enter' | 'Space'): Promise<BrowserAutomationCdpInputResult | null> => {
      if (!reviewsForms) return null;
      requireCurrentDocument();
      const result = await inspectSentForm(handle, { ...effectScope, signal: command.signal }, readSentFormExpression(step));
      requireCurrentDocument();
      return asStop(result);
    };
    /** Ends the hold in every case, also after an abort. `undefined` when the page couldn't be asked. */
    const releaseHeldForm = async (): Promise<BrowserAutomationCdpInputResult | null | undefined> => {
      const release = async () => {
        const review = asStop(await inspectSentForm(handle, custody, releaseHeldFormExpression()));
        return review && !review.ok && review.errorCode === 'view_closed' ? null : review;
      };
      try {
        // The step may open another document between the two halves of the first look. The hold is gone with the old one.
        return await release().catch(release);
      } catch {
        return contextCapture.resolvePageHandle(command) ? undefined : null;
      }
    };

    // Arrow const (not a hoisted `function` declaration) so the narrowed non-null `handle` const is
    // preserved inside the closure; a hoisted declaration is lifted above the `if (!handle)` guard
    // and loses the narrowing.
    const clickAtSelector = async (): Promise<BrowserAutomationCdpInputResult> => {
      const hasCoordinates = command.payload.x !== undefined || command.payload.y !== undefined;
      if (!selector && !hasCoordinates) return { ok: false, errorCode: 'unsupported_action' };
      const target = hasCoordinates ? null : await resolveTargetPoint(selector, 'attempt', { clickLookup: 'beforeMove' });
      if (target && !target.ok) return target;
      let point = target?.point ?? readPoint(command.payload);
      if (!point) return { ok: false, errorCode: 'selector_not_found' };
      const mask = cdpModifiers(command.payload.modifiers);
      if (mask === null) return { ok: false, errorCode: 'unsupported_action' };
      const modifiers = Array.isArray(command.payload.modifiers) ? { modifiers: mask } : {};
      const button = command.payload.button === 'right' || command.payload.button === 'middle' ? command.payload.button : 'left';
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
      for (let clickCount = 1; clickCount <= (command.payload.clickCount === 2 ? 2 : 1); clickCount += 1) {
        if (hasCoordinates) {
          const stopped = button === 'left' ? await stopBeforeSending(point) : null;
          if (stopped) return stopped;
        } else {
          // Resolve after hover and check the form in the same document turn. A double click keeps its first point.
          const review = button === 'left' && reviewsForms;
          const fresh = await resolveTargetPoint(selector, 'none', {
            clickLookup: clickCount === 1 ? 'afterMove' : point, review, activatesLabel: button === 'left',
          });
          if (!fresh.ok) return clickCount === 1 ? fresh : { ...fresh, data: { matched: true } };
          const stopped = review ? asStop(readSentFormResult(fresh.sentForm)) : null;
          if (stopped) return clickCount === 1 ? stopped : { ...stopped, data: { ...stopped.data, matched: true } };
          point = fresh.point;
        }
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button, clickCount, ...modifiers });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button, clickCount, ...modifiers });
      }
      return { ok: true };
    };

    const clickReviewedSubmit = async (): Promise<BrowserAutomationCdpInputResult> => {
      const click = record(command.payload.reviewedClick);
      const field = record(click?.field);
      const form = click?.form === undefined ? null : BrowserReviewedFormV1Schema.safeParse(click.form);
      const formReviewId = stringField(click, 'formReviewId');
      const filled = typeof field?.locator === 'string' && field.locator.trim() && typeof field.value === 'string'
        ? { field: { locator: field.locator, value: field.value } } : null;
      const reviewed = form ? form.success ? { form: form.data, formReviewId } : null : filled;
      if (Object.keys(command.payload).length !== 1 || typeof click?.locator !== 'string' || !click.locator.trim() || !reviewed) {
        return { ok: false, errorCode: 'policy_denied' };
      }
      const contextId = await reviewedWorld(handle, effectScope);
      if (!contextCapture.getNavigationState) return { ok: false, errorCode: 'stale_navigation' };
      requireCurrentDocument();
      if (contextId === null) return { ok: false, errorCode: 'view_closed' };
      // Check and activate in the same document turn. A later navigation invalidates the CDP world.
      const result = evaluateValue(await read(reviewedClickExpression(click.locator, reviewed), true, contextId));
      if (result === 'activated') {
        return 'form' in reviewed ? observeReviewedOutcome(handle, click.locator, reviewed.form, { ...effectScope, signal: command.signal }) : { ok: true };
      }
      if (result === 'selector_not_found' || result === 'selector_ambiguous' || result === 'policy_denied' || result === 'reviewed_form_changed') {
        return { ok: false, errorCode: result };
      }
      return { ok: false, errorCode: 'runtime_unavailable', interruptionCompletion: 'uncertain' };
    };

    const executeInput = async (): Promise<BrowserAutomationCdpInputResult> => { try {
      if (reviewsForms) {
        const contextId = await reviewedWorld(handle, { ...effectScope, signal: command.signal });
        if (contextId === null) return { ok: false, errorCode: 'view_closed' };
        if (evaluateValue(await read(holdSentFormsExpression(), false, contextId)) !== true) return { ok: false, errorCode: 'runtime_unavailable' };
      }
      switch (command.actionKind) {
        case 'click':
          return await ('reviewedClick' in command.payload ? clickReviewedSubmit() : clickAtSelector());
        case 'tap':
          return await clickAtSelector();
        case 'hover': {
          const hasCoordinates = command.payload.x !== undefined || command.payload.y !== undefined;
          if (!selector && !hasCoordinates) return { ok: false, errorCode: 'unsupported_action' };
          const target = hasCoordinates ? null : await resolveTargetPoint(selector, 'none');
          if (target && !target.ok) return target;
          const point = target?.point ?? readPoint(command.payload);
          if (!point) return { ok: false, errorCode: 'selector_not_found' };
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
          return { ok: true };
        }
        case 'focus': {
          if (!selector) return { ok: false, errorCode: 'unsupported_action' };
          const target = await resolveTargetPoint(selector, 'require');
          return target.ok ? { ok: true } : target;
        }
        case 'type': {
          const text = readBrowserAutomationFieldValue(command.payload, 'type');
          if (text === null) return { ok: false, errorCode: 'unsupported_action' };
          // Optionally focus a target selector first, then insert text at the focused element.
          const target = selector ? await resolveTargetPoint(selector, 'require', { observeOperand: true }) : null;
          if (target && !target.ok) return target;
          const { rejected, protection } = await observeOperand(target, true);
          if (rejected) return { ok: false, errorCode: 'field_value_rejected', ...protection };
          const resolveField = (mode: 'rendered' | 'allowHidden') => `
            const target = ${synthesizeLocatorTargetExpression(parseLocator(selector), mode)};
            if ('errorCode' in target) return target.errorCode;
            const field = (${resolveBrowserTextEntryTarget.toString()})(target.element, ${isBrowserElementDisabled.toString()}, 'type');
          `;
          let objectId: string | undefined;
          try {
            if (target) {
              const guarded = await guardDelivery('beforeinput', resolveField('rendered'));
              if (!guarded.ok) return { ...guarded, ...protection };
              objectId = guarded.objectId;
            }
            await send('Input.insertText', { text }, target?.point);
            if (objectId) {
              // Input listeners may move focus too. Compare the locator against the control that received the text.
              const current = evaluateValue(await send('Runtime.callFunctionOn', {
                objectId, returnByValue: true, functionDeclaration: `function () {
                  if (!this.end()) return 'not_delivered';
                  const control = this.control;
                  if (!control.isConnected) return true;
                  ${resolveField('allowHidden')}
                  if (target.element !== control && field !== control) return 'selector_not_found';
                  const text = ${JSON.stringify(text)};
                  // A page can take the text back at once or write it its own way. An editor writes it itself, maybe a moment later.
                  return !('value' in control) || control.value.includes(text) || control.value !== this.before && text.length <= this.room
                    ? true : 'field_value_rejected';
                }`,
              }));
              if (current === 'not_delivered') return { ok: false, errorCode: 'selector_not_found', ...protection };
              if (current !== true) return { ok: false, errorCode: current === 'selector_not_found' || current === 'selector_ambiguous'
                || current === 'field_value_rejected' ? current : 'runtime_unavailable', data: { matched: true }, ...protection };
            }
            return { ok: true, ...protection };
          } catch (error) {
            const failure = inputFailure(error);
            // Acknowledged input can trigger navigation before the post-input check.
            if (effectAcknowledged && error instanceof BrowserSidecarCdpContextGoneError && failure.errorCode === 'runtime_unavailable') {
              return { ok: true, ...protection };
            }
            return { ...failure, ...protection, ...(effectAcknowledged ? { data: { ...failure.data, matched: true } } : {}) };
          } finally {
            // The object belongs to this document. It may already be gone after navigation.
            if (objectId) await dispatchPageCommand(handle, 'Runtime.releaseObject', { objectId }, custody).catch(() => undefined);
          }
        }
        case 'setValue':
        case 'select': {
          if (!selector) return { ok: false, errorCode: 'unsupported_action' };
          const { actionKind } = command;
          const value = readBrowserAutomationFieldValue(command.payload, actionKind);
          if (value === null) return { ok: false, errorCode: 'unsupported_action' };
          const lookup = await lookWhileLoading(
            async () => evaluateValue(await read(fieldEditExpression(selector, value, actionKind), true)),
            edited => record(edited)?.result === 'selector_not_found' && record(edited)?.matched !== true);
          const outcome = record(lookup);
          publishActiveTarget(outcome);
          const result = outcome?.result;
          if (outcome?.matched === true) effectAcknowledged = true;
          const protection = protectedOperandEvidence(outcome);
          if (result === true) return { ok: true, ...protection };
          if (result === 'selector_ambiguous' || result === 'selector_not_found' || result === 'field_value_rejected') {
            return { ok: false, errorCode: result, ...protection, ...(outcome?.matched === true ? { data: { matched: true } } : {}) };
          }
          return { ok: false, errorCode: 'runtime_unavailable' };
        }
        case 'upload': {
          if (!selector || !Array.isArray(command.payload.files)) return { ok: false, errorCode: 'unsupported_action' };
          if (!contextCapture.interactions) return { ok: false, errorCode: 'runtime_unavailable' };
          const locator = parseLocator(selector);
          const expression = `(target => 'errorCode' in target ? target.errorCode : target.element)(
            ${synthesizeLocatorTargetExpression(locator, 'fileInput')})`;
          const lookup = await lookWhileLoading(
            () => send('Runtime.evaluate', { expression, returnByValue: false, awaitPromise: false }),
            remote => evaluateValue(remote) === 'selector_not_found',
          );
          const objectId = stringField(record(lookup)?.result, 'objectId');
          if (!objectId) return { ok: false, errorCode: evaluateValue(lookup) === 'selector_ambiguous'
            ? 'selector_ambiguous' : 'selector_not_found' };
          try {
            if (command.onActiveTarget) {
              publishActiveTarget(evaluateValue(await send('Runtime.callFunctionOn', {
                objectId, returnByValue: true,
                functionDeclaration: `function () {
                  const el = this;
                  const r = el.getBoundingClientRect();
                  ${activeTargetExpression(locator)}
                  return { activeTarget };
                }`,
              })));
            }
            const files = command.payload.files.map(record);
            if (files.some(file => {
              if (!file || typeof file.name !== 'string' || typeof file.text !== 'string') return true;
              const name = basename(file.name.replaceAll('\\', '/'));
              return !name || name === '.' || name === '..' || name !== file.name;
            })) return { ok: false, errorCode: 'unsupported_action' };
            const paths = await contextCapture.interactions.stageUpload(command, files.map(file => ({
              name: String(file?.name), bytes: Buffer.from(String(file?.text), file?.base64 === true ? 'base64' : 'utf8'),
            })));
            await send('DOM.setFileInputFiles', { objectId, files: paths });
            return { ok: true, data: { fileCount: paths.length } };
          } finally {
            // Chrome reads native File paths later when a form submits. The live interaction
            // owner retains their bytes until this view closes; only the remote object is done.
            await dispatchPageCommand(handle, 'Runtime.releaseObject', { objectId }, custody).catch(() => undefined);
          }
        }
        case 'drag': {
          if (pointerPhase) {
            const point = readPoint(command.payload);
            if (!point || !['down', 'move', 'up', 'cancel'].includes(pointerPhase)) return { ok: false, errorCode: 'unsupported_action' };
            if (pointerPhase === 'down') {
              if (priorPointer) await releaseInput(command);
              await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', buttons: 1, clickCount: 1 });
            } else if (pointerPhase === 'move') {
              if (!priorPointer) return { ok: false, errorCode: 'unsupported_action' };
              await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point, button: 'left', buttons: 1 });
            } else {
              if (priorPointer) await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', buttons: 0, clickCount: 1 });
              viewerPointers.delete(pointerKey);
            }
            if (heldInput.mouse && !command.signal?.aborted) {
              viewerPointers.set(pointerKey, { handle, mouse: heldInput.mouse });
              heldInput.mouse = null;
            }
            return { ok: true };
          }
          const source = normalizeBrowserAutomationLocator({ locator: command.payload.from ?? command.payload.source ?? command.payload.locator });
          const target = normalizeBrowserAutomationLocator({ locator: command.payload.to ?? command.payload.target ?? command.payload.destination });
          const fromCoordinates = readPoint(command.payload.from);
          const toCoordinates = readPoint(command.payload.to);
          if ((!fromCoordinates && !source) || (!toCoordinates && !target)) return { ok: false, errorCode: 'unsupported_action' };
          let from = fromCoordinates;
          let to = toCoordinates;
          if (!from || !to) {
            const expression = dragPointsExpression(from ? null : source, to ? null : target);
            const missing = (found: unknown) => {
              const value = record(found);
              return value?.errorCode !== 'selector_ambiguous'
                && ((!fromCoordinates && !readPoint(value?.from)) || (!toCoordinates && !readPoint(value?.to)));
            };
            const lookup = await lookWhileLoading(
              async () => evaluateValue(await readAndCheck(expression, true)), missing);
            const points = record(lookup);
            if (points?.errorCode === 'selector_ambiguous') return { ok: false, errorCode: 'selector_ambiguous' };
            from ??= readPoint(points?.from);
            to ??= readPoint(points?.to);
            if (!from || !to) return { ok: false, errorCode: 'selector_not_found' };
            publishActiveTarget(points?.from);
            publishActiveTarget(points?.to);
          }
          await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button: 'left', buttons: 1, clickCount: 1 });
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...to, button: 'left', buttons: 1 });
          // The first move can start a native drag. A second move lets Chromium deliver dragover.
          await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...to, button: 'left', buttons: 1 });
          await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', buttons: 0, clickCount: 1 });
          return { ok: true };
        }
        case 'press': {
          const printable = readBrowserPrintablePressKey(command.payload);
          const key = typeof command.payload.key === 'string' ? command.payload.key : '';
          if (!key) return { ok: false, errorCode: 'unsupported_action' };
          const mask = cdpModifiers(command.payload.modifiers);
          if (mask === null) return { ok: false, errorCode: 'unsupported_action' };
          const modifiers = Array.isArray(command.payload.modifiers) ? { modifiers: mask } : {};
          // Chromium's editor/accelerator path uses the virtual code, not only DOM `key`.
          const virtualCode = /^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0)
            : readBrowserNamedKeyCode(key);
          const keyParams = { key, ...modifiers, ...(virtualCode === undefined ? {} : { windowsVirtualKeyCode: virtualCode }) };
          // CDP needs the character on keyDown to run the keypress/default-action
          // path (Enter activation/submission and Space activation/editing).
          const text = pressText(command.payload, mask);
          const reviewKey = reviewsForms ? text === '\r' ? 'Enter' : text === ' ' ? 'Space' : false : false;
          const target = selector ? await resolveTargetPoint(selector, 'require', {
            observeOperand: printable !== undefined, review: reviewKey,
          }) : null;
          if (target && !target.ok) return target;
          const stopped = !reviewKey ? null : target
            ? asStop(readSentFormResult(target.sentForm)) : await stopBeforeSending(reviewKey);
          if (stopped) return stopped;
          const protection = printable === undefined ? {} : target
            ? protectedOperandEvidence(target) : (await observeOperand(null)).protection;
          const guarded = target ? await guardDelivery('keydown', `
            const target = ${synthesizeLocatorTargetExpression(parseLocator(selector!), 'rendered')};
            if ('errorCode' in target) return target.errorCode;
            const field = target.element;
          `) : null;
          if (guarded && !guarded.ok) return { ...guarded, ...protection };
          try {
            await send('Input.dispatchKeyEvent', { type: 'keyDown', ...keyParams, ...(text ? { text } : {}) });
            const delivered = !guarded || evaluateValue(await send('Runtime.callFunctionOn', {
              objectId: guarded.objectId, returnByValue: true, functionDeclaration: 'function () { return this.end(); }',
            }).catch(error => {
              // The key itself can open another page.
              if (error instanceof BrowserSidecarCdpContextGoneError) return { result: { value: true } };
              throw error;
            })) === true;
            await send('Input.dispatchKeyEvent', { type: 'keyUp', ...keyParams });
            return delivered ? { ok: true, ...protection } : { ok: false, errorCode: 'selector_not_found', ...protection };
          } finally {
            if (guarded) await dispatchPageCommand(handle, 'Runtime.releaseObject', { objectId: guarded.objectId }, custody).catch(() => undefined);
          }
        }
        case 'scroll': {
          const deltaX = typeof command.payload.deltaX === 'number' ? command.payload.deltaX : 0;
          const deltaY = typeof command.payload.deltaY === 'number' ? command.payload.deltaY : 0;
          const coordinates = readPoint(command.payload);
          let x = coordinates?.x ?? 0;
          let y = coordinates?.y ?? 0;
          if (selector) {
            const target = await resolveTargetPoint(selector, 'none');
            if (!target.ok) return target;
            x = target.point.x;
            y = target.point.y;
          }
          await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY });
          return { ok: true };
        }
        default:
          return { ok: false, errorCode: 'unsupported_action' };
      }
    } catch (error) {
      return inputFailure(error);
    } };
    let result: BrowserAutomationCdpInputResult;
    try {
      result = await executeInput();
    } finally {
      // Cleanup is not another action phase: it must release held input even after the containing
      // action's abort/deadline. A failed acknowledgement is reported as uncertain, never stopped.
      if (heldInput.mouse) {
        try {
          await dispatchPageCommand(handle, 'Input.dispatchMouseEvent', { ...heldInput.mouse, type: 'mouseReleased', buttons: 0 }, custody);
          if (pointerPhase) viewerPointers.delete(pointerKey);
        } catch {
          cleanupFailed = true;
          if (pointerPhase) viewerPointers.set(pointerKey, { handle, mouse: heldInput.mouse });
        }
      }
      if (heldInput.key) {
        try { await dispatchPageCommand(handle, 'Input.dispatchKeyEvent', { ...heldInput.key, type: 'keyUp' }, custody); }
        catch { cleanupFailed = true; }
      }
    }
    if (reviewsForms && currentDocument()) {
      // After the held input is let go: that release can still send a form.
      const held = await releaseHeldForm();
      if (held === undefined) cleanupFailed = true;
      // A filled field keeps its value although its form waits for the review.
      else if (held) result = !held.ok && effectAcknowledged && !['tap', 'click', 'press'].includes(command.actionKind)
        ? { ...held, data: { ...held.data, matched: true } } : held;
    }
    const protection = result.protectedOperand ? { protectedOperand: true as const } : {};
    // Every input was acknowledged before the interruption could stop one: that action is done, not stopped.
    if (command.signal?.aborted && !result.ok && result.interactionResult?.kind !== 'submission') {
      return { ok: false, errorCode: 'user_canceled',
        interruptionCompletion: uncertainEffect || cleanupFailed || result.interruptionCompletion === 'uncertain' ? 'uncertain' : 'stopped', ...protection };
    }
    if (uncertainEffect) return { ok: false, errorCode: 'runtime_unavailable', interruptionCompletion: 'uncertain', ...protection };
    if (!cleanupFailed || (!result.ok && result.errorCode === 'stale_navigation' && result.interruptionCompletion === 'uncertain')) return result;
    if (!effectAcknowledged && !result.ok && result.interruptionCompletion !== 'uncertain') {
      return { ...result, interruptionCompletion: 'uncertain' };
    }
    return { ok: false, errorCode: 'runtime_unavailable', interruptionCompletion: 'uncertain', ...protection };
  }

  return {
    ownsView: (view) => input.adapter.ownsView(view),
    releaseInput,
    getNavigationGeneration: (view) => contextCapture?.getNavigationState?.(view)?.navigationGeneration ?? null,
    readReviewPageUrl: (view, generation) => {
      const observed = contextCapture?.getNavigationState?.(view);
      if (observed?.navigationGeneration !== generation) return undefined;
      return BrowserHttpUrlV1Schema.safeParse(redactSidecarContextUrl(observed.currentUrl)).data;
    },
    dispatchControlCommand: async (command, context) => await input.adapter.dispatchCommand(command, context),
    dispatchPageQuery,
    prepareConfidentialFill,
    readFocusedCredentialTarget,
    ...(contextCapture ? {
      dispatchInputCommand,
      executePageOperation: (context: BrowserAutomationViewRef & BrowserAutomationAdapterExecutionContext & Pick<BrowserAutomationActionRequestV1, 'dialogResponse' | 'requestedBy'>,
        execute: () => Promise<BrowserAutomationAdapterExecuteResult>) => {
        const handle = contextCapture.resolvePageHandle(context);
        if (context.dialogResponse && !contextCapture.subscribeCdpEvents) {
          return Promise.resolve({ status: 'unsupported', fidelity: 'cdp', trustedInput: false, errorCode: 'unsupported_action' });
        }
        // Human input leaves the page's dialog pending for the streamed answer UI. Agent Actions
        // retain bounded automatic handling, including an explicitly approved response.
        return handle && (context.requestedBy !== 'user' || context.dialogResponse)
          ? withHandledDialogs(handle, context, execute, context.dialogResponse) : execute();
      },
    } : {}),
  };
}
