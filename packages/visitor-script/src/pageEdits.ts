import { deploymentPageAssetUrl, type DeploymentPageFileScope } from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import type { DeploymentPageEditRevisionV1 } from '@happier-dev/protocol/deployments/deploymentPageEditsV1';
import { pageUrl, preparePageEdit, type PageEditEffect, type PageTargetFailure } from './pageEditDom.js';
import { createPageEditEvents } from './pageEditEvents.js';

export type PageEditSelection = { id: string; revision: DeploymentPageEditRevisionV1; assetScope?: DeploymentPageFileScope };
type Failure = { reason: PageTargetFailure | 'removed' | 'style_error' | 'script_error' | 'image_error' | 'wrong_path'; editId?: string }
  | { reason: 'policy'; resource: string; directive: string };
export type PageEditResult = { id: string } & (
  { status: 'shown' }
  | ({ status: 'couldnt_show' } & Failure)
  | { status: 'cleanup_error' }
  | { status: 'event_missing'; ruleId: string; event: string }
);

type ScriptScope = { document: Document; signal: AbortSignal };
type RevisionModule = { start(scope: ScriptScope): void | Promise<void>; cleanup(scope: ScriptScope): void | Promise<void> };
type ActivePage = {
  selection: PageEditSelection;
  abort: AbortController;
  ready: Promise<Failure | undefined>;
  sheet?: HTMLLinkElement;
  script?: RevisionModule;
  started?: Promise<void>;
  prepared: boolean;
  shown: boolean;
  failed: boolean;
  reapplied: boolean;
};
type AppliedEffect = PageEditEffect & { page: ActivePage };

function loadStyle(document: Document, page: ActivePage, url: string): Promise<void> {
  const link = document.createElement('link');
  page.sheet = link;
  link.rel = 'stylesheet';
  link.media = 'not all';
  link.href = url;
  return new Promise((resolve, reject) => {
    link.addEventListener('load', () => resolve(), { once: true, signal: page.abort.signal });
    link.addEventListener('error', () => reject(new Error('Stylesheet failed to load')), { once: true, signal: page.abort.signal });
    page.abort.signal.addEventListener('abort', () => reject(page.abort.signal.reason), { once: true });
    document.head.append(link);
  });
}

/** Consumes the version owner's accepted, ordered selection for the current page view. */
export function createPageEditLoader(options: {
  document: Document;
  assetScope: DeploymentPageFileScope | null;
  report(result: PageEditResult): void;
  trackingAllowed(): boolean;
  capture(name: string, revisionId: string): void;
}) {
  const { document } = options;
  const window = document.defaultView!;
  let pages: ActivePage[] = [];
  let effects: AppliedEffect[] = [];
  let topEffects: AppliedEffect[] = [];
  let update: object | undefined;
  const events = createPageEditEvents({
    ...options,
    missing: (id, ruleId, event) => options.report({ id, status: 'event_missing', ruleId, event }),
  });
  const observer = new window.MutationObserver(checkEffects);

  function checkEffects() {
    const lost = new Map<ActivePage, PageTargetFailure | 'removed'>();
    const hasOwnedName = (node: Element) => topEffects.some(effect => effect.element === node && effect.slot === 'children' && effect.present());
    const checked = new Set<PageEditEffect['recheck']>();
    for (const effect of effects) {
      if (checked.has(effect.recheck)) continue;
      checked.add(effect.recheck);
      const reason = effect.recheck(hasOwnedName);
      if (reason) lost.set(effect.page, reason);
    }
    for (const effect of topEffects) {
      if ((!effect.element.isConnected || !effect.present()) && !lost.has(effect.page)) lost.set(effect.page, 'removed');
    }
    if (lost.size > 0) {
      for (const [page, reason] of lost) {
        if (reason === 'match_count' || reason === 'unscoped_row' || page.reapplied) {
          fail(page, { reason: reason === 'not_found' ? 'removed' : reason });
        } else page.reapplied = true;
      }
      render();
    } else if (events.needsObservation()) {
      events.refresh();
    }
  }

  function observeEffects() {
    if (effects.length > 0 || events.needsObservation()) {
      // Replacements above the edited node also change the targets.
      observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    }
  }

  function stop(page: ActivePage) {
    if (page.abort.signal.aborted) return;
    page.abort.abort();
    page.sheet?.remove();
    // Import cannot be interrupted after it begins. Give a module that evaluated
    // its cleanup even after navigation, and never race cleanup against start.
    void page.ready.then(async () => {
      if (!page.script) return;
      await page.started?.catch(() => undefined);
      await page.script.cleanup({ document, signal: page.abort.signal });
    }).catch(() => options.report({ id: page.selection.id, status: 'cleanup_error' }));
  }

  function fail(page: ActivePage, failure: Failure) {
    page.failed = true;
    stop(page);
    options.report({ id: page.selection.id, status: 'couldnt_show', ...failure });
  }

  function restore() {
    const overwritten = new Map<Element, Set<string>>();
    for (const effect of topEffects) {
      if (effect.present()) continue;
      const slots = overwritten.get(effect.element) ?? new Set<string>();
      slots.add(effect.slot);
      overwritten.set(effect.element, slots);
    }
    for (const effect of effects.reverse()) {
      if (!overwritten.get(effect.element)?.has(effect.slot) && effect.present()) effect.undo();
    }
    effects = [];
    topEffects = [];
  }

  function render() {
    observer.disconnect();
    restore();
    const slots = new Map<Element, Map<string, AppliedEffect>>();
    const bindings = [];
    for (const page of pages) {
      if (page.failed || !page.prepared) continue;
      const revision = page.selection.revision;
      const pageEffects: AppliedEffect[] = [];
      const ownedNames = new Map<Element, string>();
      let failure: Failure | undefined;
      for (const edit of revision.edits) {
        try {
          const apply = preparePageEdit(document, edit, ownedNames);
          if (typeof apply === 'string') {
            failure = { reason: apply, editId: edit.id };
            break;
          }
          pageEffects.push(...apply().map(effect => ({ ...effect, page })));
        } catch {
          failure = { reason: 'unsupported_edit', editId: edit.id };
          break;
        }
      }
      if (failure) {
        for (const effect of pageEffects.reverse()) if (effect.present()) effect.undo();
        fail(page, failure);
        continue;
      }
      if (page.sheet) page.sheet.media = 'all';
      for (const effect of pageEffects) {
        const elementSlots = slots.get(effect.element) ?? new Map<string, AppliedEffect>();
        elementSlots.set(effect.slot, effect);
        slots.set(effect.element, elementSlots);
      }
      effects.push(...pageEffects);
      for (const rule of revision.events) bindings.push({ revisionId: page.selection.id, rule });
    }
    topEffects = [...slots.values()].flatMap(element => [...element.values()]);
    // Walk backwards so each element's first write decides whether it was already hidden by the site.
    const hiddenByEdits = new Set<Element>();
    for (let index = effects.length - 1; index >= 0; index--) {
      const { element, hiddenBefore } = effects[index]!;
      if (hiddenBefore === false) hiddenByEdits.add(element);
      else if (hiddenBefore === true) hiddenByEdits.delete(element);
    }
    events.set(bindings, hiddenByEdits);
    observeEffects();
  }

  async function prepareAsset(path: string, page: ActivePage, kind: 'script' | 'style'): Promise<Failure | undefined> {
    const assetScope = page.selection.assetScope ?? options.assetScope;
    const resource = assetScope && deploymentPageAssetUrl(path, assetScope, kind === 'style' ? 'text/css' : 'text/javascript');
    const failure: Failure = { reason: kind === 'style' ? 'style_error' : 'script_error' };
    if (!resource) return failure;
    let directive: string | undefined;
    function onPolicy(event: SecurityPolicyViolationEvent) {
      if (event.disposition === 'enforce' && (event.blockedURI === resource
        || event.blockedURI === new URL(resource!).origin)) directive = event.effectiveDirective;
    }
    document.addEventListener('securitypolicyviolation', onPolicy);
    try {
      if (kind === 'style') {
        await loadStyle(document, page, resource);
      } else {
        const module: Partial<RevisionModule> = await import(resource);
        if (typeof module.cleanup === 'function') {
          page.script = { start: module.start ?? (() => {}), cleanup: module.cleanup };
        }
        if (typeof module.start !== 'function' || typeof module.cleanup !== 'function') return failure;
      }
    } catch {
      return directive ? { reason: 'policy', resource, directive } : failure;
    } finally {
      document.removeEventListener('securitypolicyviolation', onPolicy);
    }
  }

  async function preparePicture(source: string, page: ActivePage): Promise<Failure | undefined> {
    const image = document.createElement('img');
    try {
      image.src = pageUrl(document, source);
      const stop = () => image.removeAttribute('src');
      page.abort.signal.addEventListener('abort', stop, { once: true });
      try {
        await image.decode();
      } finally {
        page.abort.signal.removeEventListener('abort', stop);
      }
    } catch {
      return { reason: 'image_error' };
    } finally {
      image.removeAttribute('src');
    }
  }

  function prepare(selection: PageEditSelection): ActivePage {
    const page: ActivePage = {
      selection, abort: new AbortController(), ready: Promise.resolve(undefined),
      prepared: false, shown: false, failed: false, reapplied: false,
    };
    const { css, script } = selection.revision;
    const pictures = selection.revision.edits.flatMap(edit => edit.kind === 'image' ? [edit.src]
      : edit.kind === 'insert' && edit.part.kind === 'image' ? [edit.part.src] : []);
    page.ready = Promise.all([
      css && prepareAsset(css, page, 'style'),
      script && prepareAsset(script, page, 'script'),
      ...[...new Set(pictures)].map(source => preparePicture(source, page)),
    ]).then(results => results.find(result => !!result) || undefined);
    return page;
  }

  return {
    // The preview borrows the live words and restores the owned nodes before checking them again.
    pauseObservation() {
      observer.disconnect();
      return () => {
        observeEffects();
        checkEffects();
      };
    },
    readWithoutEdits<T>(read: () => T): T {
      if (effects.length === 0) return read();
      observer.disconnect();
      restore();
      try {
        return read();
      } finally {
        render();
      }
    },
    async apply(selections: readonly PageEditSelection[]) {
      if (selections.length === 0) events.finishView();
      const next = {};
      update = next;
      const previous = new Map(pages.map(page => [page.selection.id, page]));
      pages = selections.flatMap(selection => {
        if (!selection.revision.paths.includes(window.location.pathname)) {
          options.report({ id: selection.id, status: 'couldnt_show', reason: 'wrong_path' });
          return [];
        }
        const retained = previous.get(selection.id);
        if (retained) {
          previous.delete(selection.id);
          return [retained];
        }
        return [prepare(selection)];
      });
      for (const page of previous.values()) stop(page);
      if (previous.size > 0) {
        // Remove stopped effects immediately. A slow new file cannot keep an ended edit visible.
        render();
      }
      const failures = await Promise.all(pages.map(page => page.ready));
      if (update !== next) return;
      for (const [index, failure] of failures.entries()) {
        const page = pages[index]!;
        if (failure && !page.failed) fail(page, failure);
        page.prepared = true;
      }
      render();
      await Promise.all(pages.map(async page => {
        if (page.failed || page.shown) return;
        const script = page.script;
        if (script) {
          page.started ??= Promise.resolve().then(() => {
            if (!page.abort.signal.aborted) return script.start({ document, signal: page.abort.signal });
          });
          try {
            await page.started;
          } catch {
            if (!page.abort.signal.aborted) {
              fail(page, { reason: 'script_error' });
              render();
            }
          }
        }
        if (page.failed || page.abort.signal.aborted || page.shown || update !== next) return;
        page.shown = true;
        options.report({ id: page.selection.id, status: 'shown' });
      }));
    },
    dispose() {
      events.finishView();
      update = undefined;
      for (const page of pages) stop(page);
      pages = [];
      render();
    },
  };
}
