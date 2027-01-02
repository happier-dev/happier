import { describe, expect, it } from 'vitest';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';

import { t } from '@/text';
import { readWorkflowActionStep } from './workflowActionStepReading';

/** One check as its Run saved it: the request the step was given and everything the Browser reported back. */
function readCheck(expect: JsonValue, check: JsonValue, locator?: JsonValue) {
  return readWorkflowActionStep({
    execution: { kind: 'action', actionId: 'browser.automation.check', localInputId: 'check-input', actionRequestId: 'request-1', input: {
      v: 1, automationRequestId: 'request-1', browserSessionId: 'session-1', viewId: 'view-1', navigationGeneration: 0,
      requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'checkout' }, actionKind: 'check', timeoutMs: 3500,
      payload: { ...(locator === undefined ? {} : { locator }), expect },
    } },
    result: { v: 1, status: 'succeeded', durationMs: 12, adapterKind: 'chromiumSidecar', fidelity: 'cdp', trustedInput: true,
      navigationGenerationBefore: 0, navigationGenerationAfter: 0, controlEpochBefore: 0, controlEpochAfter: 0,
      diagnostics: {}, resultSummary: {}, check },
  });
}

/** One message a step sent to a Session, with the receipt its Run saved. */
function readSentMessage(reply: 'none' | 'wait', result: JsonValue) {
  return readWorkflowActionStep({ execution: { kind: 'action', actionId: 'session.message.send', localInputId: 'send-input', actionRequestId: 'request-5',
    input: { sessionId: 'session-1', message: 'Check the release', reply } }, result });
}

describe('what a built-in Action step was given and what came of it', () => {
  it('says what a check expected and what the page showed, and keeps everything else technical', () => {
    const reading = readCheck({ kind: 'text', match: 'equals', value: 'Paid' }, { met: false, expected: 'text equals Paid', observed: 'Pending' }, '#total');
    expect(reading).toMatchObject({ check: { met: false, observed: 'Pending', expected: t('workflowSuites.check.textIs', { value: 'Paid' }) },
      result: undefined, inputRows: [] });
    const technical = new Map(reading?.technicalLines.map(line => [line.key, line.value]));
    expect(technical.get('result:durationMs')).toBe('12');
    expect(technical.get('input:browserSessionId')).toBe('session-1');
  });

  it.each([
    [{ kind: 'visible' }, 'no matching element', 'role=button[name="Pay"]', t('workflowSuites.check.namedVisible', { name: 'Pay' }), t('workflowSuites.check.missing')],
    [{ kind: 'hidden' }, 'visible', '#spinner', t('workflowSuites.check.hidden'), t('workflowSuites.check.visible')],
    [{ kind: 'checked', value: true }, 'false', '#terms', t('workflowSuites.check.ticked'), t('workflowSuites.check.notTicked')],
    [{ kind: 'count', value: 2 }, '0', '.row', t('workflowSuites.check.found', { count: 2 }), t('workflowSuites.check.found', { count: 0 })],
    [{ kind: 'url', match: 'contains', value: '/done' }, 'https://shop.test/cart', undefined, t('workflowSuites.check.addressContains', { value: '/done' }), 'https://shop.test/cart'],
  ])('reads both sides of a check for %j in the same words', (expect_, observed, locator, expected, shown) => {
    expect(readCheck(expect_, { met: false, expected: 'raw', observed }, locator)?.check).toEqual({ met: false, expected, observed: shown });
  });

  it.each([
    [{ kind: 'named', name: 'db:reset' }, 'db:reset'],
    [{ kind: 'native', source: { kind: 'native', tool: 'package_script', file: 'package.json', target: 'test' } }, 'package.json#test'],
  ])('names the project script a step ran: %j', (selection, name) => {
    const reading = readWorkflowActionStep({ execution: { kind: 'action', actionId: 'projects.script.run', localInputId: 'script-input', actionRequestId: 'request-3',
      input: { workspace: { serverId: 'home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' }, selection } }, result: undefined });
    expect(reading?.inputRows.find(row => row.key === 'selection')?.text, JSON.stringify(reading)).toBe(name);
  });

  it('names the checkout a step worked in, and keeps its exact address technical', () => {
    const workspace = { serverId: 'home', workspaceId: 'checkout', machineId: 'machine', rootPath: '/repo' };
    const read = (nameCheckout?: () => string) => readWorkflowActionStep({ execution: { kind: 'action', actionId: 'projects.inspect', localInputId: 'inspect-input',
      actionRequestId: 'request-4', input: { workspace } }, result: undefined, nameCheckout });
    expect(read(() => 'shop')?.inputRows.find(row => row.key === 'workspace')?.text).toBe('shop');
    expect(read()?.inputRows.find(row => row.key === 'workspace')?.text).toBe('/repo');
    expect(read()?.technicalLines.some(line => line.value === 'machine')).toBe(true);
  });

  it('names the app a step deployed, and keeps its id technical; without a name the id stays there alone', () => {
    const read = (appName?: string) => readWorkflowActionStep({ execution: { kind: 'action', actionId: 'deployments.deploy', localInputId: 'deploy-input',
      actionRequestId: 'request-6', input: { serverId: 'home', environmentId: 'env-shop', targetLinkId: 'link-shop', expectedRevision: 1 } }, result: undefined, appName });
    expect(read('Shop')?.inputRows).toEqual([{ key: 'environmentId', label: t('workflows.triggers.card.subjectKinds.app.label'), text: 'Shop' }]);
    expect(read()?.inputRows).toEqual([]);
    for (const reading of [read('Shop'), read()]) expect(reading?.technicalLines.find(line => line.key === 'input:environmentId')?.value).toBe('env-shop');
  });

  it.each([
    ['waits after a person’s Stop', 'none', { status: 'held', localId: 'sent-1', code: 'session_input_target_unavailable',
      failureCause: { phase: 'session.message.send', errorClass: 'Error', errorCode: 'held_by_person', httpStatus: null } }, () => t('errors.sessionHeldByPerson')],
    ['waits after its managing Session’s Stop', 'none', { status: 'held', localId: 'sent-1', code: 'session_input_target_unavailable',
      failureCause: { phase: 'session.message.send', errorClass: 'Error', errorCode: 'held_by_manager', httpStatus: null } }, () => t('errors.sessionHeldByManager')],
    ['was handed over', 'none', { status: 'accepted', localId: 'sent-1' }, () => t('workflows.run.messageHandedOver')],
    ['was handed over while its computer was off', 'none', { status: 'accepted', localId: 'sent-1',
      startFailure: { kind: 'launch_error', code: 'machine_offline', message: 'Machine offline' } }, () => t('workflows.run.messageHandedOver')],
  ] as const)('says that the message a step sent %s, and keeps the receipt technical', (_case, reply, result, words) => {
    const reading = readSentMessage(reply, result);
    expect(reading?.result).toBe(words());
    expect(reading?.inputRows.find(row => row.key === 'message')?.text).toBe('Check the release');
    expect(reading?.technicalLines.some(line => line.value === 'sent-1')).toBe(true);
    expect(reading?.technicalLines.some(line => line.value === result.status)).toBe(true);
  });

  it('keeps the reply a step waited for as its result', () => {
    const outcome = { kind: 'answer', text: 'All green' };
    expect(readSentMessage('wait', { status: 'replied', localId: 'sent-1', outcome })?.result).toMatchObject({ status: 'replied', outcome });
  });

  it('leaves a plugin Action to its own contract', () => {
    expect(readWorkflowActionStep({ execution: { kind: 'action', actionId: 'acme.tracker/issues.read', localInputId: 'lookup-input', actionRequestId: 'request-2', input: { id: '7' } }, result: { title: 'Broken' } })).toBeNull();
  });
});
