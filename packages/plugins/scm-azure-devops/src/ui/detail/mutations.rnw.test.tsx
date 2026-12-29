// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { Button, defineUiSurface } from '@happier-dev/plugin-ui';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiPageNavigationV1 } from '@happier-dev/plugin-sdk/ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TriageActivityAgentProvider, TriagePostMutationCompletionProvider } from '@happier-dev/triage-sources/ui';
import { afterEach, describe, expect, it } from 'vitest';

import { AZURE_DEVOPS_TRIAGE_DESCRIPTOR } from '../../triage/descriptor.js';
import { AZURE_DEVOPS_PLUGIN_ID } from '../../azureDevopsContracts.js';
import { AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS } from '../../triage/detailActions.js';
import { AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS } from '../../triage/mutationActions.js';
import { AZURE_DETAIL_BOUNDS_V1, projectAzureThreadRows, type AzureProjectedThreadRowV1 } from '../../triage/detail/projection.js';

import {
  advanceAzureThreadReplyWindow,
  projectAzureThreadSubtitle,
  renderSurface,
} from '../renderSurface.js';
import { readReviewerIds } from './mutations.js';

/**
 * The five Azure DevOps pull-request writes, as a user can actually reach them.
 *
 * Shared action admission also supports automation callers. These cases prove
 * the mounted UI path that a declaration cannot: that a user can press it, that what leaves carries
 * the branch decision they made and the merge source they were shown, and that the settled answer
 * is presented rather than swallowed.
 */

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const FIXTURE = createTriageSourceV1Fixture();
const ROUTING_TOKEN = FIXTURE.detailInput.observation.locator.routingToken ?? '';

const recorded: { action: unknown; input: unknown }[] = [];
const mounted: PluginUiTestkit[] = [];
type MountedFixture = PluginUiTestkit & { controls: ReturnType<typeof createPluginUiActionControlTestHost> };

let nextResult: JsonValue = { kind: 'unavailable', failure: { class: 'transient', code: 'unset' } };
let embeddedReview = false;
let nextActionError: unknown | null = null;
let completedMutations = 0;

/**
 * What a specific read answers, when a case needs one.
 *
 * The thread-status control only exists beside a thread, so its case has to make the Activity panel
 * hold one. Every other action still settles into `nextResult`.
 */
let readResults: Readonly<Record<string, JsonValue>> = {};
/** Further proposals the linked review returns after the fixture's own one. */
let extraProposals: readonly Readonly<Record<string, unknown>>[] = [];

/** One Azure review thread, as its published projection publishes it. */
const THREADS_RESULT = {
  kind: 'threads',
  rows: [{
    id: '7',
    status: 'active',
    comments: [{ id: '1', author: 'Reviewer', content: 'Please rename this' }],
    omittedCommentCount: 0,
  }],
  omittedRowCount: 0,
  projectionTruncated: false,
} as unknown as JsonValue;

const LONG_THREAD_RESULT = {
  kind: 'threads',
  rows: [{
    id: '8',
    status: 'active',
    comments: Array.from({ length: 101 }, (_, index) => ({
      id: String(index + 1),
      author: 'Reviewer',
      content: `reply-${String(index + 1)}`,
    })),
    omittedCommentCount: 0,
  }],
  omittedRowCount: 0,
  projectionTruncated: false,
} as unknown as JsonValue;

const POLICIES_RESULT = {
  kind: 'policies',
  statuses: [{ id: 'status-1', state: 'succeeded', contextName: 'CI/status' }],
  evaluations: [
    {
      evaluationId: 'ordinary-required',
      status: 'approved',
      displayName: 'Required reviewers',
      isBlocking: true,
      isBuildValidation: false,
    },
    {
      evaluationId: 'build-optional',
      status: 'queued',
      displayName: 'Compile',
      isBlocking: false,
      isBuildValidation: true,
    },
  ],
  evaluationsPartial: false,
  omittedRowCount: 0,
  projectionTruncated: false,
} as unknown as JsonValue;

const ITERATIONS_RESULT = {
  kind: 'iterations',
  rows: [{ id: 2, createdAtMs: 200, reason: 'push' }],
  currentIterationId: 2,
  omittedRowCount: 0,
  projectionTruncated: false,
} as unknown as JsonValue;

const COMMITS_RESULT = {
  kind: 'commits',
  rows: [{ commitId: 'abcdef123456', comment: 'Current change', authoredAtMs: 100 }],
  omittedRowCount: 0,
  projectionTruncated: false,
} as unknown as JsonValue;

const CHANGES_RESULT = {
  kind: 'iterationChanges',
  iterationId: 2,
  rows: [{ path: '/src/retained.ts', changeType: 'edit', isFolder: false }],
  omittedRowCount: 0,
  projectionTruncated: false,
} as unknown as JsonValue;

/** The mounted observation of a pull request Azure reports as abandoned. */
const ABANDONED_INPUT = {
  ...FIXTURE.detailInput,
  observation: {
    ...FIXTURE.detailInput.observation,
    snapshot: {
      ...FIXTURE.detailInput.observation.snapshot,
      state: { presentation: 'closed' },
    },
  },
} as unknown as JsonValue;

const LOCAL_REF = {
  kindId: FIXTURE.detailInput.observation.entryRef.kindId,
  collisionScope: FIXTURE.detailInput.observation.entryRef.collisionScope,
  entryId: FIXTURE.detailInput.observation.entryRef.entryId,
};

const REVIEW_PROPOSAL = {
  id: 'azure-review-comment-1',
  body: 'Please keep this branch explicit.',
  state: 'proposed',
  serverRevision: 3,
  anchor: { kind: 'line', filePath: '/src/retained.ts', line: 12, side: 'after' },
  snapshot: {
    kind: 'text',
    selectedLines: ['return retained;'],
    beforeContext: [],
    afterContext: [],
    selectedLinesHash: 'selected-hash',
    contextWindowHash: 'context-hash',
    capturedAt: 1_760_000_000_000,
    fileLength: 20,
    source: 'committed',
    commitSha: FIXTURE.detailInput.observation.snapshot.reviewRevision?.headSha,
    isUncommitted: false,
    isUntracked: false,
    truncated: false,
    hasBidiControls: false,
    likelyMinified: false,
    diffContext: {
      side: 'after',
      baseSha: FIXTURE.detailInput.observation.snapshot.reviewRevision?.baseSha,
      headSha: FIXTURE.detailInput.observation.snapshot.reviewRevision?.headSha,
    },
  },
  linkedRefs: [{ kind: 'pullRequest', url: FIXTURE.detailInput.observation.locator.webUrl }],
} as unknown as JsonValue;

const REVIEW_INPUT = {
  ...FIXTURE.detailInput,
  linkedSessions: [{ sessionId: 'session-azure-review', displayTitle: 'Review this pull request' }],
} as unknown as JsonValue;

function PageFrame({ children }: Readonly<{ children: React.ReactNode }>) {
  const [refreshGeneration, setRefreshGeneration] = React.useState(0);
  return <TriageActivityAgentProvider value={{ events: [], tail: null, refreshGeneration }}>
    <Button title="Refresh page" onPress={() => setRefreshGeneration(value => value + 1)} />
    {children}
  </TriageActivityAgentProvider>;
}

async function mountDetail(
  launchInput: JsonValue = FIXTURE.detailInput as unknown as JsonValue,
  navigation?: Array<PluginUiPageNavigationV1 | null>,
): Promise<MountedFixture> {
  const controls = createPluginUiActionControlTestHost(async ({ action, input }) => {
    recorded.push({ action, input });
    if (nextActionError !== null) return { ok: false, errorCode: nextActionError.diagnostics?.some(diagnostic => diagnostic.code === 'plugin_action_current_intent_rejected') ? 'approval_rejected' : nextActionError.code, error: nextActionError.message,
      ...(nextActionError.details === undefined ? {} : { details: nextActionError.details }) };
    return { ok: true, result: nextResult };
  });
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-instance-160', mountNonce: 'fixture-mount-160' },
      authorPlugin: { id: AZURE_DEVOPS_PLUGIN_ID, version: '0.0.0' },
      surface: defineUiSurface((context) => {
        const body = renderSurface(context);
        // The SDK element is opaque across its boundary; this RNW host requires a React element.
        if (body !== null && !React.isValidElement(body)) throw new Error('Expected a native Azure DevOps surface');
        return <TriagePostMutationCompletionProvider
          onComplete={async () => { completedMutations += 1; }}
        >
          <PageFrame>{body}</PageFrame>
        </TriagePostMutationCompletionProvider>;
      }),
      surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      launchInput,
      handlers: {
        actionControl: controls.handler,
        ...(embeddedReview ? {
          readResource: async ({ resource }) => {
            const review = typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'review.get';
            const finding = { id: 'embedded-finding', title: 'Reuse the admitted provider checkout',
              severity: 'high', category: 'correctness', summary: 'The current Review retains this finding.' };
            const value = review ? {
              review: { reviewId: 'embedded-review', currentRoundOrdinal: 1, state: 'completed', counts: { total: 1, needsDecision: 1 } },
              human: { needsYou: { needsYou: true } },
              roundRevision: { roundOrdinal: 1, reviewedHead: FIXTURE.detailInput.observation.snapshot.reviewRevision?.headSha },
            } : {
              status: 'loaded', cursor: null, pending: {}, comments: [], unavailableFindings: [],
              rows: [{ rowId: REVIEW_PROPOSAL.id, finding,
                comment: { ...REVIEW_PROPOSAL, finding, bodyVersion: 2, reviewId: 'embedded-review',
                  body: 'Persisted review finding body.', state: 'open', author: { kind: 'plugin', pluginId: 'review-engine' },
                  transitions: [], edits: [] } }],
            };
            return { contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify(value)),
              digest: `sha256:${'1'.repeat(64)}` };
          },
        } : {}),
        ...(navigation === undefined ? {} : { setPageNavigation: ({ navigation: descriptor }: { navigation: PluginUiPageNavigationV1 | null }) => { navigation.push(descriptor); } }),
        executeAction: async ({ action, input }) => {
          if (typeof action !== 'string' && Object.values(AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS).some(localId => localId === action.localId)) {
            throw new Error('A press write must execute through the host Action control.');
          }
          if (action === 'shell.column.set') {
            const descriptor = navigation?.at(-1);
            if (!descriptor) throw new Error('Expected the published page navigation');
            await fixture.updateSurface(createSurfaceContextFixture({ page: { columnVisible: true,
              navigation: { pageKind: descriptor.pageKind, presentation: 'top',
                tabIds: descriptor.items.map(item => item.value), request: (input as { tab: string }).tab },
            } }));
            return null;
          }
          recorded.push({ action, input });
          if (nextActionError !== null) throw nextActionError;
          if (action === 'reviews.comments.list') {
            return { items: [REVIEW_PROPOSAL, ...extraProposals.map((extra) => ({ ...REVIEW_PROPOSAL, ...extra }))], cursor: null } as JsonValue;
          }
          const localId = (action as Readonly<{ localId?: string }>).localId ?? '';
          return readResults[localId] ?? nextResult;
        },
      },
    });
  });
  mounted.push(fixture);
  return { ...fixture, controls };
}

/** Only the writes; the root's own iteration read is not what these cases are about. */
function recordedWrites(): { action: unknown; input: unknown }[] {
  const writes = new Set<string>(Object.values(AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS));
  return recorded.filter((entry) => (
    writes.has((entry.action as Readonly<{ localId?: string }>).localId ?? '')
  ));
}

afterEach(async () => {
  recorded.splice(0);
  readResults = {};
  extraProposals = [];
  embeddedReview = false;
  nextActionError = null;
  completedMutations = 0;
  for (const fixture of mounted.splice(0)) await fixture.dispose();
});


const FILES_LIST = 'ul[aria-label="Files this Azure DevOps pull-request iteration changes"]';

/** A file row of the shared Files frame; its path is drawn middle-ellipsized, so it is read from the list's text. */
async function expectFile(path: string): Promise<void> {
  for (let turn = 0; turn < 20 && !(document.querySelector(FILES_LIST)?.textContent ?? '').includes(path); turn += 1) {
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
  expect(document.querySelector(FILES_LIST)?.textContent ?? '').toContain(path);
}

describe('the mounted Azure DevOps pull-request writes', () => {
  it('publishes direct page Items and changes real provider panels through saved top order and the phone host', async () => {
    readResults = {
      [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readIterations]: ITERATIONS_RESULT,
      [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listIterationChanges]: CHANGES_RESULT,
      [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies]: POLICIES_RESULT,
    };
    const navigation: Array<PluginUiPageNavigationV1 | null> = [];
    const { panel: _panel, ...direct } = FIXTURE.detailInput;
    const fixture = await mountDetail(direct as unknown as JsonValue, navigation);
    const pageKind = { pluginId: AZURE_DEVOPS_PLUGIN_ID, localId: 'triage-pull-request-detail/pull-request' };
    expect(navigation.at(-1)).toMatchObject({ pageKind, value: 'overview' });
    const ids = () => recorded.map(entry => (entry.action as { localId?: string }).localId);
    expect(ids()).not.toContain(AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listIterationChanges);
    expect(ids()).not.toContain(AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies);
    await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({ page: { columnVisible: true,
      navigation: { pageKind, presentation: 'top', tabIds: ['files', 'overview', 'policies'] },
    } })); });
    expect((await fixture.getAllByRole('tab')).map(tab => tab.name)).toEqual(['Files', 'Overview', 'Policies']);
    await act(async () => { await fixture.press(await fixture.getByRole('tab', { name: 'Files' })); });
    await expectFile('/src/retained.ts');
    expect(ids()).not.toContain(AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies);
    await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({ platform: 'ios', page: { columnVisible: true,
      navigation: { pageKind, presentation: 'bottom', tabIds: [], request: 'policies' },
    } })); });
    expect(await fixture.queryAllByRole('tab')).toHaveLength(0);
    expect(navigation.at(-1)).toMatchObject({ value: 'policies' });
    await expect(fixture.getByText('Required reviewers')).resolves.toBeDefined();
    expect(ids().filter(id => id === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listIterationChanges)).toHaveLength(1);
    expect(ids().filter(id => id === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies)).toHaveLength(1);
    await act(async () => { await fixture.updateSurface(createSurfaceContextFixture({ platform: 'ios', page: { columnVisible: true } })); });
    expect((await fixture.getAllByRole('tab')).map(tab => tab.name)).toEqual(['Overview', 'Activity', 'Files', 'Policies']);
    await expect(fixture.getByText('Required reviewers')).resolves.toBeDefined();
  });

  it('keeps embedded source panels host-hidden without publishing another page catalog', async () => {
    const navigation: Array<PluginUiPageNavigationV1 | null> = [];
    const fixture = await mountDetail({ ...FIXTURE.detailInput, panel: 'overview' } as unknown as JsonValue, navigation);
    expect(navigation).toEqual([]);
    expect(await fixture.queryAllByRole('tab')).toHaveLength(0);
  });

  it('hands an applied write to the target-owned re-observation seam', async () => {
    nextResult = { kind: 'applied', observation: FIXTURE.getResult as unknown as JsonValue } as JsonValue;
    const detail = await mountDetail();

    await act(async () => detail.controls.press('Abandon'));

    expect(completedMutations).toBe(1);
  });

  it('hands an unknown dispatch outcome to the target-owned re-observation seam', async () => {
    const detail = await mountDetail();
    nextActionError = new PluginError({
      code: 'timeout',
      message: 'The Action timed out after dispatch.',
    });

    await act(async () => detail.controls.press('Abandon'));

    expect(completedMutations).toBe(1);
    expect(recordedWrites()).toHaveLength(1);
  });

  it('offers Abandon and sends the exact entry it is mounted on', async () => {
    nextResult = { kind: 'applied', observation: FIXTURE.getResult as unknown as JsonValue } as JsonValue;
    const detail = await mountDetail();

    await act(async () => detail.controls.press('Abandon'));

    expect(recordedWrites()).toEqual([{
      action: {
        pluginId: AZURE_DEVOPS_PLUGIN_ID,
        localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.abandon,
      },
      input: { v: 1, instance: FIXTURE.detailInput.instance, localRef: LOCAL_REF, routingToken: ROUTING_TOKEN },
    }]);
  });

  it('sends the branch decision the user made with the merge source they were shown', async () => {
    nextResult = { kind: 'applied', observation: FIXTURE.getResult as unknown as JsonValue } as JsonValue;
    // Public Triage observations retain the review snapshot, not process-local fold evidence.
    const { nativeRevision: _foldRevision, ...observation } = FIXTURE.detailInput.observation;
    const detail = await mountDetail({ ...FIXTURE.detailInput, observation } as unknown as JsonValue);

    await detail.press(await detail.getByRole('switch', {
      name: 'Delete the source branch after completing',
    }));
    await act(async () => detail.controls.press('Complete'));

    expect(recordedWrites()).toEqual([{
      action: {
        pluginId: AZURE_DEVOPS_PLUGIN_ID,
        localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.complete,
      },
      input: {
        v: 1,
        instance: FIXTURE.detailInput.instance,
        localRef: LOCAL_REF,
        routingToken: ROUTING_TOKEN,
        observedSourceCommitId: FIXTURE.detailInput.observation.snapshot.reviewRevision?.nativeRevision,
        deleteSourceBranch: true,
      },
    }]);
  });

  it('does not delete the source branch unless the reader asked for it', async () => {
    // The sibling test above presses the switch and asserts `true`, which a
    // hard-coded `deleteSourceBranch: true` would satisfy just as well. This is
    // the case that distinguishes them: complete WITHOUT touching the switch.
    // Deleting a branch the reader never asked to delete is unrecoverable from
    // this surface, so the default is pinned here rather than left to the
    // control's initial state.
    nextResult = { kind: 'applied', observation: FIXTURE.getResult as unknown as JsonValue } as JsonValue;
    const detail = await mountDetail();

    await expect(detail.getByRole('switch', {
      name: 'Delete the source branch after completing',
    })).resolves.toMatchObject({ state: { checked: false } });
    await act(async () => detail.controls.press('Complete'));

    const writes = recordedWrites();
    expect(writes).toHaveLength(1);
    expect(writes[0]?.input).toMatchObject({ deleteSourceBranch: false });
  });

  it('says a refusal wrote nothing rather than returning to rest', async () => {
    nextResult = {
      kind: 'refused',
      reason: 'entry-not-active',
      observation: FIXTURE.getResult as unknown as JsonValue,
    } as JsonValue;
    const detail = await mountDetail();

    await act(async () => detail.controls.press('Abandon'));

    await expect(detail.queryByText(
      'Nothing was written: this pull request is no longer active.',
    )).resolves.toBeDefined();
    expect(completedMutations).toBe(0);
  });

  it('refuses to offer a completion Azure DevOps gave it no merge source for', async () => {
    const { reviewRevision: _omitted, ...snapshot } = FIXTURE.detailInput.observation.snapshot;
    const detail = await mountDetail({
      ...FIXTURE.detailInput,
      observation: { ...FIXTURE.detailInput.observation, snapshot },
    } as unknown as JsonValue);

    await expect(Promise.resolve(detail.controls.presentation('Complete'))).resolves.toMatchObject({
      disabled: true,
    });
    await expect(detail.queryByText(
      'Azure DevOps did not report the merge source commit of this pull request, so it cannot be completed from here.',
    )).resolves.toBeDefined();
  });

  // Four different facts about one write, never collapsed into "it worked" / "it didn't".
  it.each([
    [
      { kind: 'applied', observation: FIXTURE.getResult },
      'Abandoned. Azure DevOps confirmed this pull request is abandoned.',
    ],
    [
      { kind: 'pending', observation: FIXTURE.getResult },
      'Azure DevOps accepted the abandon but has not confirmed it yet.',
    ],
    [
      { kind: 'rejected', reason: 'conflicts', observation: FIXTURE.getResult },
      'Azure DevOps could not merge this pull request: it has conflicts.',
    ],
    [
      { kind: 'rejected', reason: 'rejectedByPolicy', observation: FIXTURE.getResult },
      'Azure DevOps refused the merge: a branch policy rejected it.',
    ],
    [
      { kind: 'rejected', reason: 'failure', observation: FIXTURE.getResult },
      'Azure DevOps reported that the merge failed.',
    ],
    [
      { kind: 'rejected', reason: 'fields-ignored', observation: FIXTURE.getResult },
      'Azure DevOps answered success but applied nothing.',
    ],
    [
      { kind: 'unavailable', failure: { class: 'transient', code: 'azure-unreachable' } },
      'Azure DevOps could not complete this write.',
    ],
    [
      { kind: 'uncertain', observation: FIXTURE.getResult },
      'Azure DevOps may have applied this write. Reload the pull request before trying again.',
    ],
    [
      { kind: 'something-this-build-does-not-know' },
      'This build could not read what Azure DevOps answered.',
    ],
  ])('reports settled write %# in its own words', async (result, sentence) => {
    nextResult = result as unknown as JsonValue;
    const detail = await mountDetail();

    await act(async () => detail.controls.press('Abandon'));

    expect(document.body.textContent).toContain(sentence as string);
    expect(document.body.textContent).not.toContain('azure-unreachable');
  });

  it('never calls a queued completion a completion, and names auto-complete when Azure owns it', async () => {
    nextResult = {
      kind: 'pending',
      observation: FIXTURE.getResult,
      autoCompleteEnabled: true,
    } as unknown as JsonValue;
    const detail = await mountDetail();

    await act(async () => detail.controls.press('Complete'));

    await expect(detail.queryByText(
      'Auto-complete is on, so Azure DevOps completes this pull request when its policies pass.',
    )).resolves.toBeDefined();
  });

  it('offers no write at all on a pull request that is no longer active', async () => {
    const { snapshot } = FIXTURE.detailInput.observation;
    const detail = await mountDetail({
      ...FIXTURE.detailInput,
      observation: {
        ...FIXTURE.detailInput.observation,
        snapshot: { ...snapshot, state: { presentation: 'resolved', nativeLabel: 'Completed' } },
      },
    } as unknown as JsonValue);

    await expect(Promise.resolve(detail.controls.presentation('Complete'))).resolves.toBeUndefined();
    await expect(Promise.resolve(detail.controls.presentation('Abandon'))).resolves.toBeUndefined();
    // A completed pull request is `resolved`, and reactivating it would be offering to undo a
    // merge that already landed. Only the abandoned label offers Reactivate.
    await expect(Promise.resolve(detail.controls.presentation('Reactivate'))).resolves.toBeUndefined();
  });
});

describe('the mounted Azure DevOps reactivation', () => {
  it('offers Reactivate on a closed pull request without a native label and sends the exact entry', async () => {
    nextResult = { kind: 'applied', observation: FIXTURE.getResult as unknown as JsonValue } as JsonValue;
    const detail = await mountDetail(ABANDONED_INPUT);

    await act(async () => detail.controls.press('Reactivate'));

    expect(recordedWrites()).toEqual([{
      action: {
        pluginId: AZURE_DEVOPS_PLUGIN_ID,
        localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.reactivate,
      },
      // No head pin and no options: reactivating is head-independent, and resending completion
      // options here would re-decide a branch outcome nobody asked about.
      input: { v: 1, instance: FIXTURE.detailInput.instance, localRef: LOCAL_REF, routingToken: ROUTING_TOKEN },
    }]);
  });

  it('offers no active-only write beside it', async () => {
    const detail = await mountDetail(ABANDONED_INPUT);

    // Completion, abandonment and review requests all require an ACTIVE pull request, so offering
    // any of them here would be offering a control Azure could only refuse.
    await expect(Promise.resolve(detail.controls.presentation('Complete'))).resolves.toBeUndefined();
    await expect(Promise.resolve(detail.controls.presentation('Abandon'))).resolves.toBeUndefined();
    await expect(Promise.resolve(detail.controls.presentation('Request review'))).resolves.toBeUndefined();
  });

  it('says a reactivation refusal wrote nothing, in the words of the gate that refused', async () => {
    nextResult = {
      kind: 'refused',
      reason: 'entry-not-abandoned',
      observation: FIXTURE.getResult as unknown as JsonValue,
    } as JsonValue;
    const detail = await mountDetail(ABANDONED_INPUT);

    await act(async () => detail.controls.press('Reactivate'));

    // NOT "no longer active": that sentence would name the very state the reader pressed
    // Reactivate about.
    await expect(detail.queryByText(
      'Nothing was written: only an abandoned pull request can be reactivated.',
    )).resolves.toBeDefined();
  });
});

describe('the mounted Azure DevOps review request', () => {
  it('offers a reviewer field and refuses to request review from nobody', async () => {
    const detail = await mountDetail();

    // Azure identifies a reviewer by identity id and this source declares no identity search, so
    // the field takes ids: a name-to-identity guess is how the wrong person gets added.
    await expect(detail.getByRole('textbox', {
      label: 'Reviewer identity IDs',
      placeholder: 'Separate several with commas',
    })).resolves.toMatchObject({ value: '' });
    // The semantic UI harness can press, and only press — it cannot type — so what the wire
    // carries for a named reviewer is proven at the Action in `triage/mutationActions.test.ts`
    // and by `readReviewerIds` below. What this case owns is that an unnamed request never leaves.
    await expect(Promise.resolve(detail.controls.presentation('Request review'))).resolves.toMatchObject({
      disabled: true,
    });
    expect(recordedWrites()).toHaveLength(0);
  });

  it('reads one typed line as identity ids, without inventing or repeating one', () => {
    // Commas AND whitespace separate, because a pasted list arrives as either. A repeated id
    // collapses: the Action's input rejects duplicates outright, and somebody who pasted the same
    // id twice still means one person.
    expect(readReviewerIds('  b1a1e6f0 , 8f2c7a11\n b1a1e6f0  ')).toEqual([
      'b1a1e6f0',
      '8f2c7a11',
    ]);
    // Nothing typed is nobody named — never an empty string on the wire.
    expect(readReviewerIds('   ,  \n ')).toEqual([]);
  });
});

describe('the mounted Azure DevOps review publication', () => {
  it('mounts review and one-comment publication against the frozen comparison', async () => {
    const detail = await mountDetail(REVIEW_INPUT);
    await act(async () => detail.press(await detail.getByRole('button', { name: 'Publish review' })));

    await expect(detail.getByRole('checkbox', { name: 'Please keep this branch explicit.' }))
      .resolves.toMatchObject({ state: { checked: true } });
    await act(async () => detail.controls.press('Publish as new thread'));

    const revision = FIXTURE.detailInput.observation.snapshot.reviewRevision;
    const binding = FIXTURE.detailInput.instance.binding;
    if (!('account' in binding)) throw new Error('Expected the connected Account fixture');
    expect(recordedWrites().at(-1)).toMatchObject({
      action: {
        pluginId: AZURE_DEVOPS_PLUGIN_ID,
        localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.threadCommentCreate,
      },
      input: {
        v: 1,
        instance: FIXTURE.detailInput.instance,
        localRef: LOCAL_REF,
        routingToken: ROUTING_TOKEN,
        publicationPlan: {
          target: {
            providerId: 'azure-devops',
            configuredAccountId: binding.account.accountId,
            entryRef: {
              sourceId: `${AZURE_DEVOPS_PLUGIN_ID}/azure-devops-forge`,
              kindId: LOCAL_REF.kindId,
              collisionScope: LOCAL_REF.collisionScope,
              entryId: LOCAL_REF.entryId,
            },
          },
          baseRevision: revision?.baseSha,
          headRevision: revision?.headSha,
          entries: [{
            happierCommentId: 'azure-review-comment-1',
            expectedServerRevision: 3,
            body: 'Please keep this branch explicit.',
          }],
          verdict: null,
        },
      },
    });
  });

  it('opens the persisted finding from the embedded Review', async () => {
    embeddedReview = true;
    const detail = await mountDetail({
      ...FIXTURE.detailInput,
      panel: 'overview',
      admittedReview: { reviewId: 'embedded-review', roundOrdinal: 1 },
    } as JsonValue);
    await act(async () => detail.press(await detail.findByRole('button', { name: 'Reuse the admitted provider checkout' })));
    await expect(detail.getByText('Persisted review finding body.')).resolves.toBeDefined();
  });

  it('offers the saved Review as a tab only while the pull request has one', async () => {
    expect(AZURE_DEVOPS_TRIAGE_DESCRIPTOR.kinds[0]?.detailTabs).toContainEqual(expect.objectContaining({ kind: 'source', id: 'review' }));
    const { panel: _panel, ...direct } = FIXTURE.detailInput;
    const without = await mountDetail(direct as unknown as JsonValue);
    await expect(without.getByRole('tab', { name: 'Overview' })).resolves.toBeDefined();
    expect(await without.queryByRole('tab', { name: 'Review' })).toBeUndefined();
    for (const fixture of mounted.splice(0)) await fixture.dispose();
    const admittedReview = { reviewId: 'saved-review', roundOrdinal: 1 };
    const detail = await mountDetail({ ...direct, admittedReview } as unknown as JsonValue);
    await act(async () => detail.press(await detail.getByRole('tab', { name: 'Review' })));
    // This host has no Review reader, so the shared owner says so in its own words.
    await expect(detail.getByText('Review unavailable')).resolves.toBeDefined();
    const panel = await mountDetail({ ...FIXTURE.detailInput, panel: 'review', admittedReview } as unknown as JsonValue);
    await expect(panel.getByText('Review unavailable')).resolves.toBeDefined();
  });

  it('starts with the shared selection (nits unchecked) and posts the shared summary', async () => {
    extraProposals = [{
      id: 'azure-review-comment-nit',
      body: 'Spelling in the comment.',
      finding: { id: 'finding-nit', severity: 'nit', category: 'style', title: 'Spelling in the comment', summary: 'Spelling.' },
    }];
    const detail = await mountDetail(REVIEW_INPUT);
    await act(async () => detail.press(await detail.getByRole('button', { name: 'Publish review' })));
    await expect(detail.findByRole('checkbox', { name: 'Spelling in the comment' }))
      .resolves.toMatchObject({ state: { checked: false } });
    await expect(detail.getByRole('checkbox', { name: 'Please keep this branch explicit.' }))
      .resolves.toMatchObject({ state: { checked: true } });
    await act(async () => detail.press(await detail.getByRole('radio', { name: 'Comment' })));
    const field = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Review summary"]');
    expect(field).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'Keep the branch named before merging.');
      field!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await expect(detail.getByText('Preview of the summary on Azure DevOps')).resolves.toBeDefined();
    expect(recordedWrites()).toEqual([]);
    await act(async () => detail.press(await detail.getByRole('button', { name: 'Cancel' })));
    await act(async () => detail.press(await detail.getByRole('button', { name: 'Publish review' })));
    await expect(detail.getByText('Preview of the summary on Azure DevOps')).resolves.toBeDefined();
    await act(async () => detail.controls.press('Publish 1 comment'));
    const submitted = recordedWrites().at(-1) as { input: { publicationPlan: { entries: { happierCommentId: string }[]; verdict: { body: string } } } };
    expect(submitted.input.publicationPlan.entries.map((entry) => entry.happierCommentId)).toEqual(['azure-review-comment-1']);
    expect(submitted.input.publicationPlan.verdict.body).toContain('Keep the branch named before merging.');
    expect(submitted.input.publicationPlan.verdict.body).toContain('Reviewed with Happier');
  });

  it.each([undefined, 'Deleted reply body'])('replies to the latest live parent when a deleted reply body is %s', async (content) => {
    const projected = projectAzureThreadRows([{
      id: 7,
      status: 'active',
      comments: [{ id: 1, content: 'Please rename this' }, { id: 2, isDeleted: true, content }],
    }], AZURE_DETAIL_BOUNDS_V1);
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads]: { kind: 'threads', ...projected } as JsonValue };
    const detail = await mountDetail(REVIEW_INPUT);

    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await detail.press(await detail.getByRole('button', { name: 'Reply to thread 7' }));
    await detail.press(await detail.getByRole('radio', { name: 'Please keep this branch explicit.' }));
    await act(async () => detail.controls.press('Publish reply'));

    expect(recordedWrites().at(-1)).toMatchObject({
      action: {
        pluginId: AZURE_DEVOPS_PLUGIN_ID,
        localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.threadReply,
      },
      input: {
        threadId: 7,
        parentCommentId: 1,
        publicationPlan: {
          target: { subtarget: { kindId: 'review-thread', targetId: '7' } },
          baseRevision: null,
          headRevision: null,
          entries: [{ happierCommentId: 'azure-review-comment-1' }],
          verdict: null,
        },
      },
    });
  });

  it('rereads threads after publishing a reply and shows it on Activity', async () => {
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads]: THREADS_RESULT };
    nextResult = {
      kind: 'settled',
      publication: {
        publicationPlanId: 'P'.repeat(43),
        entries: [{
          happierCommentId: 'azure-review-comment-1',
          publicationCorrelationId: 'A'.repeat(43),
          outcome: { kind: 'published', externalRef: '7:2' },
        }],
        verdict: { kind: 'notRequested' },
      },
    };
    const detail = await mountDetail(REVIEW_INPUT);
    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await detail.press(await detail.getByRole('button', { name: 'Reply to thread 7' }));
    await detail.press(await detail.getByRole('radio', { name: 'Please keep this branch explicit.' }));
    const published = projectAzureThreadRows([{
      id: 7, status: 'active', comments: [
        { id: 1, content: 'Please rename this' },
        { id: 2, content: 'Please keep this branch explicit.' },
      ],
    }], AZURE_DETAIL_BOUNDS_V1);
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads]: { kind: 'threads', ...published } as JsonValue };

    await act(async () => detail.controls.press('Publish reply'));

    expect(recorded.filter(({ action }) => (action as { localId?: string }).localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads))
      .toHaveLength(2);
    await expect(detail.getByText(projectAzureThreadSubtitle(published.rows[0]!, 2))).resolves.toBeDefined();
  });

  it('requires reload after confirmed publication that could not be recorded', async () => {
    nextResult = {
      kind: 'settled',
      settlement: 'unrecorded',
      publication: {
        publicationPlanId: 'P'.repeat(43),
        entries: [{
          happierCommentId: 'azure-review-comment-1',
          publicationCorrelationId: 'A'.repeat(43),
          outcome: { kind: 'published', externalRef: '7:1' },
        }],
        verdict: { kind: 'notRequested' },
      },
      failure: { class: 'transient', code: 'recording-unavailable' },
    };
    const detail = await mountDetail(REVIEW_INPUT);
    await act(async () => detail.press(await detail.getByRole('button', { name: 'Publish review' })));
    await act(async () => detail.controls.press('Publish as new thread'));

    await expect(detail.getByText('Published on Azure DevOps, but Happier could not record it.')).resolves.toBeDefined();
    await expect(detail.getByText('Reload this entry before deciding whether to try again.')).resolves.toBeDefined();
    expect(detail.controls.presentation('Publish as new thread')?.disabled).toBe(true);
    expect(recordedWrites()).toHaveLength(1);
    expect(completedMutations).toBe(1);
  });

  it('offers no reply on a deleted Azure thread', async () => {
    const projected = projectAzureThreadRows([
      { id: 7, comments: [{ id: 1, content: 'A live thread' }] },
      { id: 8, isDeleted: true, comments: [{ id: 1, content: 'A deleted thread' }] },
    ], AZURE_DETAIL_BOUNDS_V1);
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads]: { kind: 'threads', ...projected } as JsonValue };
    const detail = await mountDetail(REVIEW_INPUT);
    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));

    await expect(detail.getByRole('button', { name: 'Reply to thread 7' })).resolves.toBeDefined();
    await expect(detail.queryByRole('button', { name: 'Reply to thread 8' })).resolves.toBeUndefined();
  });

  it('re-observes when a failed vote still left the confirmed review summary visible', async () => {
    nextResult = {
      kind: 'settled',
      publication: {
        publicationPlanId: 'P'.repeat(43),
        entries: [{
          happierCommentId: 'azure-review-comment-1',
          publicationCorrelationId: 'A'.repeat(43),
          outcome: { kind: 'published', externalRef: 'thread:41' },
        }],
        verdict: {
          publicationCorrelationId: 'V'.repeat(43),
          outcome: {
            kind: 'failed',
            code: 'azure-devops/server-error',
            externalRef: 'thread:42',
          },
        },
      },
    } as unknown as JsonValue;
    const detail = await mountDetail(REVIEW_INPUT);
    await act(async () => detail.press(await detail.getByRole('button', { name: 'Publish review' })));

    await act(async () => detail.controls.press('Publish 1 comment'));

    await expect(detail.queryByText(
      '1 comment was posted to Azure DevOps. Verdict not published. The review summary was published.',
    )).resolves.toBeDefined();
    expect(completedMutations).toBe(1);
  });

  it('re-observes and prevents a repeat when a success result is unreadable', async () => {
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads]: THREADS_RESULT };
    nextResult = { kind: 'unexpected-publication-result' } as unknown as JsonValue;
    const detail = await mountDetail(REVIEW_INPUT);
    await act(async () => detail.press(await detail.getByRole('button', { name: 'Publish review' })));

    await act(async () => detail.controls.press('Publish as new thread'));

    await expect(detail.queryByText('The publication result is unreadable')).resolves.toBeDefined();
    expect(detail.controls.presentation('Publish as new thread')?.disabled).toBe(true);
    expect(detail.controls.presentation('Publish 1 comment')?.disabled).toBe(true);
    expect(completedMutations).toBe(1);

    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await detail.press(await detail.getByRole('button', { name: 'Reply to thread 7' }));
    await detail.press(await detail.getByRole('radio', { name: 'Please keep this branch explicit.' }));
    await act(async () => detail.controls.press('Publish reply'));
    expect(detail.controls.presentation('Publish reply')?.disabled).toBe(true);
    expect(completedMutations).toBe(2);
  });
});

describe('the mounted Azure DevOps thread status', () => {
  it('sends the status alone for the thread it was opened from', async () => {
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads]: THREADS_RESULT };
    nextResult = { kind: 'applied', status: 'fixed' } as unknown as JsonValue;
    const detail = await mountDetail();

    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await detail.press(await detail.getByRole('button', { name: 'Set the status of thread 7' }));
    await detail.press(await detail.getByRole('radio', { name: 'Fixed' }));
    await act(async () => detail.controls.press('Set status'));

    expect(recordedWrites()).toEqual([{
      action: {
        pluginId: AZURE_DEVOPS_PLUGIN_ID,
        localId: AZURE_DEVOPS_TRIAGE_MUTATION_ACTION_IDS.threadStatus,
      },
      // The thread id and one status. No comment array and no thread context: this write says one
      // thing about one thread, and a field it did not need to send is one it could overwrite.
      input: {
        v: 1,
        instance: FIXTURE.detailInput.instance,
        localRef: LOCAL_REF,
        routingToken: ROUTING_TOKEN,
        threadId: '7',
        status: 'fixed',
      },
    }]);
    await expect(detail.queryByText('Azure DevOps confirmed this thread is now fixed.'))
      .resolves.toBeDefined();
    await expect(detail.getByText('On the pull request · Fixed')).resolves.toBeDefined();
    expect(recorded.filter(({ action }) => (action as { localId?: string }).localId === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads))
      .toHaveLength(1);
  });

  it('will not write a status nobody chose', async () => {
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads]: THREADS_RESULT };
    const detail = await mountDetail();

    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await detail.press(await detail.getByRole('button', { name: 'Set the status of thread 7' }));

    // Azure's six requestable statuses are all real intents and none of them is a safe guess, so
    // the control arrives unselected rather than pre-armed with one.
    await expect(Promise.resolve(detail.controls.presentation('Set status'))).resolves.toMatchObject({
      disabled: true,
    });
    expect(recordedWrites()).toHaveLength(0);
  });

  it('reports a status Azure answered success for and never applied', async () => {
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads]: THREADS_RESULT };
    nextResult = { kind: 'rejected', reason: 'fields-ignored', status: 'active' } as unknown as JsonValue;
    const detail = await mountDetail();

    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await detail.press(await detail.getByRole('button', { name: 'Set the status of thread 7' }));
    await detail.press(await detail.getByRole('radio', { name: 'Fixed' }));
    await act(async () => detail.controls.press('Set status'));

    // A `200` whose confirming read disagrees is a silently ignored property, and it is reported
    // rather than presented as done.
    await expect(detail.queryByText(
      'Azure DevOps answered success but this thread still reads active.',
    )).resolves.toBeDefined();
  });
});

describe('the mounted Azure DevOps detail read presentation', () => {
  it('refreshes the shared iteration snapshot, commits and threads through the Activity stream\'s one re-read', async () => {
    readResults = {
      [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readIterations]: ITERATIONS_RESULT,
      [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listCommits]: COMMITS_RESULT,
    };
    const detail = await mountDetail();
    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));
    await expect(detail.queryByText('Current change')).resolves.toBeDefined();

    await detail.press(await detail.getByRole('button', {
      name: 'Refresh page',
    }));

    const reads = recorded.map(({ action }) => (
      (action as Readonly<{ localId?: string }>).localId
    ));
    expect(reads.filter((id) => id === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readIterations))
      .toHaveLength(2);
    expect(reads.filter((id) => id === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listCommits))
      .toHaveLength(2);
    expect(reads.filter((id) => id === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads))
      .toHaveLength(2);
    // The page owns the one refresh; Activity leaves no second refresh beside its collections.
    await expect(detail.queryByRole('button', { name: 'Re-read this activity from Azure DevOps' })).resolves.toBeUndefined();
    await expect(detail.queryByRole('button', { name: 'Re-read the threads from Azure DevOps' })).resolves.toBeUndefined();
  });

  it('keeps last-known-good policy rows and names a failed warm refresh inline', async () => {
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies]: POLICIES_RESULT };
    const detail = await mountDetail();
    await detail.press(await detail.getByRole('tab', { name: 'Policies' }));
    await expect(detail.queryByText('approved · required')).resolves.toBeDefined();

    nextActionError = new PluginError({
      code: 'azure-refresh-failed',
      message: 'Azure became temporarily unavailable.',
    });
    await detail.press(await detail.getByRole('button', {
      name: 'Re-read the policies from Azure DevOps',
    }));

    await expect(detail.queryByText('approved · required')).resolves.toBeDefined();
    await expect(detail.queryByText('Showing what was read so far'))
      .resolves.toBeDefined();
  });

  it('retains the Files parsed walk and provider position across a tab leave and return', async () => {
    readResults = {
      [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readIterations]: ITERATIONS_RESULT,
      [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listIterationChanges]: CHANGES_RESULT,
      [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies]: POLICIES_RESULT,
    };
    const detail = await mountDetail();
    await detail.press(await detail.getByRole('tab', { name: 'Files' }));
    await expectFile('/src/retained.ts');
    await detail.press(await detail.getByRole('tab', { name: 'Policies' }));
    await detail.press(await detail.getByRole('tab', { name: 'Files' }));

    await expectFile('/src/retained.ts');
    expect(recorded.filter(({ action }) => (
      (action as Readonly<{ localId?: string }>).localId
        === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.listIterationChanges
    ))).toHaveLength(1);
  });

  it('expands one embedded thread by two until its first reply is visible without another provider read', async () => {
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads]: LONG_THREAD_RESULT };
    const detail = await mountDetail();

    await detail.press(await detail.getByRole('tab', { name: 'Activity' }));

    const row = (LONG_THREAD_RESULT as unknown as Readonly<{
      rows: readonly AzureProjectedThreadRowV1[];
    }>).rows[0];
    if (row === undefined) throw new Error('the long-thread fixture must contain one row');
    const fullyExpandedSubtitle = projectAzureThreadSubtitle(row, row.comments.length);
    await expect(detail.queryByText(fullyExpandedSubtitle)).resolves.toBeUndefined();

    let replyWindow = 2;
    while (replyWindow < row.comments.length) {
      const nextWindow = advanceAzureThreadReplyWindow(replyWindow, row.comments.length);
      await detail.press(await detail.getByRole('button', {
        name: `Show ${String(nextWindow - replyWindow)} earlier replies`,
      }));
      replyWindow = nextWindow;
    }

    expect(projectAzureThreadSubtitle(row, replyWindow)).toBe(fullyExpandedSubtitle);
    await expect(detail.queryByText(fullyExpandedSubtitle)).resolves.toBeDefined();
    expect(recorded.filter(({ action }) => (
      (action as Readonly<{ localId?: string }>).localId
        === AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readThreads
    ))).toHaveLength(1);
  });

  it('renders statuses, ordinary policies, and build validations as separate accessible sections', async () => {
    readResults = { [AZURE_DEVOPS_TRIAGE_DETAIL_ACTION_IDS.readPolicies]: POLICIES_RESULT };
    const detail = await mountDetail();

    await detail.press(await detail.getByRole('tab', { name: 'Policies' }));

    await expect(detail.getByRole('list', {
      name: 'Statuses reported against this Azure DevOps pull request',
    })).resolves.toMatchObject({
      role: 'list',
      name: 'Statuses reported against this Azure DevOps pull request',
    });
    await expect(detail.getByRole('list', {
      name: 'Policies for this Azure DevOps pull request',
    })).resolves.toMatchObject({
      role: 'list',
      name: 'Policies for this Azure DevOps pull request',
    });
    await expect(detail.getByRole('list', {
      name: 'Build validations for this Azure DevOps pull request',
    })).resolves.toMatchObject({
      role: 'list',
      name: 'Build validations for this Azure DevOps pull request',
    });
    await expect(detail.queryByText('approved · required')).resolves.toBeDefined();
    await expect(detail.queryByText('queued · optional')).resolves.toBeDefined();
  });
});
