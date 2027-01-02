import { randomUUID } from 'node:crypto';
import type { BrowserContextItemV1, BrowserContextMessagePayloadV1 } from '@happier-dev/protocol/browser/context/v1';
import { MAX_COMPOSER_ATTACHMENT_VALUE_JSON_BYTES_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';

import { createBrowserContextAttachService } from '../context/attach';
import { createBrowserContextItemStore } from '../context/store';
import type { CreateExtensionBridgeActionHandlerInput } from './extensionBridgeActionHandler';
import { ExtensionBridgeTransportError } from './extensionCdpControlTransport';

type Capture = Parameters<NonNullable<CreateExtensionBridgeActionHandlerInput['onCaptureAccepted']>>[0];
type CaptureFacts = Record<string, unknown>;

function factsOf(value: unknown): CaptureFacts {
  if (typeof value === 'string') return { text: value };
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as CaptureFacts : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

/** Project the native bridge's redacted, user-selected capture as composer context. */
export function captureBrowserContext(
  capture: Capture,
  options?: Readonly<{ includeTabHandoffReference: true }>,
): BrowserContextMessagePayloadV1 {
  const facts = factsOf(capture.payload);
  const sourceViewId = randomUUID();
  const fields: Array<{
    value: string;
    onOverflow?: () => string;
    set: (value: string, truncated: boolean) => void;
  }> = [];
  const capturedAtMs = typeof facts.capturedAt === 'number' && Number.isSafeInteger(facts.capturedAt) && facts.capturedAt >= 0
    ? facts.capturedAt : Date.now();
  const base = {
    v: 1, sourceViewId, sourceAdapterKind: 'userBrowserExtension', fidelity: 'injectedPage',
    capturedAtMs, navigationGeneration: 0, lifecycleState: 'available', redactionLevel: 'summaryOnly',
  } as const;
  const itemBase = () => ({ ...base, contextId: randomUUID() });
  const page: Extract<BrowserContextItemV1, { kind: 'browserPageReference' }> = {
    ...itemBase(), kind: 'browserPageReference', redactionLevel: 'metadataOnly',
  };
  const contexts: BrowserContextItemV1[] = [page];
  let addSelectorId: ((fits: () => boolean) => void) | undefined;
  // Keep the full label and exact URL when they fit. An incomplete URL would point somewhere else.
  const title = text(capture.title);
  const url = text(capture.url);
  if (url) page.url = url;

  function summary(
    kind: 'browserPageTextSummary' | 'browserDomSnapshotSummary' | 'browserConsoleSummary',
    value: string,
    alreadyTruncated = false,
    onOverflow?: () => string,
  ) {
    if (!value) return;
    const item = { ...itemBase(), kind, summary: '', truncated: true };
    contexts.push(item);
    fields.push({ value, onOverflow, set: (content, truncated) => {
      item.summary = content;
      item.truncated = alreadyTruncated || truncated;
    } });
  }

  switch (capture.mode) {
    case 'tab': {
      const selection = text(facts.selection);
      if (selection) {
        const item = { ...itemBase(), kind: 'browserTextSelection' as const, text: '', truncated: true };
        contexts.push(item);
        fields.push({ value: selection, set: (content, truncated) => { item.text = content; item.truncated = truncated; } });
      }
      summary('browserPageTextSummary', text(facts.textExcerpt) || text(facts.text));
      break;
    }
    case 'element': {
      const tagName = text(facts.tagName);
      const id = text(facts.id);
      const name = text(facts.text);
      if (/^[a-z][a-z0-9-]*$/iu.test(tagName)) {
        // Extension captures do not establish that the selector has a unique page match.
        const selectorPath = 'read-only=' + tagName;
        const item = { ...itemBase(), kind: 'browserSelectedElement' as const, selectorPath, accessibleName: '' };
        if (/^[a-z_][a-z0-9_-]*$/iu.test(id)) {
          addSelectorId = fits => {
            item.selectorPath = `${selectorPath}#${id}`;
            if (!fits()) item.selectorPath = selectorPath;
          };
        }
        contexts.push(item);
        if (name) fields.push({ value: name, set: (value) => { item.accessibleName = value; } });
      }
      summary('browserDomSnapshotSummary', text(facts.outerHTML) || name, facts.outerHtmlTruncated === true);
      break;
    }
    case 'console': {
      const lines = Array.isArray(facts.errors)
        ? facts.errors.map((entry) => {
          const error = factsOf(entry);
          return { text: text(error.text) || text(error.message), resource: error.source === 'resource' };
        }).filter(line => line.text)
        : [];
      const consoleText = lines.map(line => line.text).join('\n') || text(facts.text);
      if (!consoleText) {
        throw new ExtensionBridgeTransportError('capture_console_empty', 'Happier saw no console errors on this page.');
      }
      // The extension supplies failed requests newest first. Reserve room for the first one when the summary overflows.
      summary('browserConsoleSummary', consoleText, facts.errorsTruncated === true, () => {
        const newestRequest = lines.find(line => line.resource);
        if (!newestRequest || newestRequest === lines[0]) return consoleText;
        return [newestRequest, ...lines.filter(line => line !== newestRequest)].map(line => line.text).join('\n');
      });
      break;
    }
  }
  if (title) fields.push({ value: title, set: (value) => {
    if (value) page.title = value;
    else delete page.title;
  } });
  const store = createBrowserContextItemStore();
  const attach = createBrowserContextAttachService({ store });
  const attachments = contexts.map((item) => {
    store.record(item);
    const result = attach.attach({ contextId: item.contextId, destination: 'composer' });
    if (!result.ok) throw new Error(result.error);
    return result.attachment;
  });
  const result = { contexts, attachments };
  // The portable composer record owns the byte limit. Spend its remaining budget on capture text.
  const fits = () => Buffer.byteLength(JSON.stringify(result)) <= MAX_COMPOSER_ATTACHMENT_VALUE_JSON_BYTES_V1;
  if (!fits()) delete page.url;
  for (const { value, onOverflow, set } of fields) {
    set(value, false);
    if (fits()) continue;
    const points = Array.from(onOverflow?.() ?? value);
    let low = 0;
    let high = points.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      set(points.slice(0, middle).join('').trimEnd(), true);
      if (fits()) low = middle;
      else high = middle - 1;
    }
    set(points.slice(0, low).join('').trimEnd(), true);
  }
  addSelectorId?.(fits);
  // A tab handoff carries the tab identity separately, even before page metadata is available.
  if (!options?.includeTabHandoffReference && contexts.length === 1 && !page.url && !page.title) {
    throw new ExtensionBridgeTransportError('capture_page_unavailable', 'Happier cannot capture this page.');
  }
  return result;
}
