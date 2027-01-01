import type { DeploymentPageEventRuleV1 } from '@happier-dev/protocol/deployments/deploymentPageEditsV1';
import { resolvePageTarget } from './pageEditDom.js';

export type PageEventBinding = {
  revisionId: string;
  rule: DeploymentPageEventRuleV1;
};

function isHiddenByEdit(element: Element, hidden: ReadonlySet<Element>): boolean {
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    if (hidden.has(ancestor) && ancestor.hasAttribute('hidden')) return true;
  }
  return false;
}

type Binding = PageEventBinding & { fired: boolean; pendingSubmit: readonly Element[] | 'waiting-for-marker' | undefined; elements: Element[] };

export function createPageEditEvents(options: {
  document: Document;
  trackingAllowed(): boolean;
  capture(name: string, revisionId: string): void;
  missing(revisionId: string, ruleId: string, event: string): void;
}) {
  const { document } = options;
  let bindings: Binding[] = [];
  let hiddenByEdits: ReadonlySet<Element> = new Set();
  // A null entry means some binding for the name had a usable target during this view.
  const availability = new Map<string, PageEventBinding | null>();
  let listener: AbortController | undefined;
  let visibility: IntersectionObserver | undefined;
  const observed = new Set<Element>();

  function emit(binding: Binding) {
    if (options.trackingAllowed()) options.capture(binding.rule.name, binding.revisionId);
  }

  function confirmation(rule: Extract<DeploymentPageEventRuleV1, { kind: 'submitConfirmed' }>) {
    const matches = resolvePageTarget(document, rule.confirmation);
    if (typeof matches === 'string') return matches;
    return matches.every(element => element.getClientRects().length > 0
      && document.defaultView!.getComputedStyle(element).visibility === 'visible') ? matches : 'hidden';
  }

  function refresh() {
    if (!options.trackingAllowed()) {
      for (const binding of bindings) binding.pendingSubmit = undefined;
      visibility?.disconnect();
      observed.clear();
      return;
    }
    const nextObserved = new Set<Element>();
    for (const binding of bindings) {
      const { rule, pendingSubmit } = binding;
      if (rule.kind === 'pageOpen') {
        availability.set(rule.name, null);
        continue;
      }
      binding.elements = [...new Set(rule.targets.flatMap(target => {
        const result = resolvePageTarget(document, target);
        return typeof result === 'string' ? [] : result;
      }))].filter(element => !isHiddenByEdit(element, hiddenByEdits));
      if (binding.elements.length > 0) availability.set(rule.name, null);
      else if (!availability.has(rule.name)) availability.set(rule.name, binding);
      if (rule.kind === 'visible' && !binding.fired) binding.elements.forEach(element => nextObserved.add(element));
      if (rule.kind === 'submitConfirmed' && pendingSubmit) {
        const marker = confirmation(rule);
        if (marker === 'hidden' || marker === 'not_found') {
          binding.pendingSubmit = 'waiting-for-marker';
        } else if (typeof marker !== 'string' && (pendingSubmit === 'waiting-for-marker'
          || marker.some(element => !pendingSubmit.includes(element)))) {
          binding.pendingSubmit = undefined;
          emit(binding);
        }
      }
    }
    for (const element of observed) if (!nextObserved.has(element)) visibility?.unobserve(element);
    for (const element of nextObserved) if (!observed.has(element)) visibility?.observe(element);
    observed.clear();
    for (const element of nextObserved) observed.add(element);
  }

  function interact(event: Event) {
    if (!options.trackingAllowed()) return;
    const path = event.composedPath();
    for (const binding of bindings) {
      const { rule } = binding;
      if (rule.kind === 'press' && event.type === 'click' && binding.elements.some(element => path.includes(element))) emit(binding);
      if (rule.kind === 'submitConfirmed' && event.type === 'submit') {
        binding.pendingSubmit = undefined;
        if (!binding.elements.includes(event.target as Element)) continue;
        // A site may cancel native navigation and display success after its own request.
        const marker = confirmation(rule);
        if (typeof marker !== 'string') binding.pendingSubmit = marker;
        else if (marker === 'hidden' || marker === 'not_found') binding.pendingSubmit = 'waiting-for-marker';
      }
    }
  }

  return {
    refresh,
    needsObservation: () => options.trackingAllowed() && bindings.some(({ rule }) => rule.kind !== 'pageOpen'),
    finishView() {
      if (options.trackingAllowed()) {
        for (const [name, missing] of availability) {
          if (missing) options.missing(missing.revisionId, missing.rule.id, name);
        }
      }
      availability.clear();
    },
    set(next: readonly PageEventBinding[], hidden: ReadonlySet<Element>) {
      hiddenByEdits = hidden;
      listener?.abort();
      visibility?.disconnect();
      observed.clear();
      bindings = next.map(binding => bindings.find(previous => previous.revisionId === binding.revisionId && previous.rule === binding.rule)
        ?? { ...binding, fired: false, pendingSubmit: undefined, elements: [] });
      if (bindings.length === 0 || !options.trackingAllowed()) return;
      if (bindings.some(({ rule }) => rule.kind === 'press' || rule.kind === 'submitConfirmed')) {
        listener = new AbortController();
        document.addEventListener('click', interact, { capture: true, signal: listener.signal });
        document.addEventListener('submit', interact, { capture: true, signal: listener.signal });
      }
      if (bindings.some(({ rule }) => rule.kind === 'visible')) {
        visibility = new document.defaultView!.IntersectionObserver(entries => {
          for (const binding of bindings) {
            if (binding.rule.kind === 'visible' && !binding.fired && options.trackingAllowed()
              && entries.some(entry => entry.isIntersecting && entry.intersectionRatio > 0 && binding.elements.includes(entry.target))) {
              binding.fired = true;
              emit(binding);
            }
          }
        });
      }
      refresh();
      for (const binding of bindings) {
        if (binding.rule.kind === 'pageOpen' && !binding.fired) {
          binding.fired = true;
          emit(binding);
        }
      }
    },
  };
}
