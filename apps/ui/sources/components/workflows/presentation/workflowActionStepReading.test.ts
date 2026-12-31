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

  it('leaves a plugin Action to its own contract', () => {
    expect(readWorkflowActionStep({ execution: { kind: 'action', actionId: 'acme.tracker/issues.read', localInputId: 'lookup-input', actionRequestId: 'request-2', input: { id: '7' } }, result: { title: 'Broken' } })).toBeNull();
  });
});
