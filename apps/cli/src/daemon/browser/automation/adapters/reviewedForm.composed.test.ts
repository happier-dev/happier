/// <reference lib="dom" />
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { BrowserAutomationActionKindV1 } from '@happier-dev/protocol/browser/automation/v1';

import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { materializeActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { createApprovalRequestArtifact } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { approvalArtifactBodyMatchesHeaderV1, buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ApprovalRequest } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { Client } from '@modelcontextprotocol/client';
import { readTurnSourceInput } from '@happier-dev/agent-session-host/runtimeTurnAdmissionWitness';
import { InMemoryTransport, McpServer } from '@/mcp/sdk/server';
import { createSessionAccountActionExecutor } from '@/mcp/runtime/createSessionAccountActionExecutor';
import { createSessionDaemonAuthorityFixture } from '@/mcp/runtime/sessionDaemonAuthority.testkit';
import { registerHappierMcpBuiltInTools } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createActionToolExecutorBridge } from '@/agent/tools/happierTools/createActionToolExecutorBridge';

import { createActionExecutorBoundaryFixture } from '../../../../../../../packages/tests/src/testkit/actionExecutorBoundary';
import { createBrowserAutomationRoutes } from '../routes';
import { createBrowserAutomationDaemonService } from '../service';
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
  const inspect = async () => {
    const result = await execute('queryElements', { locator: '#send', form: true });
    if (result.interactionResult?.kind !== 'form') throw new Error('Expected the page to read its form');
    return { form: result.interactionResult.form, formReviewId: result.resultSummary.formReviewId };
  };
  const read = async () => (await inspect()).form;
  const send = (form: unknown, timeoutMs?: number, formReviewId?: unknown) => execute('click', {
    reviewedClick: { locator: '#send', field: { locator: '#to', value: 'proposed by the model' }, form,
      ...(formReviewId === undefined ? {} : { formReviewId }) },
  }, timeoutMs);
  return { page, execute, read, inspect, send };
}

/** A new document starts with an empty isolated world, so nothing the click remembered is left. */
function openedPage(html: string) {
  Reflect.deleteProperty(globalThis, 'happierReviewedForm');
  document.body.innerHTML = html;
}

function emptyDraft() {
  for (const field of document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('#to, #subject, textarea, [type="password"]')) {
    field.value = '';
  }
}

describe('form fields on a managed page', () => {
  it.each([
    ['missing option', '<select><option value="old">Old</option><option value="">Empty</option></select>', 'select', 'missing', 'old', false, [], undefined],
    ['real empty option', '<select><option value="old">Old</option><option value="">Empty</option></select>', 'select', '', '', true, ['input', 'change'], undefined],
    ['unchanged selection', '<select><option value="old">Old</option></select>', 'select', 'old', 'old', true, [], undefined],
    ['second of two options with the same value already chosen', '<select><option value="old">A</option><option value="old" selected>B</option></select>', 'select', 'old', 'old', true, [], undefined],
    ['disabled option', '<select><option value="old">Old</option><option value="new" disabled>New</option></select>', 'select', 'new', 'old', false, [], undefined],
    ['disabled option group', '<select><option value="old">Old</option><optgroup label="Closed" disabled><option value="new">New</option></optgroup></select>', 'select', 'new', 'old', false, [], undefined],
    ['multiple selection', '<select multiple><option value="old" selected>Old</option><option value="new" selected>New</option></select>', 'select', 'old', 'old', true, ['input', 'change'], ['old']],
    ['unchanged multiple selection', '<select multiple><option value="old" selected>Old</option><option value="new">New</option></select>', 'select', 'old', 'old', true, [], ['old']],
    ['invalid number', '<input type="number" value="21">', 'setValue', 'abc', '21', false, [], undefined],
    ['whitespace number', '<input type="number" value="21">', 'setValue', '  ', '21', false, [], undefined],
    ['invalid date', '<input type="date" value="2026-12-27">', 'setValue', '2026-02-31', '2026-12-27', false, [], undefined],
    ['optional email cleared by whitespace', '<input type="email" value="old@example.test">', 'setValue', '  ', '', true, ['input', 'change'], undefined],
    ['already empty optional email', '<input type="email">', 'setValue', '  ', '', true, [], undefined],
    ['text with spaces', '<input value="old">', 'setValue', '  new  ', '  new  ', true, ['input', 'change'], undefined],
    ['unchanged text', '<input value="old">', 'setValue', 'old', 'old', true, [], undefined],
    ['read-only text', '<input value="old" readonly>', 'setValue', 'new', 'old', false, [], undefined],
    ['disabled text', '<input value="old" disabled>', 'setValue', 'new', 'old', false, [], undefined],
  ] as const)('reports and preserves the actual effect for %s', async (_name, html, action, value, expected, ok, events, selected) => {
    const { execute } = await draftPage(() => {});
    document.body.innerHTML = html;
    const field = document.body.firstElementChild as HTMLInputElement | HTMLSelectElement;
    const seen: string[] = [];
    for (const event of ['input', 'change']) field.addEventListener(event, () => seen.push(event));

    const result = await execute(action, { locator: field.localName, value });
    expect({ status: result.status, errorCode: result.errorCode, value: field.value, events: seen }).toEqual({
      status: ok ? 'succeeded' : 'failed', errorCode: ok ? undefined : 'field_value_rejected', value: expected, events,
    });
    if (selected && field instanceof HTMLSelectElement) expect(Array.from(field.selectedOptions, option => option.value)).toEqual(selected);
  });

  it.each([
    ['setValue', '<input value="old">'],
    ['select', '<select><option value="old">Old</option><option value="new">New</option></select>'],
  ] as const)('checks the live field after %s events', async (action, html) => {
    const { execute } = await draftPage(() => {});
    for (const effect of ['rollback', 'wrong replacement', 'correct replacement']) {
      document.body.innerHTML = html;
      const field = document.body.firstElementChild as HTMLInputElement | HTMLSelectElement;
      field.addEventListener('change', () => {
        if (effect === 'rollback') field.value = 'old';
        else {
          const replacement = field.cloneNode(true) as typeof field;
          replacement.value = effect === 'correct replacement' ? 'new' : 'old';
          field.replaceWith(replacement);
        }
      });
      const result = await execute(action, { locator: field.localName, value: 'new' });
      expect(result, effect).toMatchObject(effect === 'correct replacement'
        ? { status: 'succeeded' }
        : { status: 'failed', errorCode: 'field_value_rejected' });
      expect(JSON.stringify(result)).not.toContain('"new"');
      expect(JSON.stringify(result)).not.toContain('"old"');
    }
    document.body.innerHTML = '';
    await expect(execute(action, { locator: 'input', value: 'new' }))
      .resolves.toMatchObject({ status: 'failed', errorCode: 'selector_not_found' });
  });
});

describe('reviewed submit on a managed page', () => {
  it.each(['session', 'run'])('reuses the recorded approval for a repeated %s MCP order', async caller => {
    const orders: string[] = [];
    const { page, execute, inspect } = await draftPage(() => {
      const receipt = `Order ${orders.length + 1} received`;
      orders.push(receipt);
      document.querySelector('[role=status]')!.textContent = receipt;
    });
    document.body.insertAdjacentHTML('beforeend', '<p role="status"></p>');
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    const review = await inspect();
    const records = new Map<string, { header: ReturnType<typeof buildApprovalRequestArtifactHeaderV1>; body: string; access: 'owner' }>();
    const read = async (id: string) => records.get(id) ?? null;
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'browser.automation.click': { approvalRequiredSurfaces: ['agent'] },
    } });
    const sessionId = page.browserSessionId;
    const actionId = 'browser.automation.click';
    const run = caller === 'run' ? { runId: 'order-run', occurrenceId: 'order-occurrence', sidechainId: 'order-sidechain' } : undefined;
    const witness = { turnId: 'order-turn', inputId: 'order-input', sourceInputId: 'order-input', userMessageSeq: 1, userMessageSeqs: [1],
      agentStartCaller: { kind: 'session' as const, sessionId, starterDepth: 0, turnDepth: 0 } };
    // Every Session message names itself as the cause of the turn it starts.
    const causedBy = (messageId: string, accountId = 'requester') => materializeActionRequestAttributionV1({
      requestRef: messageId, requester: { serverId: 'home', accountId }, persona: { serverId: 'home', sessionId },
      origin: { kind: 'session', session: { serverId: 'home', sessionId }, messageId },
    });
    let cause = causedBy('message-1');

    const open = async () => {
      const service = createBrowserAutomationDaemonService({ adapter: page.adapter });
      const routes = createBrowserAutomationRoutes({ service });
      const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        runtimeActionExecute: args => routes.dispatch(args.actionId, args.input, args.context),
        readActionsSettings: () => settings,
        isApprovalExecutionOriginCurrent: async () => true,
        approvalsCreate: ({ request, serverId, prepareNewRequest }) => createApprovalRequestArtifact({
          request, serverId, accountId: 'requester', read, prepareNewRequest,
          newId: () => { throw new Error('Expected captured request identity'); },
          create: async (id, header, body) => {
            const incumbent = records.get(id);
            if (incumbent) return incumbent;
            const artifact = { header, body, access: 'owner' as const };
            records.set(id, artifact);
            return artifact;
          },
        }),
        approvalsGet: async ({ artifactId }) => {
          const artifact = await read(artifactId);
          const opened = artifact && approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body);
          return opened?.family === 'built_in' ? opened.request : null;
        },
        approvalsUpdate: async ({ artifactId, request }) => {
          records.set(artifactId, { header: buildApprovalRequestArtifactHeaderV1(request, { legacyServerId: 'home' }),
            body: JSON.stringify(request), access: 'owner' });
          return { ok: true };
        },
      }));
      const daemon = await createSessionDaemonAuthorityFixture({ sessionId, execute: (operation, signal) =>
        executor.execute(operation.actionId, operation.input, {
          surface: operation.surface, authority: 'account_automation', serverId: 'home', runtimeAccountId: 'requester',
          defaultSessionId: sessionId, defaultSessionMachineId: 'machine', actionCaller: witness.agentStartCaller,
          actionRequestId: operation.requestId, signal, actionRequestAttributionV1: cause,
          sessionInputSource: { sourceSessionId: sessionId, sourceTurnId: operation.witness.turnId,
            ...readTurnSourceInput(operation.witness), via: 'action' },
          ...(operation.executionRun ? { runtimeRunId: operation.executionRun.runId,
            runtimeRunOccurrenceId: operation.executionRun.occurrenceId } : {}),
        }) });
      const sessionExecutor = createSessionAccountActionExecutor({ base: { execute: async () => {
        throw new Error('Expected the Browser action to reach the daemon');
      } }, client: { sessionId, getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://identity.test' }),
        rpcHandlerManager: { invokeLocal: async () => null, registerHandler() {} }, updateMetadata() {},
        getActiveTurnAdmissionWitness: () => witness,
        ...(run ? { getSessionActionConfirmationBinding: () => ({ run, turnId: witness.turnId, isCurrent: () => true,
          lifetimeSignal: new AbortController().signal }) } : {}),
      } });
      const bridge = createActionToolExecutorBridge({ surface: 'agent', executor: sessionExecutor });
      const mcp = new McpServer({ name: 'reviewed-order', version: '1' });
      registerHappierMcpBuiltInTools(mcp, {
        surface: 'agent', sessionId, sessionMachineId: 'machine', actionsSettings: settings,
        deps: { ...bridge, changeTitle: async () => ({ success: true }),
          resolveActionOptions: args => bridge.resolveActionOptions(args, sessionId) },
      });
      const client = new Client({ name: 'reviewed-order', version: '1' });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
      return {
        client,
        decide: (artifactId: string, decision: 'approve' | 'reject') => executor.execute('approval.request.decide',
          { artifactId, decision }, { authority: 'present_user', surface: 'ui', serverId: 'home', runtimeAccountId: 'requester' }),
        close: async () => { await client.close(); await mcp.close(); await daemon.close(); service.dispose(); },
      };
    };
    const input = {
      v: 1, browserSessionId: sessionId, viewId: page.viewId, automationRequestId: 'place-order',
      navigationGeneration: page.readGeneration(), requestedBy: 'agent', actionKind: 'click',
      requesterRef: { kind: 'account', id: 'requester' }, timeoutMs: 2000,
      payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'nora@example.test' } } },
    };
    let connection = await open();
    const ask = async (browserInput = input) => {
      const result = await connection.client.callTool({ name: 'action_execute', arguments: { actionId, input: browserInput } });
      const block = 'content' in result && Array.isArray(result.content) ? result.content[0] : null;
      if (block?.type !== 'text') throw new Error('Expected the Action result');
      const value: unknown = JSON.parse(block.text);
      return { isError: result.isError, value };
    };
    const readCard = ({ value }: Awaited<ReturnType<typeof ask>>): string => {
      if (value && typeof value === 'object' && 'artifactId' in value && typeof value.artifactId === 'string') {
        return value.artifactId;
      }
      throw new Error('Expected the persisted Approval card');
    };
    const pending = { isError: false, value: { kind: 'approval_request_created', artifactId: expect.any(String), actionId } };
    try {
      const [first, repeat] = await Promise.all([ask(), ask()]);
      expect(first).toMatchObject(pending);
      expect(repeat).toMatchObject(pending);
      const openCards = [readCard(first), readCard(repeat)];
      const artifact = records.get(openCards[0])!;
      expect(approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body)).toMatchObject({ request: {
        status: 'open', actionArgs: { automationRequestId: input.automationRequestId,
          payload: { reviewedClick: { locator: '#send', ...review } } },
      } });
      // Follow each receipt as a person would. Before the fix each Yes submitted an order.
      for (const artifactId of new Set(openCards)) {
        await expect(connection.decide(artifactId, 'approve')).resolves.toMatchObject({ ok: true });
      }
      expect(orders).toEqual(['Order 1 received']);
      expect(openCards[1]).toBe(openCards[0]);
      const settled = records.get(openCards[0])!;
      const original = approvalArtifactBodyMatchesHeaderV1(settled.header, settled.body);
      if (original?.family !== 'built_in' || !original.request.execution?.ok) throw new Error('Expected the recorded order result');
      const outcome = { isError: false, value: original.request.execution.result };
      expect(await ask()).toEqual(outcome);
      if (caller === 'session') {
        const form = document.querySelector('form')!;
        form.remove();
        await connection.close();
        witness.turnId = 'retry-after-restart';
        witness.inputId = 'retry-after-restart-input';
        witness.sourceInputId = witness.inputId;
        cause = causedBy('message-after-restart');
        connection = await open();
        expect(await ask()).toEqual(outcome);
        document.body.prepend(form);
      }

      const next = { ...input, automationRequestId: 'cancel-order' };
      const rejected = await ask(next);
      expect(rejected).toMatchObject(pending);
      const rejectedCard = readCard(rejected);
      expect(rejectedCard).not.toBe(openCards[0]);
      witness.turnId = 'next-message-turn';
      witness.inputId = witness.sourceInputId = 'next-message-input';
      cause = causedBy('next-message');
      expect(readCard(await ask(next))).toBe(rejectedCard);
      cause = causedBy('someone-elses-message', 'another-person');
      expect(await ask(next)).toMatchObject({ isError: true, value: { errorCode: 'approval_requester_unavailable' } });
      cause = causedBy('last-message');
      await expect(connection.decide(rejectedCard, 'reject')).resolves.toMatchObject({ ok: true });
      expect(await ask(next)).toMatchObject({ isError: true, value: { errorCode: 'approval_rejected' } });

      const changed = await ask({ ...next, timeoutMs: 3000 });
      expect(changed).toMatchObject(pending);
      expect(readCard(changed)).not.toBe(rejectedCard);
      expect(records.size).toBe(3);
      expect(orders).toEqual(['Order 1 received']);
    } finally { await connection.close(); }
  });

  it.each(['edited', 'held', 'unchanged', 'confirmed'] as const)('uses the ordinary Agent approval when the draft is %s', async mode => {
    const sent: string[] = [];
    const { page, execute } = await draftPage(() => {
      sent.push(document.querySelector<HTMLInputElement>('#subject')!.value);
      document.body.innerHTML = '<p role="status">Message sent</p>';
    });
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    await execute('setValue', { locator: '#subject', value: 'Original subject' });
    const view = { browserSessionId: page.browserSessionId, viewId: page.viewId };
    const service = createBrowserAutomationDaemonService({ adapter: page.adapter });
    const routes = createBrowserAutomationRoutes({ service });
    const records = new Map<string, ApprovalRequest>();
    const executor = createActionExecutor(createActionExecutorBoundaryFixture({
      runtimeActionExecute: args => routes.dispatch(args.actionId, args.input, args.context),
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'browser.automation.click': { approvalRequiredSurfaces: ['agent'] },
      } }),
      isApprovalExecutionOriginCurrent: async () => true,
      approvalsCreate: async ({ request }) => {
        const artifactId = `approval-${records.size + 1}`;
        records.set(artifactId, request);
        return { artifactId };
      },
      approvalsGet: async ({ artifactId }) => records.get(artifactId) ?? null,
      approvalsUpdate: async ({ artifactId, request }) => { records.set(artifactId, request); return { ok: true }; },
    }));
    const dialogResponse = { kind: 'confirm', message: 'Send this message?', accept: true } as const;
    const sends = mode === 'unchanged' || mode === 'confirmed';
    const ask = (index: number) => executor.execute('browser.automation.click', {
      v: 1, ...view, automationRequestId: `send-${index}`, navigationGeneration: page.readGeneration(),
      requestedBy: 'agent', requesterRef: { kind: 'account', id: 'requester' }, actionKind: 'click',
      payload: { reviewedClick: { locator: '#send', field: { locator: '#to', value: 'nora@example.test' } } },
      ...(mode === 'confirmed' ? { dialogResponse } : {}),
      timeoutMs: 2000,
    }, { surface: 'agent', authority: 'account_automation', serverId: 'home', defaultSessionId: view.browserSessionId,
      defaultSessionMachineId: 'machine', actionRequestId: `send-${index}`, actionCaller: { kind: 'host' } });
    const person = { authority: 'present_user' } as const;
    const approve = (index: number) => executor.execute('approval.request.decide', { artifactId: `approval-${index}`, decision: 'approve' },
      { ...person, surface: 'ui' });
    try {
      expect(await ask(1)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(records.get('approval-1')?.preview).toMatchObject({ actionArgs: { payload: { reviewedClick: {
        form: { fields: expect.arrayContaining([{ label: 'Subject', value: 'Original subject' }]) },
      } } } });
      if (mode === 'confirmed') {
        expect(records.get('approval-1')?.actionArgs).toMatchObject({ dialogResponse });
        expect(sent).toEqual([]);
      }
      await service.recordHumanInput({ ...view, ...person });
      if (mode === 'edited') document.querySelector<HTMLInputElement>('#subject')!.value = 'Edited subject';
      if (mode !== 'held') expect(await service.handBack({ ...view, ...person })).toEqual({ ok: true });
      await approve(1);
      expect(sent).toEqual(sends ? ['Original subject'] : []);
      expect(records.get('approval-1')).toMatchObject(sends
        ? { status: 'executed', execution: { ok: true } }
        : { status: 'failed', execution: { ok: false, errorCode: mode === 'held' ? 'human_interrupted' : 'reviewed_form_changed' } });
      expect(records.size).toBe(1);
      if (mode === 'edited') {
        expect(await ask(2)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        await approve(2);
        expect(sent).toEqual(['Edited subject']);
      }
    } finally { service.dispose(); }
  });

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

  describe('a step that is to stop where it would send a form', () => {
    const step = async (actionKind: 'tap' | 'press', payload: Record<string, unknown>, html = DRAFT) => {
      let sent = 0;
      const { execute } = await draftPage(() => {});
      document.body.innerHTML = `${html}<button id="more" type="button"><b>More</b></button>`;
      let used = 0;
      document.querySelector('#more')!.addEventListener('click', () => { used += 1; });
      document.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); sent += 1; });
      document.querySelector<HTMLInputElement>('input[type="email"]')?.setAttribute('value', 'nora@example.test');
      const result = await execute(actionKind, { ...payload, reviewForm: true });
      return { result, execute, sent: () => sent, used: () => used };
    };
    const search = '<form action="https://mail.example.test/find"><label>Search <input id="query"></label></form>';

    it.each([
      ['a tap on the button', 'tap', { locator: '#send' }, DRAFT, '#send'],
      ['a tap on what the button holds', 'tap', { locator: '#label' }, DRAFT.replace('>Send<', '><span id="label">Send</span><'), '#send'],
      ['a picture that sends', 'tap', { locator: '#send' }, DRAFT.replace('<button id="send">Send</button>', '<input id="send" type="image" alt="Send">'), '#send'],
      ['Enter in a field', 'press', { key: 'Enter', locator: '#subject' }, DRAFT, '#send'],
      ['Enter on the button', 'press', { key: 'Enter', locator: '#send' }, DRAFT, '#send'],
      ['Space on the button', 'press', { key: ' ', locator: '#send' }, DRAFT, '#send'],
      ['Enter where the button is hidden', 'press', { key: 'Enter', locator: '#subject' }, DRAFT.replace('id="send"', 'id="send" hidden'), '#subject'],
      ['Enter in a form without a button', 'press', { key: 'Enter', locator: '#query' }, search, '#query'],
    ] as const)('reads the form for %s, and the approved review sends it', async (_name, kind, payload, html, locator) => {
      const { result, execute, sent } = await step(kind, payload, html);
      expect(result).toMatchObject({ status: 'failed', errorCode: 'policy_denied', interactionResult: { kind: 'form', locator } });
      expect(sent()).toBe(0);
      const form = result.interactionResult?.kind === 'form' ? result.interactionResult.form : null;
      expect(form?.control).toBe(html === search ? 'Search' : 'Send');
      await expect(execute('click', { reviewedClick: { locator, form } }, 50)).resolves.toMatchObject({ status: 'succeeded' });
      expect(sent()).toBe(1);
    });

    it.each([
      ['another button', 'tap', { locator: '#more' }],
      ['the send button with the right mouse button', 'tap', { locator: '#send', button: 'right' }],
      ['another key', 'press', { key: 'Tab', locator: '#subject' }],
      ['Enter in a text of several lines', 'press', { key: 'Enter', locator: 'textarea' }],
      ['Enter on another button', 'press', { key: 'Enter', locator: '#more' }],
    ] as const)('just does %s', async (_name, kind, payload) => {
      const { result, used } = await step(kind, payload);
      expect(result).toMatchObject({ status: 'succeeded' });
      expect(result.interactionResult).toBeUndefined();
      expect(used()).toBe(payload.locator === '#more' ? 1 : 0);
    });

    it.each([
      ['the first click', 'click', 1],
      ['hovering', 'mouseenter', 0],
    ] as const)('reads the form when %s puts the send button under the pointer', async (_name, reveals, used) => {
      const { execute } = await draftPage(() => {});
      let sent = 0;
      let clicks = 0;
      document.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); sent += 1; });
      const send = document.querySelector('#send')!;
      const next = document.createElement('button');
      next.id = 'next';
      next.type = 'button';
      send.replaceWith(next);
      next.addEventListener('click', () => { clicks += 1; });
      next.addEventListener(reveals, () => { next.replaceWith(send); });
      const result = await execute('tap', { locator: '#next', clickCount: 2, reviewForm: true });
      expect(sent).toBe(0);
      expect(clicks).toBe(used);
      expect(result).toMatchObject({ status: 'failed', errorCode: 'policy_denied', interactionResult: { kind: 'form', locator: '#send' } });
    });

    it('sends as before when nobody asked it to stop', async () => {
      const { execute, sent } = await step('tap', { locator: '#more' });
      await expect(execute('tap', { locator: '#send' })).resolves.toMatchObject({ status: 'succeeded' });
      expect(sent()).toBe(1);
    });
  });

  it('requires a new review after only the destination query changes', async () => {
    const sentTo: (string | null)[] = [];
    const { execute, inspect, send } = await draftPage(event => {
      if (!(event.currentTarget instanceof HTMLFormElement)) throw new Error('Expected the submitted form');
      sentTo.push(new URL(event.currentTarget.action).searchParams.get('queue'));
      event.currentTarget.outerHTML = '<p role="status">Message sent</p>';
    });
    const form = document.querySelector<HTMLFormElement>('form')!;
    form.setAttribute('action', 'https://mail.example.test/send?queue=drafts');
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    const original = await inspect();
    form.setAttribute('action', 'https://mail.example.test/send?queue=outgoing');
    await expect(send(original.form, undefined, original.formReviewId)).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
    expect(sentTo).toEqual([]);

    const fresh = await inspect();
    expect(fresh.form).toEqual(original.form);
    expect(JSON.stringify(fresh)).not.toContain('queue');
    await expect(send(original.form, undefined, original.formReviewId)).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
    form.querySelector<HTMLInputElement>('input[type="hidden"]')!.value = 'updated-token';
    await expect(send(fresh.form, undefined, fresh.formReviewId)).resolves.toMatchObject({ status: 'succeeded', interactionResult: { outcome: 'accepted' } });
    expect(sentTo).toEqual(['outgoing']);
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

  it.each([undefined, 0, 200, 422].flatMap(status => [
    { status, html: '<h1>Thank you</h1>', shown: 'the form gone' },
    { status, html: `${DRAFT.replace('hunter2', '')}<p role="status">Thank you</p>`, shown: 'an empty form and a notice' },
  ]))('reports replacement document status $status with $shown without sending again', async ({ status, html }) => {
    const original = Object.getOwnPropertyDescriptor(performance, 'getEntriesByType');
    Object.defineProperty(performance, 'getEntriesByType', {
      configurable: true, value: () => [status === undefined ? {} : { responseStatus: status }],
    });
    try {
      let submissions = 0;
      const { execute, read, send } = await draftPage(() => {
        submissions += 1;
        openedPage(html);
      });
      await execute('setValue', { locator: '#to', value: 'nora@example.test' });
      await expect(send(await read(), 600)).resolves.toMatchObject({ status: 'succeeded',
        interactionResult: { kind: 'submission', outcome: status === 200 ? 'accepted' : 'unconfirmed', messages: ['Thank you'] },
      });
      expect(submissions).toBe(1);
    } finally {
      if (original) Object.defineProperty(performance, 'getEntriesByType', original);
      else Reflect.deleteProperty(performance, 'getEntriesByType');
    }
  });

  const show = (html: string) => { document.body.innerHTML = html; };
  const FAILED = '<p role="alert">Something went wrong</p>';
  it.each([
    ['the page only empties the form', emptyDraft, 'unconfirmed', [], true],
    ['the page empties the form before a late receipt', () => {
      emptyDraft();
      setTimeout(() => document.body.insertAdjacentHTML('beforeend', '<p role="status">Message sent</p>'), 150);
    }, 'accepted', ['Message sent']],
    ['an alert replaces the form', () => show(FAILED), 'unconfirmed', ['Something went wrong']],
    ['the page empties the form beside an alert', () => {
      emptyDraft();
      document.body.insertAdjacentHTML('beforeend', FAILED);
    }, 'unconfirmed', ['Something went wrong'], true],
    ['a sending view replaces the form before an alert', () => {
      show('<h1>Sending</h1>');
      setTimeout(() => show(FAILED), 150);
    }, 'unconfirmed', ['Something went wrong']],
    ['a sending view replaces the form before a notice', () => {
      show('<h1>Sending</h1>');
      setTimeout(() => show('<p role="status">Message sent</p>'), 150);
    }, 'accepted', ['Message sent']],
    ['the form goes away without a word', () => show('<h1>Inbox</h1>'), 'unconfirmed', ['Inbox']],
    ['another page opens with an alert', () => { openedPage(FAILED); }, 'unconfirmed', ['Something went wrong']],
  ] as const)('reports what the page showed when %s', async (_case, respond, outcome, messages, formEmptied) => {
    const { execute, read, send } = await draftPage(respond);
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    const result = await send(await read(), 600);
    expect(result).toMatchObject({ status: 'succeeded',
      interactionResult: { kind: 'submission', outcome, messages } });
    expect(result.resultSummary.formEmptied).toBe(formEmptied);
  });
});
