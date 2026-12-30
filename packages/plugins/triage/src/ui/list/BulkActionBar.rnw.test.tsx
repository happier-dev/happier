// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface, List, useListMultiSelectionController } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginUiPresentationHostProviderInternal, type PluginUiPresentationHost } from '../../../../../plugin-ui/src/presentationHost/context.js';
import { TriageBulkActionBar } from './BulkActionBar.js';
import type { TriageBulkSessionsPhaseV1, TriageBulkSettledPhaseV1 } from '../../sessions/bulkEntrySessionsController.js';
import { testkitEntryRef } from '../../corpus/testkit/observations.test-support.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let fixture: PluginUiTestkit | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

// Icons are a genuine host renderer boundary. The selection and bar beneath it remain real.
const iconHost: PluginUiPresentationHost = {
  renderMarkdown: () => null, renderCodeBlock: () => null, renderPopover: () => null,
  renderIcon: ({ name }) => <span data-icon-token={name} />,
};

it('distinguishes Pin from Unpin by glyph in the selection bar', async () => {
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'pin-glyphs', mountNonce: 'pin-glyphs' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        const store = useListMultiSelectionController({ scopeKey: 'entries', rows: 'collection' });
        React.useEffect(() => { store.replaceWith('task'); }, [store]);
        return <PluginUiPresentationHostProviderInternal host={iconHost}>
          <List items={['task']} keyForItem={item => item} accessibilityLabel="Tasks"
            selection={{ multiple: { store } }} renderItem={item => <List.Item title={item} />}
            footer={<TriageBulkActionBar actions={[]} selectedWorkflowSubjects={() => []}
              destinationUnavailableReason={() => null} phase={{ kind: 'idle' }} selectedActionId={null}
              retryable={false} onRun={() => undefined} onRetry={() => undefined} onCancel={() => undefined}
              onDismiss={() => store.exit()} pins={{ busy: false, unavailableReason: null, onRun: () => undefined }} />} />
        </PluginUiPresentationHostProviderInternal>;
      }), surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
    });
  });
  const glyph = (name: string) => document.querySelector(`[aria-label="${name} selected"] [data-icon-token]`)?.getAttribute('data-icon-token');
  expect(glyph('Pin')).toBe('pin');
  expect(glyph('Unpin')).toBe('close');
});

type Result = TriageBulkSettledPhaseV1['results'][number];
const refusedStart = (key: string): Result => ({ unit: { creationKey: key, entries: [{ key, entryRef: testkitEntryRef(), presentation: { label: key } }] }, status: 'settled',
  outcome: { start: { v: 1, type: 'creationFailed', failureCode: 'permission_denied', failureCause: {
    phase: 'rpc.admission.execution', errorClass: 'Error', errorCode: 'RPC_FORBIDDEN', httpStatus: 403 } }, entries: [] } }) as unknown as Result;

async function mountBar(phase: TriageBulkSessionsPhaseV1, keys: string[], options: {
  selected?: boolean; onTryTakeAgain?: () => void; onCancel?: () => void; onDismiss?: () => void;
} = {}): Promise<void> {
  const { selected = true, onTryTakeAgain, onCancel, onDismiss } = options;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'bulk-bar', mountNonce: keys.join('-') },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        const store = useListMultiSelectionController({ scopeKey: 'entries', rows: 'collection' });
        React.useEffect(() => { if (selected) store.setSelectedKeys(keys); }, [store]);
        return <List items={keys} keyForItem={item => item} accessibilityLabel="Tasks"
          selection={{ multiple: { store } }} renderItem={item => <List.Item title={item} />}
          footer={<TriageBulkActionBar actions={[]} selectedWorkflowSubjects={() => []}
            destinationUnavailableReason={() => null} selectedActionId={null}
            phase={phase}
            takeAgain={onTryTakeAgain === undefined ? undefined : { key: keys[0]!, onPress: onTryTakeAgain }}
            retryable={false} onRun={() => undefined} onRetry={() => undefined} onCancel={onCancel ?? (() => undefined)}
            onDismiss={onDismiss ?? (() => store.exit())} pins={{ busy: false, unavailableReason: null, onRun: () => undefined }} />} />;
      }), surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { presentActionFailure: async ({ failure }) => ({ reason: 'Permission denied', nextStep: null, technicalDetails: [
        { key: 'cause', label: 'Cause code', value: failure.failureCause?.errorCode ?? '' }] }) },
    });
  });
}

async function mountSettled(results: readonly Result[], onTryTakeAgain?: () => void): Promise<void> {
  const keys = results.map(result => result.unit.creationKey);
  await mountBar({ kind: 'settled', results, selectionKeys: keys, unavailableKeys: [], refusals: [] }, keys,
    { onTryTakeAgain });
}

it('shows starting progress and stops the run from the selection bar', async () => {
  const stop = vi.fn();
  await mountBar({ kind: 'starting', started: 1, total: 3 }, ['one', 'two', 'three'], { onCancel: stop });
  await fixture!.getByRole('progressbar', { name: 'Starting 1 of 3…' });
  await act(async () => { await fixture!.press(await fixture!.getByRole('button', { name: 'Stop' })); });
  expect(stop).toHaveBeenCalledOnce();
});

it('explains that somebody took the Task first and lets the person close the result after selection ends', async () => {
  const close = vi.fn();
  const takenFirst: Result = {
    unit: refusedStart('task').unit,
    status: 'settled',
    outcome: { start: {
      v: 1, type: 'linkPending', sessionId: 'lost', disposition: 'created',
      failure: { codes: ['task_version_conflict'] },
    }, entries: [] },
  };
  await mountBar({ kind: 'settled', results: [takenFirst], selectionKeys: ['task'], unavailableKeys: [], refusals: [] },
    ['task'], { selected: false, onTryTakeAgain: vi.fn(), onDismiss: close });
  expect(document.body.textContent).toContain('Somebody changed or took this task first');
  expect(document.body.textContent).not.toContain('Try again');
  await act(async () => { await fixture!.press(await fixture!.getByRole('button', { name: 'Close' })); });
  expect(close).toHaveBeenCalledOnce();
});

it('says in words that one Task did not start and why, and takes it again', async () => {
  let again = 0;
  await mountSettled([refusedStart('task')], () => { again += 1; });
  await vi.waitFor(() => expect(document.body.textContent).toContain('This session could not be created. Permission denied'));
  expect(document.body.textContent).not.toMatch(/RPC_FORBIDDEN|permission_denied|\d (started|unconfirmed|not started|could not be used)/u);
  await act(async () => { await fixture!.press(await fixture!.getByRole('button', { name: 'Try again' })); });
  expect(again).toBe(1);
});

it('explains a typed workspace refusal when several sessions did not start', async () => {
  const refused = (key: string): Result => ({
    ...refusedStart(key),
    status: 'settled',
    outcome: { start: {
      v: 1, type: 'workspacePreparationFailed', reason: 'refused', retryable: false,
      failure: { codes: ['permission_denied'] },
    }, entries: [] },
  });
  await mountSettled([refused('one'), refused('two')]);
  await vi.waitFor(() => expect(document.body.textContent).toContain('2 not started: Permission denied'));
});

it('counts only what happened for several, with the reason of the first refusal', async () => {
  await mountSettled([refusedStart('one'), refusedStart('two')]);
  await vi.waitFor(() => expect(document.body.textContent).toContain('2 not started: Permission denied'));
  expect(document.body.textContent).not.toMatch(/0 |RPC_FORBIDDEN/u);
});
