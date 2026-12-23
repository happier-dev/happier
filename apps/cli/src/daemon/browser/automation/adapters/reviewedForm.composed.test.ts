/// <reference lib="dom" />
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { BrowserAutomationActionKindV1 } from '@happier-dev/protocol/browser/automation/v1';

import { createReviewedFormPage } from './reviewedForm.testkit';

const DRAFT = `
  <form action="https://mail.example.test/send?session=private">
    <label>To <input id="to" name="to" type="email" required></label>
    <label for="subject">Subject</label><input id="subject" name="elements">
    <textarea aria-label="Body"></textarea>
    <label><input type="checkbox" name="copy"> Send me a copy</label>
    <input type="hidden" name="token" value="hidden-value">
    <label>Password <input type="password" value="hunter2"></label>
    <button id="send">Send</button>
  </form>`;

const pages: Awaited<ReturnType<typeof createReviewedFormPage>>[] = [];
afterEach(() => { pages.splice(0).forEach(page => page.dispose()); document.body.innerHTML = ''; });

async function draftPage(submitted: (event: SubmitEvent) => void) {
  const page = await createReviewedFormPage();
  pages.push(page);
  document.body.innerHTML = DRAFT;
  document.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); submitted(event); });
  let request = 0;
  const execute = (actionKind: BrowserAutomationActionKindV1, payload: Record<string, unknown>, timeoutMs = 2_000) => page.execute({
    v: 1, browserSessionId: page.browserSessionId, viewId: page.viewId, automationRequestId: `request:${++request}`,
    requestedBy: 'agent', requesterRef: { kind: 'account', id: 'requester' },
    navigationGeneration: page.readGeneration(), actionKind, payload, timeoutMs,
  });
  const read = async () => {
    const result = (await execute('queryElements', { locator: '#send', form: true })).interactionResult;
    if (result?.kind !== 'form') throw new Error('Expected the page to read its form');
    return result.form;
  };
  const send = (form: unknown, timeoutMs?: number) => execute('click', {
    reviewedClick: { locator: '#send', field: { locator: '#to', value: 'proposed by the model' }, form },
  }, timeoutMs);
  return { page, execute, read, send };
}

/** A new document starts with an empty isolated world, so nothing the click remembered is left. */
function openedPage(html: string) {
  Reflect.deleteProperty(globalThis, 'happierReviewedForm');
  document.body.innerHTML = html;
}

describe('reviewed submit on a managed page', () => {
  it('reads what the form would send, without hidden or secret values', async () => {
    const { page, execute, read } = await draftPage(() => {});
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    await execute('setValue', { locator: '#subject', value: 'Kickoff notes' });
    await expect(read()).resolves.toEqual({
      destination: 'https://mail.example.test/send', control: 'Send', fields: [
        { label: 'To', value: 'nora@example.test' }, { label: 'Subject', value: 'Kickoff notes' }, { label: 'Body', value: '' },
        { label: 'Send me a copy', value: false }, { label: 'Password', value: null },
      ],
    });
    expect(JSON.stringify(page.timeline)).not.toContain('nora@example.test');
  });

  it('says that a link sends no form, and refuses a send button that is off', async () => {
    const { execute } = await draftPage(() => {});
    document.body.insertAdjacentHTML('beforeend', '<a id="new" href="https://mail.example.test/new">New request</a>');
    await expect(execute('queryElements', { locator: '#new', form: true })).resolves.toMatchObject({ status: 'failed', errorCode: 'unsupported_action' });
    document.querySelector<HTMLButtonElement>('#send')!.disabled = true;
    await expect(execute('queryElements', { locator: '#send', form: true })).resolves.toMatchObject({ status: 'failed', errorCode: 'policy_denied' });
  });

  it('refuses a changed draft or destination, then reports a form error, a corrected send and silence for what they are', async () => {
    const sent: string[] = [];
    let respond: () => void = () => {};
    const { page, execute, read, send } = await draftPage(() => {
      sent.push(document.querySelector<HTMLInputElement>('#to')!.value);
      respond();
    });
    const to = document.querySelector<HTMLInputElement>('#to')!;

    // The browser's own validation stops an incomplete form.
    await expect(send(await read())).resolves.toMatchObject({ status: 'succeeded',
      interactionResult: { kind: 'submission', outcome: 'refused', messages: [expect.stringContaining('To')] } });

    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    const reviewed = await read();
    await execute('setValue', { locator: '#to', value: 'other@example.test' });
    await expect(send(reviewed)).resolves.toMatchObject({ status: 'failed', errorCode: 'policy_denied' });
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    document.querySelector('form')!.setAttribute('action', 'https://elsewhere.example.test/send');
    await expect(send(reviewed)).resolves.toMatchObject({ status: 'failed', errorCode: 'policy_denied' });
    expect(sent).toEqual([]);

    respond = () => {
      to.setAttribute('aria-invalid', 'true');
      to.setAttribute('aria-describedby', 'to-error');
      to.insertAdjacentHTML('afterend', '<p id="to-error" role="alert">This address does not exist</p>');
    };
    await expect(send(await read())).resolves.toMatchObject({ status: 'succeeded',
      interactionResult: { kind: 'submission', outcome: 'refused', messages: ['To: This address does not exist'] } });
    expect(to.value).toBe('nora@example.test');

    // The page keeps its old error until it answers again; that error is not the answer to this send.
    await execute('setValue', { locator: '#to', value: 'nora.weiss@example.test' });
    respond = () => { setTimeout(() => { document.body.innerHTML = '<p role="status">Message sent</p>'; }, 150); };
    await expect(send(await read())).resolves.toMatchObject({ status: 'succeeded',
      interactionResult: { kind: 'submission', outcome: 'accepted', messages: ['Message sent'] } });
    expect(sent).toEqual(['nora@example.test', 'nora.weiss@example.test']);
    expect(JSON.stringify(page.timeline)).not.toContain('nora');
  });

  it('never calls a send accepted while the page still holds the draft or asks to sign in', async () => {
    let respond: () => void = () => {};
    const { execute, read, send } = await draftPage(() => respond());
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    respond = () => { document.querySelector('#send')!.textContent = 'Sending'; };
    await expect(send(await read(), 250)).resolves.toMatchObject({
      interactionResult: { kind: 'submission', outcome: 'unconfirmed', messages: [] } });
    respond = () => { document.body.innerHTML = '<h1>Sign in</h1><input type="password">'; };
    await expect(send(await read(), 250)).resolves.toMatchObject({
      interactionResult: { kind: 'submission', outcome: 'unconfirmed', messages: ['Sign in'] } });
  });

  const show = (html: string) => { document.body.innerHTML = html; };
  const FAILED = '<p role="alert">Something went wrong</p>';
  it.each([
    ['an alert replaces the form', () => show(FAILED), 'unconfirmed', ['Something went wrong']],
    ['the page empties the form beside an alert', () => {
      for (const field of document.querySelectorAll<HTMLInputElement>('#to, #subject, textarea, [type="password"]')) field.value = '';
      document.body.insertAdjacentHTML('beforeend', FAILED);
    }, 'unconfirmed', ['Something went wrong']],
    ['a sending view replaces the form before an alert', () => {
      show('<h1>Sending</h1>');
      setTimeout(() => show(FAILED), 150);
    }, 'unconfirmed', ['Something went wrong']],
    ['a sending view replaces the form before a notice', () => {
      show('<h1>Sending</h1>');
      setTimeout(() => show('<p role="status">Message sent</p>'), 150);
    }, 'accepted', ['Message sent']],
    ['the form goes away without a word', () => show('<h1>Inbox</h1>'), 'unconfirmed', ['Inbox']],
    ['another page opens', () => { openedPage('<h1>Thank you</h1>'); }, 'accepted', ['Thank you']],
    ['another page opens with an alert', () => { openedPage(FAILED); }, 'unconfirmed', ['Something went wrong']],
  ] as const)('reports what the page showed when %s', async (_case, respond, outcome, messages) => {
    const { execute, read, send } = await draftPage(respond);
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    await expect(send(await read(), 600)).resolves.toMatchObject({ status: 'succeeded',
      interactionResult: { kind: 'submission', outcome, messages } });
  });
});
