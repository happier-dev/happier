// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue, PluginEphemeralSharedScope } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createForgeCiConformanceVectorsV1 } from '@happier-dev/triage-protocol/ci/testing/v1';
import { ForgeCiActionInputSchemasV1 } from '@happier-dev/triage-protocol/ci/v1';
import { GITHUB_CI_ACTION_IDS_V1 } from '../../../actions/actionIds.js';
import { GITHUB_PLUGIN_ID } from '../../../observations/githubProviderContracts.js';
import { GithubActionsPage } from './ActionsPage.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const native = createForgeCiConformanceVectorsV1().github;
const repository = native.run.ref.repository;
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { await act(async () => { for (const fixture of mounted.splice(0)) await fixture.dispose(); }); });
function scope(): PluginEphemeralSharedScope {
  const entries = new Map<string, { value: unknown; dispose(): void }>();
  function acquire<T>(key: string, create: () => { value: T; dispose(): void }) {
    if (!entries.has(key)) entries.set(key, create());
    const entry = entries.get(key)!;
    return { value: entry.value as T, release() {}, retire() { entries.delete(key); entry.dispose(); } };
  }
  return { acquire, acquireExecutionBound: acquire };
}
function key(node: Element, value: string, extra: KeyboardEventInit = {}) {
  node.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...extra }));
}
describe('GitHub selected operations', () => {
  it.each([
    ['rerunAll', 'Re-run selected', false, true],
    ['cancelRun', 'Cancel selected', false, true],
    ['enableWorkflow', 'Enable selected', true, true],
    ['disableWorkflow', 'Disable selected', true, true],
    ['cancelRun', 'Cancel selected', false, false],
    ['disableWorkflow', 'Disable selected', true, false],
  ] as const)('runs %s per selected row with confirmation %s, preserving mixed outcomes and one keyboard selection bar', async (operation, label, workflows, confirmed) => {
    const calls: unknown[] = [];
    const confirmations: string[] = [];
    const rows = ['101', '102'].map(runId => ({ ...native.run, ref: { ...native.run.ref, runId }, title: `Run ${runId}`,
      ...(operation === 'cancelRun' ? { state: { phase: 'running', outcome: null, outcomeBucket: 'pending', nativeLabel: 'in_progress' } } : {}) }));
    const workflowRows = ['41', '42'].map(id => ({ id, name: `Workflow ${id}`, nativeState: operation === 'enableWorkflow' ? 'disabled_manually' : 'active' }));
    const page = (rows: readonly unknown[]) => ({ rows, omittedRowCount: 0, projectionTruncated: false, continuation: null, incomplete: null });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: `bulk-${operation}`, mountNonce: 'bulk' }, authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath: workflows ? 'workflows' : '' }} />),
        surfaceContext: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'bulk', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: {
          watchResource: async () => ({}),
          confirm: async ({ message }) => { confirmations.push(message); return confirmed; },
          executeAction: async ({ action, input }): Promise<JsonValue> => {
            const id = typeof action === 'string' ? action : action.localId;
            if (id === GITHUB_CI_ACTION_IDS_V1[operation]) {
              calls.push(ForgeCiActionInputSchemasV1[operation].parse(input));
              return calls.length === 1 ? { kind: 'rejected', failure: { class: 'permission', code: 'bulk_first_denied' } }
                : { kind: 'accepted', affected: { repository } };
            }
            if (id === GITHUB_CI_ACTION_IDS_V1.listWorkflows) return { kind: 'value', value: page(workflowRows) } as JsonValue;
            if (id === GITHUB_CI_ACTION_IDS_V1.readRun) return { kind: 'value', value: rows[0] } as JsonValue;
            return { kind: 'value', value: page(id === GITHUB_CI_ACTION_IDS_V1.listRuns ? rows : []) } as JsonValue;
          },
        },
      });
    });
    mounted.push(fixture);
    const root = document.querySelector(`[data-testid="github.actions.${workflows ? 'workflows' : 'runs'}"]`)!;
    const row = root.querySelector(`[data-testid="${workflows ? 'github.actions.workflow.41' : 'forge-ci.run.101'}"]`)
      ?? root.querySelector('[data-happier-list-key]') ?? root.querySelector('[role="row"]');
    expect(row, 'loaded row').not.toBeNull();
    await act(async () => { key(row!, workflows ? ' ' : 'x'); key(row!, 'ArrowDown', { shiftKey: true }); });
    await fixture.getByText('2 selected');
    expect(document.querySelectorAll('[data-testid="happier-list-selection-bar"]')).toHaveLength(0);
    await act(async () => { await fixture.press(await fixture.getByRole('button', { name: label })); });
    expect(confirmations).toHaveLength(operation === 'cancelRun' || operation === 'disableWorkflow' ? 1 : 0);
    if (confirmations.length) expect(confirmations[0]).toContain('2');
    if (confirmed) {
      expect(calls).toMatchObject(workflows ? [{ workflowId: '41' }, { workflowId: '42' }] : [{ runId: '101' }, { runId: '102' }]);
      expect(document.querySelector(`[data-testid="${workflows ? 'github.actions.workflow.42' : 'forge-ci.run.102'}"]`)?.textContent).toContain('Accepted');
      expect(row!.textContent).toContain('The sign-in for GitHub has no access');
    } else expect(calls).toHaveLength(0);
    const currentRow = document.querySelector(`[data-testid="${workflows ? 'github.actions.workflow.42' : 'forge-ci.run.102'}"]`)!;
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    await act(async () => { (currentRow as HTMLElement).focus(); currentRow.dispatchEvent(escape); });
    expect(escape.defaultPrevented).toBe(true);
    // The shared bar retains its label while its exit motion finishes.
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(await fixture.queryByText('2 selected')).toBeUndefined();
    });
  });

  it.each([
    ['enableWorkflow', 'Enable selected', true],
    ['rerunAll', 'Re-run selected', false],
  ] as const)('dispatches %s mutations across selected rows concurrently and records out-of-order mixed outcomes', async (operation, label, workflows) => {
    const createDeferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>(res => { resolve = res; });
      return { promise, resolve };
    };
    const startedIds: string[] = [];
    const gates = new Map<string, ReturnType<typeof createDeferred<JsonValue>>>();
    const rows = ['101', '102'].map(runId => ({ ...native.run, ref: { ...native.run.ref, runId }, title: `Run ${runId}` }));
    const workflowRows = ['41', '42'].map(id => ({ id, name: `Workflow ${id}`, nativeState: 'disabled_manually' as const }));
    const page = (items: readonly unknown[]) => ({ rows: items, omittedRowCount: 0, projectionTruncated: false, continuation: null, incomplete: null });
    let fixture!: PluginUiTestkit;
    await act(async () => {
      fixture = await createPluginUiTestkit({
        identity: { instanceId: `bulk-concurrent-${operation}`, mountNonce: 'bulk-concurrent' },
        authorPlugin: { id: GITHUB_PLUGIN_ID, version: '0.0.0' },
        surface: defineUiSurface(context => <GithubActionsPage context={{ ...context, subPath: workflows ? 'workflows' : '' }} />),
        surfaceContext: createSurfaceContextFixture({ target: { kind: 'project', projectKey: 'bulk-concurrent', repository } }),
        adapter: createPluginUiRnwSemanticSurfaceAdapter({ ephemeralSharedScope: scope() }),
        handlers: {
          watchResource: async () => ({}),
          executeAction: async ({ action, input }): Promise<JsonValue> => {
            const id = typeof action === 'string' ? action : action.localId;
            if (id === GITHUB_CI_ACTION_IDS_V1[operation]) {
              const parsed = ForgeCiActionInputSchemasV1[operation].parse(input);
              const itemId = 'workflowId' in parsed ? parsed.workflowId : parsed.runId;
              startedIds.push(itemId);
              const gate = createDeferred<JsonValue>();
              gates.set(itemId, gate);
              return await gate.promise;
            }
            if (id === GITHUB_CI_ACTION_IDS_V1.listWorkflows) return { kind: 'value', value: page(workflowRows) } as JsonValue;
            if (id === GITHUB_CI_ACTION_IDS_V1.readRun) return { kind: 'value', value: rows[0] } as JsonValue;
            return { kind: 'value', value: page(id === GITHUB_CI_ACTION_IDS_V1.listRuns ? rows : []) } as JsonValue;
          },
        },
      });
    });
    mounted.push(fixture);
    const root = document.querySelector(`[data-testid="github.actions.${workflows ? 'workflows' : 'runs'}"]`)!;
    const firstRow = root.querySelector(`[data-testid="${workflows ? 'github.actions.workflow.41' : 'forge-ci.run.101'}"]`)!;
    await act(async () => { key(firstRow, workflows ? ' ' : 'x'); key(firstRow, 'ArrowDown', { shiftKey: true }); });
    await fixture.getByText('2 selected');

    await act(async () => {
      await fixture.press(await fixture.getByRole('button', { name: label }));
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    });

    // Both selected rows must be in flight concurrently before either settles.
    const [firstId, secondId] = workflows ? ['41', '42'] : ['101', '102'];
    expect(startedIds).toEqual([firstId, secondId]);

    // Resolve out of order: second row accepted first, first row rejected second.
    await act(async () => {
      gates.get(secondId)!.resolve({ kind: 'accepted', affected: { repository } });
      gates.get(firstId)!.resolve({ kind: 'rejected', failure: { class: 'permission', code: 'bulk_first_denied' } });
      await new Promise<void>(resolve => setTimeout(resolve, 0));
    });

    await vi.waitFor(() => {
      expect(document.querySelector(`[data-testid="${workflows ? 'github.actions.workflow.42' : 'forge-ci.run.102'}"]`)?.textContent).toContain('Accepted');
      expect(document.querySelector(`[data-testid="${workflows ? 'github.actions.workflow.41' : 'forge-ci.run.101'}"]`)?.textContent).toContain('The sign-in for GitHub has no access');
    });
  });
});
