import { randomUUID } from 'node:crypto';

import { serializeBrowserReviewedFormV1, type BrowserReviewedFormV1 } from '@happier-dev/protocol/browser/automation/v1';
import { browserContextSensitiveElementPredicate } from '@happier-dev/protocol/browser/context/privacy';
import { BROWSER_LOCATOR_READERS_RUNTIME, parseLocator, readBrowserFocusedElement, type ParsedLocator } from '@happier-dev/protocol/browser/automation/locators';

import { SYNTHESIZE_SELECTOR } from '../../context/cdp/snapshotEvaluators';
import { synthesizeBrowserHitExpression, synthesizeLocatorTargetExpression } from '../locators';

/**
 * Page expressions behind a reviewed submit: read what a submit control would send, click it only while the page
 * still holds exactly that, then look at the page again. All run in one isolated world per document, so page script
 * can neither answer for the DOM nor see the remembered form.
 */
const PAGE = `
  const text = value => String(value ?? '').replace(/\\s+/g, ' ').trim();
  const attribute = (element, name) => Element.prototype.getAttribute.call(element, name);
  const shown = element => element.isConnected && element.getClientRects().length > 0;
  const isSensitive = ${browserContextSensitiveElementPredicate};
  const sendsForm = control => (control instanceof HTMLButtonElement || control instanceof HTMLInputElement)
    && (control.type === 'submit' || control.type === 'image') && !!control.form;
  const isSubmit = control => sendsForm(control) && control.isConnected && !control.matches(':disabled') && shown(control);
  // A field may be named "elements"; the form's own tree lists the controls instead of the form.
  const controlsOf = form => Array.from(Node.prototype.getRootNode.call(form).querySelectorAll('input,select,textarea')).filter(field => field.form === form
    && !field.matches(':disabled') && !['hidden', 'submit', 'button', 'reset', 'image'].includes(field.type));
  const sendButton = form => Array.from(Node.prototype.getRootNode.call(form).querySelectorAll('button,input')).find(control => control.form === form && sendsForm(control));
  // Enter in a field presses the form's first send button. Without one it sends a form with a single line to fill.
  const enterSends = field => {
    if (!(field instanceof HTMLInputElement) || !field.form || ['submit', 'button', 'reset', 'image', 'file', 'color'].includes(field.type)) return null;
    const button = sendButton(field.form);
    if (button) return button.matches(':disabled') ? null : shown(button) ? button : field;
    return controlsOf(field.form).filter(other => other instanceof HTMLInputElement
      && !['checkbox', 'radio', 'range', 'color', 'file'].includes(other.type)).length <= 1 ? field : null;
  };
  // The buttons this control can stand for, null for a send without one. A field stands for Enter only where no send
  // button is on screen, and for a held form of the page's own making exactly as the page sent it.
  const waysToSend = control => {
    if (sendsForm(control)) return isSubmit(control) ? [control] : [];
    if (!control.form || !shown(control) || !controlsOf(control.form).includes(control)) return [];
    const byPage = globalThis.happierSentByPage?.get(control.form);
    return [...(enterSends(control) === control ? [sendButton(control.form) ?? null] : []),
      ...(byPage === null || byPage?.form === control.form ? [byPage] : [])];
  };
  const releaseForms = () => {
    const held = globalThis.happierHeldForms;
    held?.listening.abort();
    globalThis.happierHeldForms = undefined;
    return held;
  };
  const describedIds = field => ['aria-errormessage', 'aria-describedby'].flatMap(name => (attribute(field, name) ?? '').split(/\\s+/)).filter(Boolean);
  const labelOf = field => {
    const labels = Array.from(field.labels ?? []).map(label => {
      const copy = label.cloneNode(true);
      // A wrapping label may also hold the control, its value and its error; neither names the field.
      copy.querySelectorAll('*').forEach(nested => {
        if (nested.matches('input,select,textarea,button,output,[role="alert"]') || describedIds(field).includes(nested.id)) nested.remove();
      });
      return text(copy.textContent);
    }).filter(Boolean).join(' ');
    return labels || text(attribute(field, 'aria-label')) || text(attribute(field, 'placeholder')) || text(attribute(field, 'name'));
  };
  const reviewedFields = form => controlsOf(form).filter(field => field.type !== 'radio' || field.checked);
  const valueOf = field => {
    if (isSensitive(field)) return null;
    if (field instanceof HTMLSelectElement) return Array.from(field.selectedOptions).map(option => text(option.textContent)).join(', ');
    if (field.type === 'checkbox' || field.type === 'radio') return field.checked;
    if (field.type === 'file') return Array.from(field.files ?? []).map(file => file.name).join(', ');
    return field.value;
  };
  const submitAction = (control, button) => {
    const override = button ? attribute(button, 'formaction') : null;
    return new URL((override ?? attribute(control.form, 'action')) || location.href, document.baseURI);
  };
  // Which of several alike buttons or fields this is, by the words of its row or block. Another one can take its ID.
  const placeOf = control => {
    ${BROWSER_LOCATOR_READERS_RUNTIME}
    const name = readName(control);
    const alike = Array.from(Node.prototype.getRootNode.call(control).querySelectorAll(control.tagName))
      .filter(other => other.type === control.type && readName(other) === name);
    return alike.length > 1 ? newContextReader()(control, true, alike).labels : [];
  };
  // What is sent and how, beyond what the question shows. This never leaves the page's isolated world.
  const sentAs = (control, button) => {
    const chosen = (own, from) => ((button && attribute(button, own)) ?? attribute(control.form, from) ?? '').toLowerCase();
    const method = chosen('formmethod', 'method');
    const values = field => field instanceof HTMLSelectElement
      ? Array.from(field.selectedOptions).filter(option => !option.matches(':disabled')).map(option => option.value) : [field.value];
    const fields = reviewedFields(control.form);
    const choices = fields.filter(field => field instanceof HTMLSelectElement
      || ['checkbox', 'radio'].includes(field.type) && field.checked);
    // A control without a name isn't sent.
    return JSON.stringify([
      submitAction(control, button).href, !!button, placeOf(control),
      // Whether a picked file's content goes along depends on the encoding of a posted form.
      ...(method === 'post' ? [method, chosen('formenctype', 'enctype')] : [method === 'dialog' ? method : 'get']),
      fields.map(field => attribute(field, 'name') || null),
      ...[...choices, ...(button ? [button] : [])].filter(field => attribute(field, 'name')).map(field => [attribute(field, 'name'), values(field)]),
    ]);
  };
  const readForm = (control, button, action) => {
    return {
      destination: /^https?:$/.test(action.protocol) ? action.origin + action.pathname : action.protocol,
      control: !button ? labelOf(control) : text(attribute(button, 'aria-label'))
        || text(button instanceof HTMLInputElement ? button.value || button.alt : button.textContent),
      fields: reviewedFields(control.form).map(field => ({ label: labelOf(field), value: valueOf(field) })),
    };
  };
  const rememberProposal = (control, id, button = waysToSend(control)[0]) => {
    const action = submitAction(control, button);
    // Every form that was read stays known, so a question that still waits survives a read of another form.
    // Keep the full URL and the sent values inside this document's isolated world. Only an opaque reference leaves it.
    const proposals = globalThis.happierFormProposals ??= new Map();
    const sent = sentAs(control, button);
    const formReviewId = [...proposals].find(([, known]) => known === sent)?.[0] ?? id;
    proposals.set(formReviewId, sent);
    return { form: readForm(control, button, action), formReviewId };
  };
  const described = field => describedIds(field)
    .map(id => text(field.getRootNode().getElementById(id)?.textContent)).filter(Boolean).join(' ');
  const fieldErrors = form => controlsOf(form).filter(field => attribute(field, 'aria-invalid') === 'true')
    .map(field => [labelOf(field), described(field)].filter(Boolean).join(': '));
  const ALERTS = '[role="alert"],[aria-live="assertive"]';
  const notices = (selector = ALERTS + ',[role="status"]') => Array.from(document.querySelectorAll(selector))
    .filter(shown).map(notice => text(notice.textContent)).filter(Boolean);
`;

/** Names the control for the review as a page read names it, so the yes reaches the same one. What a secret field holds stays in the page. */
const NAME_CONTROL = `
  ${SYNTHESIZE_SELECTOR}
  const locatorOf = control => {
    try {
      const { selector } = collectBrowserElementReferences(control, document.querySelectorAll('*'), true)[0];
      const secrets = Array.from(document.querySelectorAll('input,select,textarea')).filter(isSensitive).map(field => field.value).filter(Boolean);
      if (selector && !secrets.some(secret => selector.includes(JSON.stringify(secret).slice(1, -1)))) return selector;
    } catch {}
    return synth(control);
  };
`;

/**
 * From here on a form that the page sends stays: its `submit` event ends before the page hears it. A step can turn its
 * own button into a send button, so a look before the press doesn't tell. A page that sends without that event is not held.
 */
export function holdSentFormsExpression(): string {
  return `(() => {
    ${PAGE}
    releaseForms();
    const listening = new AbortController();
    const held = globalThis.happierHeldForms = { listening, sent: null, watch: root => {
      root.addEventListener('submit', event => {
        if (!(event.target instanceof HTMLFormElement)) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        held.sent = { form: event.target, submitter: event.submitter ?? null };
        (globalThis.happierSentByPage ??= new WeakMap()).set(held.sent.form, held.sent.submitter);
      }, { capture: true, signal: listening.signal });
    } };
    held.watch(window);
    // Back can bring this document back as it was left.
    window.addEventListener('pagehide', releaseForms, { signal: listening.signal });
    return true;
  })()`;
}

/** Ends the hold. The form it kept back comes as the page sent it, `null` where nothing on screen can stand for that; `false` when it kept none. */
export function releaseHeldFormExpression(): string {
  return `(() => {
    ${PAGE}
    ${NAME_CONTROL}
    const sent = releaseForms()?.sent;
    if (!sent) return false;
    const control = [...(sent.submitter ? [sent.submitter] : []), ...controlsOf(sent.form)].find(control => waysToSend(control).includes(sent.submitter));
    return control ? { ...rememberProposal(control, ${JSON.stringify(randomUUID())}, sent.submitter), locator: locatorOf(control) } : null;
  })()`;
}

const locate = (locator: ParsedLocator): string => synthesizeLocatorTargetExpression(locator, 'rendered');

export function readReviewedFormExpression(locator: ParsedLocator): string {
  return `(() => {
    ${PAGE}
    const target = ${locate(locator)};
    if ('errorCode' in target) return target.errorCode;
    const control = target.element;
    return waysToSend(control).length > 0 ? rememberProposal(control, ${JSON.stringify(randomUUID())})
      : sendsForm(control) ? 'policy_denied' : 'unsupported_action';
  })()`;
}

/**
 * What a tap at this point, or Enter or Space on the focused element, would send: its form and what sends it. `false`
 * when it sends none. Only the page's own form controls tell: a script behind another button, or a page embedded in
 * this one, does not.
 */
export function readSentFormExpression(
  step: Readonly<{ x: number; y: number }> | 'tap' | 'Enter' | 'Space' | 'resolvedPoint',
  locator?: ParsedLocator,
  focusedControl?: string,
): string {
  const key = step === 'Enter' || step === 'Space';

  const hit = step === 'resolvedPoint' ? synthesizeBrowserHitExpression('position.x', 'position.y')
    : typeof step === 'string' ? focusedControl ?? `(${readBrowserFocusedElement.toString()})(document)`
      : synthesizeBrowserHitExpression(String(step.x), String(step.y));
  return `(() => {
    ${PAGE}
    ${NAME_CONTROL}
    if (globalThis.happierHeldForms?.sent) return null; // The step already led to a send; no further press.
    ${locator ? `const target = ${locate(locator)};
    if ('errorCode' in target) return target.errorCode;` : ''}
    const hit = ${locator ? 'target.element' : hit};
    if (!hit) return false;
    // A submit inside a shadow tree never leaves it, and the form can be in any tree around the pressed element.
    for (let root = hit.getRootNode(); root instanceof ShadowRoot; root = root.host.getRootNode()) globalThis.happierHeldForms?.watch(root);
    const control = ${key
      ? `isSubmit(hit) ? hit : ${step === 'Enter' ? 'enterSends(hit)' : 'null'}`
      : `[hit.closest('button,input'), hit.closest('label')?.control].find(isSubmit)`};
    return control ? { ...rememberProposal(control, ${JSON.stringify(randomUUID())}), locator: locatorOf(control) } : false;
  })()`;
}

/** Check and activate in the same document turn. */
export function reviewedClickExpression(
  locator: string,
  reviewed: Readonly<{ form: BrowserReviewedFormV1; formReviewId?: string }> | Readonly<{ field: Readonly<{ locator: string; value: string }> }>,
): string {
  const check = 'form' in reviewed
    ? `const changed = ${JSON.stringify(reviewed.formReviewId === undefined ? 'policy_denied' : 'reviewed_form_changed')};
    const proposals = globalThis.happierFormProposals ?? new Map();
    const button = ways.find(button => {
      const sent = sentAs(control, button);
      return ${reviewed.formReviewId === undefined ? '[...proposals.values()].includes(sent)'
      : `proposals.get(${JSON.stringify(reviewed.formReviewId)}) === sent`}
        && JSON.stringify(readForm(control, button, submitAction(control, button))) === ${JSON.stringify(serializeBrowserReviewedFormV1(reviewed.form))};
    });
    if (button === undefined) return changed;`
    : `const [button] = ways;
    const field = ${locate(parseLocator(reviewed.field.locator))};
    if ('errorCode' in field) return field.errorCode;
    const input = field.element;
    if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)
      || input.form !== control.form
      || input.type === 'password' || !input.isConnected || input.matches(':disabled')
      || input.value !== ${JSON.stringify(reviewed.field.value)}) return 'policy_denied';`;
  return `(() => {
    ${PAGE}
    releaseForms(); // A step that broke off may have left its hold.
    const target = ${locate(parseLocator(locator))};
    // A button or place that got another name is a changed form too: what was approved can't be found any more.
    if ('errorCode' in target) return ${'form' in reviewed && reviewed.formReviewId !== undefined ? "'reviewed_form_changed'" : 'target.errorCode'};
    const control = target.element;
    const ways = waysToSend(control);
    if (ways.length === 0) return 'policy_denied';
    ${check}
    ${'form' in reviewed ? `globalThis.happierReviewedForm = {
      form: control.form, seen: [...fieldErrors(control.form), ...notices()],
      skipValidation: control.form.noValidate || button?.formNoValidate === true,
    };` : ''}
    if (isSubmit(control)) HTMLElement.prototype.click.call(control);
    else HTMLFormElement.prototype.requestSubmit.call(control.form, ...(button ? [button] : []));
    return 'activated';
  })()`;
}

/**
 * What the page shows after the click. `settled: false` means keep looking; its outcome is what stands if time runs out.
 * An alert is quoted and never accepted, and neither is a form that still holds the draft. An emptied form
 * keeps waiting for a visible receipt. A form that is gone needs a new notice or another document.
 */
export function reviewedOutcomeExpression(locator: string, form: BrowserReviewedFormV1): string {
  const hadText = form.fields.some(field => typeof field.value === 'string' && field.value !== '');
  return `(() => {
    ${PAGE}
    const waiting = { settled: false, outcome: 'unconfirmed', messages: [] };
    if (document.readyState !== 'complete') return waiting;
    const held = globalThis.happierReviewedForm;
    const seen = held?.seen ?? [];
    const candidate = held && shown(held.form) ? held.form : (${locate(parseLocator(locator))}).element?.form;
    const form = candidate && shown(candidate) ? candidate : null;
    const unseen = notice => !seen.includes(notice);
    const fresh = notices().filter(unseen);
    const alerted = notices(ALERTS).some(unseen);
    const status = performance.getEntriesByType?.('navigation')[0]?.responseStatus ?? 0;
    // The remembered form is only known in the document that sent it. Another document has to have loaded well.
    const answered = !!held || status > 0 && status < 400;
    if (form) {
      const typed = controlsOf(form).filter(field => field instanceof HTMLTextAreaElement
        || field instanceof HTMLInputElement && !['checkbox', 'radio', 'file'].includes(field.type));
      const emptied = ${hadText} && typed.length > 0 && typed.every(field => field.value === '');
      // Resetting after a send can make required fields invalid again.
      const skipValidation = held?.form === form ? held.skipValidation : form.noValidate;
      const blocked = emptied || skipValidation ? [] : controlsOf(form).filter(field => field.matches(':invalid'))
        .map(field => [labelOf(field), text(field.validationMessage)].filter(Boolean).join(': '));
      const errors = fieldErrors(form);
      if (blocked.length > 0) return { settled: true, outcome: 'refused', messages: blocked };
      if (errors.some(error => !seen.includes(error))) return { settled: true, outcome: 'refused', messages: errors };
      if (emptied) {
        if (alerted) return { settled: true, outcome: 'unconfirmed', messages: fresh, formEmptied: true };
        if (fresh.length > 0) return { settled: true, outcome: answered ? 'accepted' : 'unconfirmed', messages: fresh, ...(answered ? {} : { formEmptied: true }) };
        return { ...waiting, formEmptied: true };
      }
      if (fresh.length > 0) return { settled: true, outcome: 'unconfirmed', messages: fresh };
      return errors.length > 0 ? { settled: false, outcome: 'refused', messages: errors } : waiting;
    }
    if (alerted) return { settled: true, outcome: 'unconfirmed', messages: fresh };
    if (document.querySelector('[aria-busy="true"]')) return waiting;
    const evidence = fresh.length > 0 ? fresh : [text(document.querySelector('h1')?.textContent) || text(document.title)].filter(Boolean);
    // The remembered form is still known here, so this is the same document.
    if (held && fresh.length === 0) return { settled: false, outcome: 'unconfirmed', messages: evidence };
    // An error page or a sign-in page also replaces the form; neither shows that anything was sent.
    const accepted = answered && status < 400 && !document.querySelector('input[type="password"]');
    return { settled: true, outcome: accepted ? 'accepted' : 'unconfirmed', messages: evidence };
  })()`;
}
