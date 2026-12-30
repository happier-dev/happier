// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { definePlugin, type JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { Button, defineUiSurface, Tabs } from '@happier-dev/plugin-ui';
import {
  TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1,
  TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
  TriageDetailSurfaceInputV1JsonSchema,
} from '@happier-dev/triage-protocol/v1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TriageActivityAgentProvider, TriageEvidenceDisclosureProvider, TriagePostMutationCompletionProvider } from '@happier-dev/triage-sources/ui';
import { afterEach, describe, expect, it } from 'vitest';

import { AZURE_DEVOPS_PLUGIN_ID } from '../../azureDevopsContracts.js';
import { AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS } from '../../triage/detailActions.js';
import { AZURE_DEVOPS_TRIAGE_CONTRIBUTION_ID, AZURE_DEVOPS_TRIAGE_DESCRIPTOR } from '../../triage/descriptor.js';
import { TriageDetailTabbedBody } from '../../../../triage/src/ui/detail/body.js';
import { planTriageDetailTabsV1 } from '../../../../triage/src/ui/detail/tabs.js';

import { renderSurface } from '../renderSurface.js';

/**
 * What the Files walk owes a reader whose page did not arrive.
 *
 * The reducer keeps the rows already read and keeps the **Show more files**
 * control mounted and enabled beside the failure, so the panel is visibly
 * offering another attempt. Whether that attempt reaches Azure is decided by the
 * walk's own non-advancing guard, and the guard has to tell two positions apart:
 * one this walk consumed, which must never be read twice, and one that failed,
 * which was never read at all.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean })
  .IS_REACT_ACT_ENVIRONMENT = true;

const FIXTURE = createTriageSourceV1Fixture();

const ITERATIONS_RESULT = {
  kind: 'iterations',
  rows: [{ id: 2, createdAtMs: 200, reason: 'push' }],
  currentIterationId: 2,
  omittedRowCount: 0,
  projectionTruncated: false,
} as unknown as JsonValue;

function changesPage(
  path: string,
  next: Readonly<{ nextSkip: number; nextTop: number }> | null,
): JsonValue {
  return {
    kind: 'iterationChanges',
    iterationId: 2,
    rows: [{ path, changeType: 'edit', isFolder: false }],
    omittedRowCount: 0,
    projectionTruncated: false,
    ...(next === null ? {} : next),
  } as unknown as JsonValue;
}

const PAGE_REFUSED = {
  kind: 'unavailable',
  failure: { class: 'transient', code: 'azure-devops/page-refused' },
} as unknown as JsonValue;

const changeInputs: unknown[] = [];
const mounted: PluginUiTestkit[] = [];
function RefreshPage({ children }: Readonly<{ children: React.ReactNode }>) {
  const [refreshGeneration, setRefreshGeneration] = React.useState(0);
  return <TriageActivityAgentProvider value={{ events: [], tail: null, refreshGeneration }}>
    <Button title="Refresh page" onPress={() => setRefreshGeneration(value => value + 1)} />
    {children}
  </TriageActivityAgentProvider>;
}
/** Successive answers for the iteration-changes walk, by request order. */
let changesAnswers: readonly JsonValue[] = [];
/** The review threads read, when a case needs one. */
let threadsAnswer: JsonValue | undefined;

async function mountDetail(panel?: string, policies?: JsonValue, commits?: JsonValue, rootOptions: Readonly<{
  visible: () => boolean;
  readIterations: (signal: AbortSignal) => Promise<JsonValue>;
  readActivity?: (localId: string) => JsonValue | undefined;
}> | null = null, withHeader = false): Promise<PluginUiTestkit> {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-161', mountNonce: 'fixture-mount-161' },
      authorPlugin: { id: AZURE_DEVOPS_PLUGIN_ID, version: '0.0.0' },
      surface: defineUiSurface((context) => (
        <RefreshPage><TriagePostMutationCompletionProvider onComplete={async () => {}}>
          {withHeader ? <TriageEvidenceDisclosureProvider disclosure={{
            available: false, async disclose() { return { kind: 'inert' }; }, primaryWrite: { offer() {}, offerStatus() {} },
          }}>{renderSurface(context)}</TriageEvidenceDisclosureProvider> : rootOptions === null ? renderSurface(context) : <Tabs value={rootOptions.visible() ? 'source' : 'session'}
            onValueChange={() => {}} ariaLabel="Detail planes" tabList="host">
            <Tabs.Item value="source" title="Source" retention="retain">{renderSurface(context)}</Tabs.Item>
            <Tabs.Item value="session" title="Session" />
          </Tabs>}
        </TriagePostMutationCompletionProvider></RefreshPage>
      )),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput: { ...FIXTURE.detailInput, ...(panel === undefined ? {} : { panel }),
        ...(withHeader ? { observation: { ...FIXTURE.detailInput.observation, snapshot: {
          ...FIXTURE.detailInput.observation.snapshot, facts: [
            { id: 'azure-devops/merge-status', importance: 'primary', value: { kind: 'status', value: 'Succeeded', tone: 'success' } },
            { id: 'azure-devops/tags', importance: 'secondary', value: { kind: 'text', value: 'infrastructure' } },
          ],
        } } } : {}),
      } as unknown as JsonValue,
      handlers: {
        executeAction: async ({ action, input, signal }) => {
          const localId = (action as Readonly<{ localId?: string }>).localId ?? '';
          const activityAnswer = rootOptions?.readActivity?.(localId);
          if (activityAnswer !== undefined) return activityAnswer;
          if (localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readIterations) {
            if (rootOptions !== null) return await rootOptions.readIterations(signal);
            return ITERATIONS_RESULT;
          }
          if (localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies && policies !== undefined) return policies;
          if (localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listCommits && commits !== undefined) return commits;
          if (localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads && threadsAnswer !== undefined) return threadsAnswer;
          if (localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listIterationChanges) {
            const index = changeInputs.length;
            changeInputs.push(input);
            return changesAnswers[index] ?? changesPage('/src/tail.ts', null);
          }
          return { kind: 'unavailable', failure: { class: 'transient', code: 'unused' } } as JsonValue;
        },
      },
    });
  });
  mounted.push(fixture);
  return fixture;
}

async function mountChecksInTriage(pushed: boolean, readPolicies: () => JsonValue): Promise<PluginUiTestkit> {
  const { workflowSubject, detailTabs } = AZURE_DEVOPS_TRIAGE_DESCRIPTOR.kinds[0];
  const plan = planTriageDetailTabsV1({ workflowSubject, entryTabs: detailTabs, fixPullRequest: null });
  if (plan.kind !== 'tabs') throw new Error('Expected Azure detail tabs');
  const context = createSurfaceContextFixture();
  const contributor = {
    pluginId: AZURE_DEVOPS_PLUGIN_ID, contributionId: AZURE_DEVOPS_TRIAGE_CONTRIBUTION_ID,
    occurrenceId: 'azure-source-occurrence', sourceCustody: { kind: 'development', registeredRootId: 'azure-source-root' },
  } as const;
  const source = {
    contributor,
    point: { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1,
      protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 } },
    role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, presentation: 'content',
  } as const;
  // The RNW host admits a declarative stub and mounts the native Azure renderer at that boundary.
  const renderer = { pluginId: AZURE_DEVOPS_PLUGIN_ID, localId: 'fixture-detail' };
  const manifest = definePlugin({ id: renderer.pluginId, version: '1.0.0', ui: {
    renderers: [{ id: renderer.localId, kind: 'declarative', root: { kind: 'text', text: 'Azure fixture' } }],
  } }).manifest;
  let renderContext!: RenderContext;
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-checks-frame', mountNonce: 'fixture-checks-mount' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surfaceContext: context,
      surface: defineUiSurface((value) => {
        renderContext = value;
        return <RefreshPage><TriageDetailTabbedBody
          tabs={plan.tabs} pushed={pushed} tabSelection={{ value: 'checks', onChange() {} }}
          entry={{ surface: source, input: FIXTURE.detailInput, instanceKey: 'azure-pr' }}
          fixPullRequest={null} overviewTail={null} fallback={null} /></RefreshPage>;
      }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter({ targetedSurfaces: {
        readCurrentMounts: () => [{
          ...source, kind: 'targetedSurface', target: context.targetedContributions!.target,
          inputSchema: TriageDetailSurfaceInputV1JsonSchema, rendererChain: [renderer],
          selectedRenderer: { identity: renderer, availability: { state: 'available', reason: 'available', diagnostics: [] },
            renderer: { kind: 'declarative', contributionId: renderer.localId, model: {
              identity: { pluginId: renderer.pluginId, localId: renderer.localId, qualifiedId: `${renderer.pluginId}/${renderer.localId}`,
                occurrenceId: contributor.occurrenceId },
              visible: true, requiredHostMethods: [], declarativeInventory: { actions: [], destinations: [], settings: [], uiQueries: [] },
              root: { kind: 'text', path: 'root', order: 0, text: 'Azure fixture' },
            } } },
          executionOrigin: { serverIdentityId: 'srv_example', materializationRef: {
            machineId: 'machine-example', materializationId: 'materialization-a', pluginId: renderer.pluginId,
          } },
          resourceCapability: { readable: true, dynamic: true },
          contributorTargetedContributions: { target: { pluginId: contributor.pluginId,
            occurrenceId: contributor.occurrenceId, sourceCustody: contributor.sourceCustody }, points: [] },
        }],
        readContributorManifest: () => manifest,
        renderAdmittedContent: ({ launchInput }) => renderSurface({
          ...renderContext, plugin: { id: renderer.pluginId, version: '1.0.0' }, launchInput,
        }),
      } }),
      handlers: {
        executeAction: async ({ action }) => typeof action !== 'string'
          && action.localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies ? readPolicies() : PAGE_REFUSED,
      },
    });
  });
  mounted.push(fixture);
  return fixture;
}

async function openFiles(detail: PluginUiTestkit): Promise<void> {
  await act(async () => {
    await detail.press(await detail.getByRole('tab', { name: 'Files' }));
  });
}

const FILES_LIST = 'ul[aria-label="Files this Azure DevOps pull-request iteration changes"]';

/** A file row of the shared Files frame; its path is drawn middle-ellipsized, so it is read from the list's text. */
async function expectFile(path: string): Promise<void> {
  for (let turn = 0; turn < 20 && !(document.querySelector(FILES_LIST)?.textContent ?? '').includes(path); turn += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  expect(document.querySelector(FILES_LIST)?.textContent ?? '').toContain(path);
}

async function pressShowMore(detail: PluginUiTestkit): Promise<void> {
  await act(async () => {
    await detail.press(await detail.getByRole('button', { name: 'Show more files' }));
  });
}

afterEach(async () => {
  changeInputs.splice(0);
  changesAnswers = [];
  threadsAnswer = undefined;
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});

describe('the mounted Azure DevOps Checks panel', () => {
  it.each([false, true])('puts all policy sections inside one scroller (pushed: %s)', async (pushed) => {
    const detail = await mountChecksInTriage(pushed, () => ({
      kind: 'policies',
      statuses: [{ id: 'status-1', contextName: 'First check', state: 'succeeded' }],
      evaluations: Array.from({ length: 42 }, (_, index) => ({
        evaluationId: `policy-${index}`, status: 'approved', displayName: `Policy ${index}`,
        isBlocking: false, isBuildValidation: index === 41,
      })),
      evaluationsPartial: false, omittedRowCount: 0, projectionTruncated: false,
    }));
    await expect(detail.getByText('First check')).resolves.toBeDefined();
    await expect(detail.getByText('Policy 41')).resolves.toBeDefined();

    const scrollers = (label: string): Element[] => {
      const leaf = Array.from(document.querySelectorAll('*')).find(
        node => node.childElementCount === 0 && node.textContent === label,
      );
      const ancestors: Element[] = [];
      for (let node = leaf?.parentElement; node; node = node.parentElement) {
        if (['auto', 'scroll'].includes(getComputedStyle(node).overflowY)) ancestors.push(node);
      }
      return ancestors;
    };
    const first = scrollers('First check');
    expect(first).toHaveLength(1);
    expect(scrollers('Policy 41')).toEqual(first);
  });

  it('recovers cold Checks through page refresh and retains checks on a warm failure', async () => {
    let reads = 0;
    const detail = await mountChecksInTriage(false, () => {
      reads += 1;
      return reads === 2 ? {
        kind: 'policies',
        statuses: [{ id: 'status-1', contextName: 'CI/build', state: 'succeeded' }],
        evaluations: [],
        evaluationsPartial: false, omittedRowCount: 0, projectionTruncated: false,
      } : PAGE_REFUSED;
    });
    const refresh = async () => {
      await act(async () => detail.press(await detail.getByRole('button', { name: 'Refresh page' })));
    };

    await expect(detail.getByText('The policies are unavailable')).resolves.toBeDefined();
    expect(reads).toBe(1);
    await refresh();
    expect(reads).toBe(2);
    await expect(detail.getByText('CI/build')).resolves.toBeDefined();
    await expect(detail.queryByRole('button', { name: 'Re-read the policies from Azure DevOps' })).resolves.toBeUndefined();
    await refresh();
    expect(reads).toBe(3);
    await expect(detail.getByText('CI/build')).resolves.toBeDefined();
    await expect(detail.getByText('Showing what was read so far')).resolves.toBeDefined();
  });
});

describe('the mounted Azure DevOps Files walk after a refused page', () => {
  it.each([true, false])('retries cold Activity failures without claiming emptiness (both failed: %s)', async bothFailed => {
    const reads = new Map<string, number>();
    const detail = await mountDetail('activity', undefined, undefined, {
      visible: () => true,
      readIterations: async () => ({ kind: 'iterations', rows: [], omittedRowCount: 0, projectionTruncated: false }),
      readActivity: localId => {
        const kind = localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listCommits ? 'commits'
          : localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads ? 'threads' : null;
        if (kind === null) return undefined;
        const count = (reads.get(kind) ?? 0) + 1;
        reads.set(kind, count);
        return count === 1 && (bothFailed || kind === 'commits') ? PAGE_REFUSED
          : { kind, rows: [], omittedRowCount: 0, projectionTruncated: false };
      },
    });
    await expect(detail.getByText('The activity is unavailable')).resolves.toBeDefined();
    await expect(detail.queryByText('No commits')).resolves.toBeUndefined();
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Refresh page' })); });
    await expect(detail.getByText('No commits')).resolves.toBeDefined();
    expect(Object.fromEntries(reads)).toEqual({ commits: 2, threads: 2 });
  });
  it.each(['checks', 'actions'])('does not read iterations for a framed %s panel', async (panel) => {
    const reads: string[] = [];
    const detail = await mountDetail(panel, undefined, undefined, {
      visible: () => true,
      readIterations: async () => {
        reads.push('iterations');
        return ITERATIONS_RESULT;
      },
    });
    await act(async () => { await detail.updateSurface(createSurfaceContextFixture()); });
    await act(async () => { await detail.press(await detail.getByRole('button', { name: 'Refresh page' })); });
    await act(async () => { await detail.retire(); });
    expect(reads).toEqual([]);
  });

  it('keeps the settled shared root iteration while the source is hidden', async () => {
    let visible = true;
    let reads = 0;
    const detail = await mountDetail('activity', undefined, {
      kind: 'commits', rows: [], omittedRowCount: 0, projectionTruncated: false,
    }, {
      visible: () => visible,
      readIterations: async () => {
        reads += 1;
        return reads === 1 ? ITERATIONS_RESULT : await new Promise<JsonValue>(() => {});
      },
    });
    await expect(detail.getByText('Iteration 2')).resolves.toBeDefined();
    visible = false;
    await act(async () => { await detail.updateSurface(createSurfaceContextFixture()); });
    visible = true;
    await act(async () => { await detail.updateSurface(createSurfaceContextFixture()); });
    // Returning must use the exact settled iteration, not wait for a replacement read.
    await expect(detail.getByText('Iteration 2')).resolves.toBeDefined();
    expect(reads).toBe(1);
  });
  it('pauses the shared root iteration read while the source is hidden', async () => {
    let visible = true;
    const signals: AbortSignal[] = [];
    const detail = await mountDetail('overview', undefined, undefined, {
      visible: () => visible,
      readIterations: async (signal) => {
        signals.push(signal);
        return await new Promise<JsonValue>(() => {});
      },
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);
    visible = false;
    await act(async () => { await detail.updateSurface(createSurfaceContextFixture()); });
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    visible = true;
    await act(async () => { await detail.updateSurface(createSurfaceContextFixture()); });
    expect(signals.at(-1)?.aborted).toBe(false);
    await act(async () => { await detail.retire(); });
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });
  it('says once what the merged Activity could not show, and never how much was read or shown', async () => {
    const detail = await mountDetail('activity', undefined, undefined, {
      visible: () => true,
      readIterations: async () => ({ ...ITERATIONS_RESULT as object, omittedRowCount: 1 }) as JsonValue,
      readActivity: localId => localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listCommits
        ? { kind: 'commits', rows: [{ commitId: 'abc12345', comment: 'Guard the count.', author: 'Mara', authoredAtMs: 100 }], omittedRowCount: 2, projectionTruncated: false }
        : localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads
          ? { kind: 'threads', rows: [], omittedRowCount: 3, projectionTruncated: false } : undefined,
    });
    await expect(detail.getByText('Guard the count.')).resolves.toBeDefined();
    const text = document.body.textContent ?? '';
    expect(text.split('Entries that couldn’t be shown').length - 1).toBe(1);
    expect(text).toContain('Entries that couldn’t be shown: 6.');
    expect(text).not.toMatch(/\(s\) (?:read|shown)/u);
  });
  it('reads commits, iterations and review threads as one chronological stream', async () => {
    threadsAnswer = {
      kind: 'threads',
      rows: [{
        id: '7', status: 'active', omittedCommentCount: 0,
        comments: [{ id: '1', author: 'Reviewer', content: 'Please rename this', publishedAtMs: 150 }],
      }],
      omittedRowCount: 0, projectionTruncated: false,
    } as unknown as JsonValue;
    const detail = await mountDetail('activity', undefined, {
      kind: 'commits', rows: [{ commitId: 'abc12345', comment: 'Source-only commit.', author: 'Mara', authoredAtMs: 100 }],
      omittedRowCount: 0, projectionTruncated: false,
    });
    await expect(detail.getByText('Source-only commit.')).resolves.toBeDefined();
    await expect(detail.getByText('Iteration 2')).resolves.toBeDefined();
    // The thread keeps its own controls inside the stream.
    await expect(detail.getByRole('button', { name: 'Reply to thread 7' })).resolves.toBeDefined();
    const text = document.body.textContent ?? '';
    const order = ['Source-only commit.', 'Please rename this', 'Iteration 2'].map((value) => text.indexOf(value));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((left, right) => left - right)).toEqual(order);
    await expect(detail.queryByRole('heading', { name: 'Activity' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('tab')).resolves.toBeUndefined();
  });
  it.each([
    [['approved'], false, 'Passed'],
    [['rejected'], false, '1 failed'],
    [['running'], false, 'Running'],
    [['approved'], true, null],
    [['future-provider-state'], false, null],
    // Azure's own vocabulary: a policy that does not apply blocks nothing, a broken one fails.
    [['approved', 'notApplicable'], false, 'Passed'],
    [['approved', 'broken'], false, '1 failed'],
  ] as const)('reports only complete, known policy evidence in the story (%s, partial %s)', async (statuses, evaluationsPartial, label) => {
    const detail = await mountDetail('overview', {
      kind: 'policies', statuses: [],
      evaluations: statuses.map((status, index) => ({ evaluationId: `required-policy-${index}`, status, isBlocking: true, isBuildValidation: true })),
      evaluationsPartial, omittedRowCount: 0, projectionTruncated: false,
    });
    if (label === null) {
      await expect(detail.queryByRole('heading', { name: 'Policies' })).resolves.toBeUndefined();
      await expect(detail.queryByRole('image', { name: 'Passed' })).resolves.toBeUndefined();
    } else {
      await expect(detail.getByRole('heading', { name: 'Policies' })).resolves.toBeDefined();
      await expect(detail.getByRole('image', { name: label })).resolves.toBeDefined();
    }
  });
  it('keeps the policy step when only a policy name was shortened, and names what failed', async () => {
    const detail = await mountDetail('overview', {
      kind: 'policies', statuses: [],
      evaluations: [
        { evaluationId: 'build', status: 'rejected', displayName: 'Build validation', isBlocking: true, isBuildValidation: true },
        { evaluationId: 'reviewers', status: 'approved', displayName: 'Minimum number of reviewers…', isBlocking: true, isBuildValidation: false, truncated: true },
      ],
      evaluationsPartial: false, omittedRowCount: 0, projectionTruncated: true,
    });
    await expect(detail.getByRole('image', { name: '1 failed' })).resolves.toBeDefined();
    await expect(detail.getByText('1 failing')).resolves.toBeDefined();
    await expect(detail.getByText('· 1 passed')).resolves.toBeDefined();
    await expect(detail.getByText('Build validation')).resolves.toBeDefined();
  });
  it('keeps tags in the story and leaves merge readiness to the hosting header', async () => {
    const detail = await mountDetail('overview', undefined, undefined, null, true);
    await expect(detail.getByText('infrastructure')).resolves.toBeDefined();
    expect(document.body.textContent).toContain('Tags');
    expect(document.body.textContent).not.toContain('Merge: Succeeded');
  });

  it('renders the host Overview story from the current iteration, with no invented policy state', async () => {
    const detail = await mountDetail('overview');
    await expect(detail.getByRole('heading', { name: 'The ask' })).resolves.toBeDefined();
    await expect(detail.getByRole('heading', { name: 'What changed' })).resolves.toBeDefined();
    await expect(detail.getByText('/src/tail.ts')).resolves.toBeDefined();
    // Azure reports no line counts, and the story says so rather than drawing numbers.
    await expect(detail.getByText('1 file')).resolves.toBeDefined();
    await expect(detail.getByText('Line counts not reported')).resolves.toBeDefined();
    await expect(detail.queryByRole('tab')).resolves.toBeUndefined();
    await expect(detail.queryByRole('heading', { name: 'Policies' })).resolves.toBeUndefined();
    // The chrome the story leaves out: the observation block and its empty-state stand-ins.
    for (const chrome of ['Observation', 'Observed', 'No projected facts', 'Answered in the panels beside this one, not on the list row:']) {
      await expect(detail.queryByText(chrome)).resolves.toBeUndefined();
    }
  });
  it('does not call the changed files unavailable while their iteration is still being read', async () => {
    let answer!: (iterations: JsonValue) => void;
    const detail = await mountDetail('overview', undefined, undefined, {
      visible: () => true,
      readIterations: async () => await new Promise<JsonValue>((resolve) => { answer = resolve; }),
    });
    await expect(detail.getByRole('heading', { name: 'What changed' })).resolves.toBeDefined();
    await expect(detail.queryByText('The changed files are unavailable')).resolves.toBeUndefined();
    await act(async () => { answer(ITERATIONS_RESULT); });
    await expect(detail.getByText('/src/tail.ts')).resolves.toBeDefined();
  });
  it('draws the iteration through the shared Files rows, and a refused page through the shared partial read', async () => {
    changesAnswers = [
      {
        kind: 'iterationChanges',
        iterationId: 2,
        rows: [
          { path: '/src/added.ts', changeType: 'add', isFolder: false },
          { path: '/src/edited.ts', changeType: 'edit', isFolder: false },
        ],
        omittedRowCount: 0,
        projectionTruncated: false,
        nextSkip: 30,
        nextTop: 30,
      } as unknown as JsonValue,
      PAGE_REFUSED,
    ];
    const detail = await mountDetail();
    await openFiles(detail);
    await expectFile('/src/added.ts');
    const list = document.querySelector(FILES_LIST);
    expect(list).not.toBeNull();
    // Azure's change type reads as a word, not its enum; a plain edit needs none. The tab counts the files.
    expect(list!.textContent).toContain('Added');
    expect(list!.textContent).not.toMatch(/\bedit\b/);
    expect(document.body.textContent).not.toContain('Changed files');
    // Each file keeps the shared row menu (Copy, Open), not a bare copy glyph.
    expect(list!.querySelectorAll('[aria-label="More actions"]')).toHaveLength(2);

    await pressShowMore(detail);
    await expect(detail.getByText('Showing what was read so far')).resolves.toBeDefined();
    // The shared partial read carries the diagnostics every forge shows.
    await expect(detail.getByText('Details')).resolves.toBeDefined();
    await expectFile('/src/added.ts');
  });

  it('asks Azure again for the position it refused', async () => {
    changesAnswers = [
      changesPage('/src/first.ts', { nextSkip: 30, nextTop: 30 }),
      PAGE_REFUSED,
      changesPage('/src/second.ts', null),
    ];
    const detail = await mountDetail();
    await openFiles(detail);
    await expectFile('/src/first.ts');

    await pressShowMore(detail);
    // Kept, not blanked: the failure sits beside the file already read.
    await expectFile('/src/first.ts');
    expect(changeInputs).toHaveLength(2);

    await pressShowMore(detail);

    // The refused position was never read, so the reader's second press must
    // reach it rather than being swallowed by the non-advancing guard.
    expect(changeInputs).toHaveLength(3);
    expect(changeInputs[2]).toMatchObject({ iterationId: 2, skip: 30, top: 30 });
    await expectFile('/src/second.ts');
  });

  it('still stops a position Azure served once and then advertised again', async () => {
    changesAnswers = [
      changesPage('/src/first.ts', { nextSkip: 30, nextTop: 30 }),
      changesPage('/src/second.ts', { nextSkip: 30, nextTop: 30 }),
    ];
    const detail = await mountDetail();
    await openFiles(detail);
    await pressShowMore(detail);

    await expectFile('/src/second.ts');
    expect(changeInputs).toHaveLength(2);
    // That position DID answer. Re-following it is the loop the walk refuses,
    // and releasing failed positions must not release a consumed one: the walk
    // ends here instead of offering the control again.
    await expect(detail.queryByRole('button', { name: 'Show more files' }))
      .resolves.toBeUndefined();
  });
});
