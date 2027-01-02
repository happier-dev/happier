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
afterEach(() => {
  pages.splice(0).forEach(page => page.dispose());
  document.body.innerHTML = '';
  Reflect.deleteProperty(globalThis, 'happierFormProposals'); // Another document starts without it.
});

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

  describe('an ordinary tap or key of an Agent that turns out to send a form', () => {
    const click = 'browser.automation.click';
    const ask = { approvalRequiredSurfaces: ['agent'] };
    const always = { v: 1, actions: { 'browser.automation.tap': ask, 'browser.automation.press': ask, [click]: ask } };
    const askForReads = { ...always, actions: { ...always.actions, 'browser.automation.queryElements': ask } };
    const tapsOnly = { v: 1, actions: { 'browser.automation.tap': ask }, approvalWaivedSurfaces: { [click]: ['agent'] } };
    const askThePerson = { v: 1, actions: { 'browser.automation.tap': { approvalRequiredSurfaces: ['cli'] } } };
    const requested = { ok: true, result: { kind: 'approval_request_created' } };
    const never = { v: 1, actions: {}, approvalWaivedSurfaces: {
      'browser.automation.tap': ['agent'], 'browser.automation.press': ['agent'], [click]: ['agent'],
    } };

    /** The Machine's own Action executor over the live page, with the person's saved answers. */
    async function agentPage(settings: unknown, authority: 'account_automation' | 'present_user' = 'account_automation',
      surface: 'agent' | 'ui' | 'cli' = authority === 'present_user' ? 'ui' : 'agent') {
      const sent: string[] = [];
      const { page } = await draftPage(() => { sent.push(document.querySelector<HTMLInputElement>('#to')!.value); });
      document.querySelector<HTMLInputElement>('#to')!.value = 'nora@example.test';
      const view = { browserSessionId: page.browserSessionId, viewId: page.viewId };
      const service = createBrowserAutomationDaemonService({ adapter: page.adapter });
      const routes = createBrowserAutomationRoutes({ service });
      const records = new Map<string, ApprovalRequest>();
      const executor = createActionExecutor(createActionExecutorBoundaryFixture({
        runtimeActionExecute: args => routes.dispatch(args.actionId, args.input, args.context),
        readActionsSettings: () => ActionsSettingsV1Schema.parse(settings),
        isApprovalExecutionOriginCurrent: async () => true,
        approvalsCreate: async ({ request, prepareNewRequest }) => {
          const artifactId = `approval-${records.size + 1}`;
          const prepared = await prepareNewRequest?.(artifactId) ?? request;
          records.set(artifactId, prepared);
          return { artifactId, request: prepared };
        },
        approvalsGet: async ({ artifactId }) => records.get(artifactId) ?? null,
        approvalsUpdate: async ({ artifactId, request }) => { records.set(artifactId, request); return { ok: true }; },
      }));
      let order = 0;
      const act = (actionKind: 'tap' | 'press' | 'click' | 'type' | 'setValue' | 'select', payload: Record<string, unknown>, more: Record<string, unknown> = {}) => {
        const automationRequestId = `step-${++order}`;
        return executor.execute(`browser.automation.${actionKind}`, {
          v: 1, ...view, automationRequestId, navigationGeneration: page.readGeneration(),
          requestedBy: authority === 'present_user' ? 'user' : 'agent',
          requesterRef: { kind: 'account', id: 'requester' }, actionKind, payload, timeoutMs: 300, ...more,
        }, { surface, authority, serverId: 'home', defaultSessionId: view.browserSessionId,
          defaultSessionMachineId: 'machine', actionRequestId: automationRequestId, actionCaller: authority === 'present_user'
            ? { kind: 'host' } : { kind: 'session', sessionId: view.browserSessionId, starterDepth: 0, turnDepth: 0 } });
      };
      return { sent, records, act, service, view,
        send: (locator: string) => act('click', { reviewedClick: { locator, field: { locator: '#to', value: 'nora@example.test' } } }),
        approve: (index = records.size) => executor.execute('approval.request.decide', { artifactId: `approval-${index}`, decision: 'approve' },
          { authority: 'present_user', surface: 'ui' }),
        dispose: () => service.dispose() };
    }

    /** The first click on Next puts Send in its place. */
    function hideSendBehindNext() {
      const send = document.querySelector('#send')!;
      const next = document.createElement('button');
      next.id = 'next';
      next.type = 'button';
      let clicks = 0;
      next.addEventListener('click', () => { clicks += 1; next.replaceWith(send); });
      send.replaceWith(next);
      return () => clicks;
    }
    function nextPoint() {
      const rect = document.querySelector('#next')!.getClientRects()[0];
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    const stopped = { ok: false, errorCode: 'policy_denied', details: { interactionResult: { kind: 'form', locator: '#send',
      form: { control: 'Send', fields: expect.arrayContaining([{ label: 'To', value: null }]) } } } };
    /** The payload the stopped step tells the Agent to use, exactly as written. */
    const offered = (result: unknown): Record<string, unknown> => {
      const { error } = result as { error: string };
      return JSON.parse(error.slice(error.indexOf('{')));
    };

    it('refuses swapped submission names on approval and sends the reviewed recipient after correction', async () => {
      const { records, send, approve, dispose } = await agentPage(always);
      try {
        const form = document.querySelector('form')!;
        const to = document.querySelector<HTMLInputElement>('#to')!;
        const reply = document.querySelector<HTMLInputElement>('#subject')!;
        document.querySelector('label[for="subject"]')!.textContent = 'Reply to';
        reply.name = 'reply';
        reply.value = 'reply@example.test';
        const received: Array<{ to: FormDataEntryValue | null; reply: FormDataEntryValue | null; token: FormDataEntryValue | null }> = [];
        form.addEventListener('submit', () => {
          const data = new FormData(form);
          received.push({ to: data.get('to'), reply: data.get('reply'), token: data.get('token') });
          form.outerHTML = '<p role="status">Message sent</p>';
        });

        expect(await send('#send')).toMatchObject(requested);
        to.name = 'reply';
        reply.name = 'to';
        await approve();
        expect(records.get('approval-1')).toMatchObject({ status: 'failed', execution: { errorCode: 'reviewed_form_changed' } });
        expect(received).toEqual([]);

        to.name = 'to';
        reply.name = 'reply';
        expect(await send('#send')).toMatchObject(requested);
        form.querySelector<HTMLInputElement>('input[type="hidden"]')!.value = 'rotated';
        await approve();
        expect(records.get('approval-2')).toMatchObject({ status: 'executed' });
        expect(received).toEqual([{ to: 'nora@example.test', reply: 'reply@example.test', token: 'rotated' }]);
      } finally { dispose(); }
    });

    it('stops an approved double click before the form its first click uncovered, and the form gets its own question', async () => {
      const { sent, records, act, send, approve, dispose } = await agentPage(always);
      const clicks = hideSendBehindNext();
      try {
        expect(await act('tap', { ...nextPoint(), clickCount: 2 })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        await approve();
        expect(clicks()).toBe(1);
        expect(sent).toEqual([]);
        expect(records.get('approval-1')).toMatchObject({ status: 'failed', execution: stopped });

        expect(await send('#send')).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
        expect(sent).toEqual([]);
        await approve();
        expect(sent).toEqual(['nora@example.test']);
        expect(records.size).toBe(2);
      } finally { dispose(); }
    });

    it.each([
      ['tap', { locator: '#next' }],
      ['press', { locator: '#next', key: 'Enter' }],
    ] as const)('stops an approved %s at a form that took the place of what the question named', async (kind, payload) => {
      const { sent, records, act, approve, dispose } = await agentPage(always);
      hideSendBehindNext();
      try {
        await act(kind, payload);
        const next = document.querySelector('#next')!;
        document.querySelector('form')!.insertAdjacentHTML('beforeend', '<button id="next">Send</button>');
        next.remove();
        await approve();
        expect(sent).toEqual([]);
        expect(records.get('approval-1')).toMatchObject({ status: 'failed', execution: { errorCode: 'policy_denied' } });
      } finally { dispose(); }
    });

    it.each([
      ['tap', { locator: '#send' }],
      ['press', { locator: '#to', key: 'Enter' }],
    ] as const)('asks once, about the form, when a %s would send it right away', async (kind, payload) => {
      const { sent, records, act, send, approve, dispose } = await agentPage(always);
      try {
        expect(await act(kind, payload)).toMatchObject(stopped);
        expect(records.size).toBe(0);
        await send('#send');
        await approve();
        expect(sent).toEqual(['nora@example.test']);
        expect(records.size).toBe(1);
      } finally { dispose(); }
    });

    describe('on a page that sends its form as soon as a field changes', () => {
      const edits = ['type', 'setValue', 'select'] as const;
      const asked = { ...always, actions: { ...always.actions,
        'browser.automation.type': ask, 'browser.automation.setValue': ask, 'browser.automation.select': ask } };
      const neverAsked = { ...never, approvalWaivedSurfaces: { ...never.approvalWaivedSurfaces,
        'browser.automation.type': ['agent'], 'browser.automation.setValue': ['agent'], 'browser.automation.select': ['agent'] } };
      const payloads = { type: { locator: '#subject', text: 'x' }, setValue: { locator: '#to', value: 'ada@example.test' }, select: { locator: '#plan', value: 'team' } };
      const addPlan = () => document.querySelector('form')!.insertAdjacentHTML('beforeend', '<select id="plan" name="plan"><option value="one">One</option><option value="team">Team</option></select>');
      const readFields = () => [document.querySelector<HTMLInputElement>('#to')!.value, document.querySelector<HTMLInputElement>('#subject')!.value, document.querySelector<HTMLSelectElement>('#plan')!.value];
      const sendOnChange = (locator: string) => document.querySelector(locator)!.addEventListener('input', () => document.querySelector('form')!.requestSubmit());

      it.each(edits)('keeps what an approved %s entered and sends the form only after its own yes', async kind => {
        const { sent, records, act, approve, dispose } = await agentPage(asked);
        addPlan();
        const before = readFields();
        sendOnChange(payloads[kind].locator);
        try {
          expect(await act(kind, payloads[kind])).toMatchObject(requested);
          await approve();
          const entered = readFields();
          expect(entered).not.toEqual(before);
          expect(sent).toEqual([]);
          const execution = records.get('approval-1')?.execution;
          expect(execution).toMatchObject({ ok: false, errorCode: 'policy_denied' });
          expect(JSON.stringify(execution)).toContain('do not enter it again');
          expect(await act('click', offered(execution))).toMatchObject(requested);
          expect(sent).toEqual([]);
          await approve(2);
          expect(sent).toHaveLength(1);
          expect(readFields()).toEqual(entered);
        } finally { dispose(); }
      });

      it.each(edits)('asks nothing more about an approved %s that sends no form', async kind => {
        const { sent, records, act, approve, dispose } = await agentPage(asked);
        addPlan();
        try {
          await act(kind, payloads[kind]);
          await approve();
          expect(records.get('approval-1')).toMatchObject({ status: 'executed' });
          expect([sent, records.size]).toEqual([[], 1]);
        } finally { dispose(); }
      });

      it.each(edits)('does not stop a %s nobody wants to be asked about', async kind => {
        const { sent, records, act, dispose } = await agentPage(neverAsked);
        addPlan();
        sendOnChange(payloads[kind].locator);
        try {
          expect(await act(kind, payloads[kind])).toMatchObject({ ok: true, result: { status: 'succeeded' } });
          expect([sent.length, records.size]).toEqual([1, 0]);
        } finally { dispose(); }
      });
    });

    it('still asks about a step that also answers a page dialog', async () => {
      const { records, act, approve, dispose } = await agentPage(always);
      document.body.insertAdjacentHTML('beforeend', '<button id="delete" type="button">Delete</button>');
      let deleted = 0;
      document.querySelector('#delete')!.addEventListener('click', () => { deleted += 1; });
      const dialogResponse = { kind: 'confirm', message: 'Delete it?', accept: true } as const;
      try {
        expect(await act('tap', { locator: '#delete' }, { dialogResponse })).toMatchObject(requested);
        expect(records.get('approval-1')?.actionArgs).toMatchObject({ dialogResponse });
        await approve();
        expect(deleted).toBe(1);
      } finally { dispose(); }
    });

    it.each([
      ['asks about the form', always, 1],
      ['sends it where only taps are asked about', tapsOnly, 0],
    ] as const)('offers a call that %s, for a form with nothing filled in', async (_name, settings, questions) => {
      const { records, act, approve, dispose } = await agentPage(settings);
      let left = 0;
      document.body.innerHTML = '<form action="https://mail.example.test/logout"><button id="leave">Log out</button></form>';
      document.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); left += 1; });
      try {
        const result = await act('tap', { locator: '#leave' });
        expect(result).toMatchObject({ ok: false, errorCode: 'policy_denied' });
        const next = await act('click', offered(result));
        expect(records.size).toBe(questions);
        if (questions) {
          expect(next).toMatchObject(requested);
          expect(left).toBe(0);
          await approve();
        }
        expect(left).toBe(1);
      } finally { dispose(); }
    });

    it.each([
      ['another form', '<form id="other" action="https://mail.example.test/find"><button id="find" name="find" value="1">Find</button></form>'],
      ['another button of the form', '<button id="find" form="draft" name="draft" value="1">Save</button>'],
    ] as const)('keeps a waiting yes while an Agent taps %s', async (_name, html) => {
      const { sent, records, act, send, approve, dispose } = await agentPage(always);
      document.querySelector('form')!.id = 'draft';
      document.body.insertAdjacentHTML('beforeend', html);
      try {
        expect(await send('#send')).toMatchObject(requested);
        expect(await act('tap', { locator: '#find' })).toMatchObject({ ok: false, errorCode: 'policy_denied' });
        await approve(1);
        expect(sent).toEqual(['nora@example.test']);
        expect(records.get('approval-1')).toMatchObject({ status: 'executed' });
      } finally { dispose(); }
    });

    it('sends on the person’s own yes to their own step', async () => {
      const { sent, records, act, approve, dispose } = await agentPage(askThePerson, 'present_user', 'cli');
      try {
        expect(await act('tap', { locator: '#send' })).toMatchObject(requested);
        await approve();
        expect(sent).toEqual(['nora@example.test']);
        expect(records.get('approval-1')).toMatchObject({ status: 'executed' });
      } finally { dispose(); }
    });

    it('tells the Agent which form stopped it and only the person what is in it', async () => {
      const { records, act, approve, dispose } = await agentPage(askForReads);
      try {
        const result = await act('tap', { locator: '#send' });
        expect(result).toMatchObject(stopped);
        expect(JSON.stringify(result)).not.toContain('nora@example.test');
        await act('click', offered(result));
        expect(records.get('approval-1')?.preview).toMatchObject({ actionArgs: { payload: { reviewedClick: {
          form: { fields: expect.arrayContaining([{ label: 'To', value: 'nora@example.test' }]) },
        } } } });
        hideSendBehindNext();
        await act('tap', { ...nextPoint(), clickCount: 2 });
        await approve();
        expect(records.get('approval-2')).toMatchObject({ status: 'failed', execution: stopped });
        expect(JSON.stringify(records.get('approval-2'))).not.toContain('nora@example.test');
      } finally { dispose(); }
    });

    it('doesn’t read the form out while the person has the page', async () => {
      const { records, act, service, view, dispose } = await agentPage(always);
      try {
        await service.recordHumanInput({ ...view, authority: 'present_user' });
        const result = await act('tap', { locator: '#send' });
        expect(result).toMatchObject({ ok: false, errorCode: 'human_interrupted' });
        expect(JSON.stringify(result)).not.toContain('nora@example.test');
        expect(records.size).toBe(0);
      } finally { dispose(); }
    });

    it.each([
      ['an Agent whose person never wants to be asked', never, 'account_automation'],
      ['the person', always, 'present_user'],
    ] as const)('neither asks nor stops %s', async (_name, settings, authority) => {
      const { sent, records, act, dispose } = await agentPage(settings, authority);
      hideSendBehindNext();
      try {
        expect(await act('tap', { ...nextPoint(), clickCount: 2 })).toMatchObject({ ok: true, result: { status: 'succeeded' } });
        expect(sent).toEqual(['nora@example.test']);
        expect(records.size).toBe(0);
      } finally { dispose(); }
    });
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

  it('refuses hidden and ambiguous reviewed submits and accepts a fresh review after replacement', async () => {
    let submitted = 0;
    const { execute } = await draftPage(() => { submitted += 1; });
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    const locator = 'role=button[name="Send"]';
    const query = () => execute('queryElements', { locator, form: true });
    const inspect = async () => {
      const result = await query();
      if (result.interactionResult?.kind !== 'form') throw new Error('Expected the page to read its form');
      return { form: result.interactionResult.form, formReviewId: result.resultSummary.formReviewId };
    };
    const send = (review: Awaited<ReturnType<typeof inspect>>) => execute('click', { reviewedClick: { locator, ...review } }, 50);
    const original = await inspect();
    const button = document.querySelector<HTMLButtonElement>('#send')!;
    const duplicate = button.cloneNode(true) as HTMLButtonElement;
    duplicate.removeAttribute('id');

    button.style.visibility = 'hidden';
    await expect.soft(query()).resolves.toMatchObject({ status: 'failed', errorCode: 'selector_not_found' });
    await expect.soft(send(original)).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
    expect.soft(submitted).toBe(0);
    duplicate.style.visibility = 'hidden';
    button.after(duplicate);
    button.style.visibility = '';
    await expect.soft(query()).resolves.toMatchObject({ status: 'succeeded' });
    duplicate.style.visibility = '';
    await expect.soft(query()).resolves.toMatchObject({ status: 'failed', errorCode: 'selector_ambiguous' });
    await expect.soft(send(original)).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
    expect.soft(submitted).toBe(0);

    const replacement = button.cloneNode(true) as HTMLButtonElement;
    replacement.textContent = 'Send draft';
    button.replaceWith(replacement);
    duplicate.style.visibility = 'hidden';
    await expect.soft(send(original)).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
    expect.soft(submitted).toBe(0);

    replacement.textContent = 'Send';
    await expect(send(await inspect())).resolves.toMatchObject({ status: 'succeeded' });
    expect(submitted).toBe(1);
  });

  it('leaves a value that a label shows out of the name of its field', async () => {
    const { inspect } = await draftPage(() => {});
    document.querySelector('#send')!.insertAdjacentHTML('beforebegin', '<label>Amount <input type="range" value="70"><output>70</output></label>');
    expect((await inspect()).form.fields).toContainEqual({ label: 'Amount', value: '70' });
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
      const rect = next.getClientRects()[0];
      const result = await execute('tap', { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, clickCount: 2, reviewForm: true });
      expect(sent).toBe(0);
      expect(clicks).toBe(used);
      expect(result).toMatchObject({ status: 'failed', errorCode: 'policy_denied', interactionResult: { kind: 'form', locator: '#send' } });
    });

    const steps = '<form method="post" action="https://mail.example.test/find"><label>Name <input id="name" name="name" value="Nora"></label>'
      + '<label>City <input id="city" name="city"></label><button type="button" id="step">Next</button></form>';
    const becomesSend = () => {
      const button = document.querySelector<HTMLButtonElement>('#step')!;
      button.type = 'submit';
      button.textContent = 'Send';
    };
    it.each([
      ['one click', 'tap', { locator: '#step' }, 'click', becomesSend, '#step', 'Send'],
      ['the first of two clicks', 'tap', { locator: '#step', clickCount: 2 }, 'click', becomesSend, '#step', 'Send'],
      ['Enter in a field', 'press', { locator: '#city', key: 'Enter' }, 'keydown', becomesSend, '#step', 'Send'],
      ['a page that sends without a send button', 'tap', { locator: '#step', clickCount: 2 }, 'click',
        () => { document.querySelector('form')!.requestSubmit(); }, '#name', 'Name'],
    ] as const)('holds a form that only turns out to be sent during %s', async (_name, kind, payload, event, handler, locator, control) => {
      const { execute } = await draftPage(() => {});
      document.body.innerHTML = steps;
      let sent = 0;
      let handled = 0;
      document.querySelector('form')!.addEventListener('submit', submit => { submit.preventDefault(); sent += 1; });
      document.querySelector(payload.locator)!.addEventListener(event, () => { handled += 1; handler(); });
      const result = await execute(kind, { ...payload, reviewForm: true });
      expect(sent).toBe(0);
      expect(handled).toBe(1);
      expect(result).toMatchObject({ status: 'failed', errorCode: 'policy_denied', interactionResult: { kind: 'form', locator, form: { control } } });
      const form = result.interactionResult?.kind === 'form' ? result.interactionResult.form : null;
      await expect(execute('click', { reviewedClick: { locator, form } }, 50)).resolves.toMatchObject({ status: 'succeeded' });
      expect(sent).toBe(1);
      // The person's own send is theirs again.
      document.querySelector('form')!.requestSubmit();
      expect(sent).toBe(2);
    });

    it('reviews and sends a form as the page sent it, not with another button of that form', async () => {
      const { execute } = await draftPage(() => {});
      document.body.innerHTML = steps.replace('Next</button>', 'Place order</button><button id="coupon" name="act" value="coupon">Apply coupon</button>');
      const sentWith: unknown[] = [];
      document.querySelector('form')!.addEventListener('submit', submit => { submit.preventDefault(); sentWith.push(submit.submitter); });
      document.querySelector('#step')!.addEventListener('click', () => { document.querySelector('form')!.requestSubmit(); });
      const result = await execute('tap', { locator: '#step', reviewForm: true });
      expect(sentWith).toEqual([]);
      expect(result).toMatchObject({ status: 'failed', interactionResult: { kind: 'form', locator: '#name', form: { control: 'Name' } } });
      const form = result.interactionResult?.kind === 'form' ? result.interactionResult.form : null;
      await expect(execute('click', { reviewedClick: { locator: '#name', form } }, 50)).resolves.toMatchObject({ status: 'succeeded' });
      expect(sentWith).toEqual([null]);
    });

    it.each(['mousePressed', 'mouseReleased'])('lets the page send again after the person stops the step at %s', async phase => {
      const { page } = await draftPage(() => {});
      document.body.innerHTML = steps;
      let sent = 0;
      document.querySelector('form')!.addEventListener('submit', submit => { submit.preventDefault(); sent += 1; });
      document.querySelector('#step')!.addEventListener('click', becomesSend);
      const stop = new AbortController();
      let inputs = 0;
      page.beforeReply(method => {
        if (method === 'Input.dispatchMouseEvent' && (inputs += 1) === (phase === 'mousePressed' ? 2 : 3)) stop.abort();
        return undefined;
      });
      const result = await page.execute({ v: 1, browserSessionId: page.browserSessionId, viewId: page.viewId, automationRequestId: 'stopped',
        requestedBy: 'agent', navigationGeneration: page.readGeneration(), actionKind: 'tap', payload: { locator: '#step', reviewForm: true } }, stop.signal);
      expect(result).toMatchObject({ status: 'canceled' });
      expect(sent).toBe(0);
      page.beforeReply(undefined);
      document.querySelector('form')!.requestSubmit();
      expect(sent).toBe(1);
    });

    it('sends an approved form even where a step that broke off still holds the page', async () => {
      const { page, execute } = await draftPage(() => {});
      document.body.innerHTML = steps;
      let sent = 0;
      document.querySelector('form')!.addEventListener('submit', submit => { submit.preventDefault(); sent += 1; });
      document.querySelector('#step')!.addEventListener('click', becomesSend);
      const first = await execute('tap', { locator: '#step', reviewForm: true });
      const form = first.interactionResult?.kind === 'form' ? first.interactionResult.form : null;
      let pressed = false;
      page.beforeReply(method => {
        if (method === 'Input.dispatchKeyEvent') pressed = true;
        if (pressed && method === 'Page.getFrameTree') throw new Error('The connection ended.');
        return undefined;
      });
      await expect(execute('press', { key: 'Tab', locator: '#city', reviewForm: true })).resolves.toMatchObject({ status: 'failed' });
      page.beforeReply(undefined);
      await expect(execute('click', { reviewedClick: { locator: '#step', form } }, 50)).resolves.toMatchObject({ status: 'succeeded' });
      expect(sent).toBe(1);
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

  it.each([
    ['another option with the same words', '<select name="plan" aria-label="Plan"><option value="monthly">Standard</option><option value="lifetime">Standard</option></select>',
      () => { document.querySelector('select')!.selectedIndex = 1; }, 'lifetime'],
    ['the value of a ticked box', '<label>Extras <input id="extra" name="extra" type="checkbox" value="one" checked></label>',
      () => { document.querySelector('#extra')!.setAttribute('value', 'every'); }, 'every'],
    ['the value of the chosen radio button', '<label>Reply <input id="reply" name="reply" type="radio" value="sender" checked></label>',
      () => { document.querySelector('#reply')!.setAttribute('value', 'everybody'); }, 'everybody'],
    ['the value of the send button', '', () => { document.querySelector('#send')!.setAttribute('value', 'delete'); }, 'delete'],
    ['the method of the form', '', () => { document.querySelector('form')!.setAttribute('method', 'post'); }, 'post'],
    ['the method of the button', '', () => { document.querySelector('#send')!.setAttribute('formmethod', 'post'); }, 'post'],
    ['how files are sent', '<input type="file" aria-label="Files">', () => {
      document.querySelector('form')!.setAttribute('enctype', 'multipart/form-data');
    }, 'multipart', 'post'],
  ] as const)('requires a new review after only %s changes', async (_name, field, change, hidden, method: string = 'get') => {
    let sent = 0;
    const { page, execute, inspect, send } = await draftPage(() => { sent += 1; });
    document.querySelector('form')!.setAttribute('method', method);
    document.querySelector('#send')!.setAttribute('name', 'act');
    document.querySelector('#send')!.insertAdjacentHTML('beforebegin', field);
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    const original = await inspect();
    expect((await inspect()).formReviewId).toBe(original.formReviewId);

    change();
    await expect(send(original.form, 50, original.formReviewId)).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
    expect(sent).toBe(0);
    const fresh = await inspect();
    expect(fresh.form).toEqual(original.form);
    // What differs stays in the page: neither the question nor the record tells it.
    expect(JSON.stringify([fresh, page.timeline])).not.toContain(hidden);
    await expect(send(original.form, 50, original.formReviewId)).resolves.toMatchObject({ status: 'failed', errorCode: 'reviewed_form_changed' });
    await expect(send(fresh.form, 50, fresh.formReviewId)).resolves.toMatchObject({ status: 'succeeded' });
    expect(sent).toBe(1);
  });

  it.each([
    ['where the answer opens', () => { document.querySelector('form')!.setAttribute('target', '_blank'); }],
    ['the value of a choice without a name, which isn’t sent', () => { document.querySelector('#extra')!.setAttribute('value', 'every'); }],
  ] as const)('keeps the yes when only %s changes', async (_name, change) => {
    let sent = 0;
    const { execute, inspect, send } = await draftPage(() => { sent += 1; });
    document.querySelector('#send')!.insertAdjacentHTML('beforebegin', '<label>Extras <input id="extra" type="checkbox" value="one" checked></label>');
    await execute('setValue', { locator: '#to', value: 'nora@example.test' });
    const { form, formReviewId } = await inspect();
    change();
    await expect(send(form, 50, formReviewId)).resolves.toMatchObject({ status: 'succeeded' });
    expect(sent).toBe(1);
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

  it('reports takeover beside a reviewed send already accepted by the page', async () => {
    const sent: string[] = [];
    let takeControl = () => {};
    const { page } = await draftPage(() => {
      sent.push(document.querySelector<HTMLInputElement>('#to')!.value);
      document.body.innerHTML = '<p role="status">Message sent</p>';
      takeControl();
    });
    document.querySelector<HTMLInputElement>('#to')!.value = 'nora@example.test';
    const view = { browserSessionId: page.browserSessionId, viewId: page.viewId };
    const service = createBrowserAutomationDaemonService({ adapter: page.adapter });
    let takeover: ReturnType<typeof service.recordHumanInput> | undefined;
    takeControl = () => { takeover = service.recordHumanInput({ ...view, authority: 'present_user' }); };
    const request = { v: 1, ...view, requestedBy: 'agent', requesterRef: { kind: 'account', id: 'requester' },
      navigationGeneration: page.readGeneration(), timeoutMs: 2000 } as const;
    try {
      const review = await service.execute({
        ...request, automationRequestId: 'review', actionKind: 'queryElements', payload: { locator: '#send', form: true },
      });
      if (review.interactionResult?.kind !== 'form') throw new Error('Expected the page to read its form');
      const result = await service.execute({
        ...request, automationRequestId: 'send', actionKind: 'click',
        payload: { reviewedClick: { locator: '#send', form: review.interactionResult.form, formReviewId: review.resultSummary.formReviewId } },
      });
      expect(result).toMatchObject({
        status: 'succeeded',
        interactionResult: { kind: 'submission', outcome: 'accepted', messages: ['Message sent'] },
      });
      expect(result.resultSummary).toMatchObject({ interruptionCause: 'human_interrupted' });
      expect(service.getTimeline(view).entries.at(-1)).toMatchObject({
        status: 'succeeded', resultSummary: { interruptionCause: 'human_interrupted' },
      });
      expect(await takeover).toEqual({ ok: true, completion: 'stopped' });
      expect(sent).toEqual(['nora@example.test']);
    } finally { service.dispose(); }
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
