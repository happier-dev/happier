// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  defineUiSurface,
  Tabs,
  usePluginHostApi,
  useReviewCommentProposalsForEntry,
} from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
  createPluginUiActionControlTestHost,
  createPluginUiTestkit,
  createSurfaceContextFixture,
  type PluginUiTestkit,
} from '@happier-dev/plugin-sdk/testing';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  readReviewPublicationVerdictKindsV1,
  ReviewPublicationPreviewInputV1Schema,
  ReviewPublicationPreviewOutputV1Schema,
} from '@happier-dev/protocol/reviews/reviewPublicationPreviewV1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TriageDetailSurfaceInputV1Schema } from '@happier-dev/triage-protocol/v1';
import {
  TriageEvidenceDisclosureProvider,
  TriagePostMutationCompletionProvider,
  type TriageSourcePanelCommandV1,
  type TriageSourcePanelOperationV1,
} from '@happier-dev/triage-sources/ui';
import { AzureReviewPublicationControls } from '../../../scm-azure-devops/src/ui/detail/reviewPublication.js';
import { projectBitbucketDetailOverview } from '../../../scm-bitbucket/src/triage/source/detail.js';
import { BitbucketMutationControls } from '../../../scm-bitbucket/src/ui/detail/mutations.js';
import { PullRequestReviewPublicationWrite } from '../../../scm-github/src/ui/detail/reviewPublicationControls.js';
import { GitlabMergeRequestPublicationControls } from '../../../scm-gitlab/src/ui/detail/reviewPublicationControls.js';
import { createTriageMountedUiActionHandler } from '../actions/mountedUi.js';
import { bindTriageMountedUiActions } from './mountedActions.js';
import { useTriageSourcePanelActionsV1 } from './useSourcePanelActions.js';
import { createTriageEphemeralSharedScopeFixture } from './window/ephemeralSharedScope.test-support.js';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
afterEach(async () => {
  for (const page of mounted.splice(0))
    await act(async () => {
      await page.dispose();
    });
});

const base = createTriageSourceV1Fixture().detailInput;
const revision = base.observation.snapshot.reviewRevision!;

function proposal(id: string, severity: 'blocker' | 'nit', title: string) {
  return {
    id,
    body: `${title}.`,
    bodyVersion: 1,
    serverRevision: 3,
    anchor: { kind: 'line', filePath: 'src/retry.ts', line: 12, side: 'after' },
    snapshot: {
      kind: 'text',
      selectedLines: ['return ready;'],
      beforeContext: [],
      afterContext: [],
      selectedLinesHash: 'selected-hash',
      contextWindowHash: 'context-hash',
      capturedAt: 1,
      fileLength: 20,
      source: 'committed',
      commitSha: revision.headSha,
      isUncommitted: false,
      isUntracked: false,
      truncated: false,
      hasBidiControls: false,
      likelyMinified: false,
      diffContext: {
        side: 'after',
        baseSha: revision.baseSha,
        headSha: revision.headSha,
      },
    },
    linkedRefs: [{ kind: 'pullRequest', url: base.observation.locator.webUrl }],
    state: 'proposed',
    finding: {
      id: `finding-${id}`,
      severity,
      category: 'correctness',
      title,
      summary: `${title}.`,
    },
  } as unknown as React.ComponentProps<
    typeof GitlabMergeRequestPublicationControls
  >['proposals']['proposals'][number];
}

const PROPOSALS = [
  proposal('c1', 'blocker', 'Timer survives a manual reconnect'),
  proposal('c2', 'nit', 'README example uses the old option name'),
];
const WALKTHROUGH_STOPS = [{ title: 'Retry ownership', explanationMarkdown: 'The new scheduler owns retries.' }];
type Forge = 'gitlab' | 'github' | 'bitbucket' | 'azure-devops';

/** The Publish sheet in the Triage detail's Reviews panel, with the real panel registry and mounted Action. */
async function mountPublishSheet(forge: Forge, firstPage: 'complete' | 'empty' | 'hasContinuation' = 'complete', answer?: JsonValue) {
  const source = { pluginId: `happier.scm.forge.${forge}`, localId: `${forge}-forge` };
  const input = TriageDetailSurfaceInputV1Schema.parse({
    ...base,
    panel: 'reviews',
    admittedReview: { reviewId: 'admitted-review', roundOrdinal: 1 },
    instance: { ...base.instance, instance: { ...base.instance.instance, source } },
    observation: {
      ...base.observation,
      entryRef: { ...base.observation.entryRef, source, kindId: forge === 'gitlab' ? 'merge-request' : 'pull-request' },
    },
  });
  const scope = createTriageEphemeralSharedScopeFixture();
  let commands: readonly TriageSourcePanelCommandV1[] = [];
  let page!: PluginUiTestkit;
  const proposalRequests: unknown[] = [];
  const publishedInputs: unknown[] = [];
  const actionControls = createPluginUiActionControlTestHost(async ({ input: prepared }) => {
    publishedInputs.push(prepared);
    return { ok: true, result: answer ?? { kind: 'rejected', reason: forge === 'azure-devops' ? 'head-advanced' : 'head_advanced' } };
  });

  function SheetPublication() {
    const [open, setOpen] = React.useState(true);
    return forge === 'azure-devops'
      ? <AzureReviewPublicationControls input={input} open={open} onOpenChange={setOpen} />
      : <LiftedProposalsPublication open={open} setOpen={setOpen} />;
  }
  /** GitHub and GitLab read the proposals beside their other review controls and pass them in. */
  function LiftedProposalsPublication({ open, setOpen }: Readonly<{ open: boolean; setOpen: (open: boolean) => void }>) {
    const proposals = useReviewCommentProposalsForEntry({
      reviewId: input.admittedReview?.reviewId,
      linkedSessionIds: input.linkedSessions.map(session => session.sessionId),
      entry: { kind: 'pullRequest', url: input.observation.locator.webUrl },
    });
    return forge === 'gitlab'
      ? <GitlabMergeRequestPublicationControls input={input} proposals={proposals} open={open} onOpenChange={setOpen} />
      : <PullRequestReviewPublicationWrite
          input={input} publicationProposals={proposals} open={open} onOpenChange={setOpen}
          capabilities={{ kind: 'loading' }}
        />;
  }
  // What an agent's current-context command runs: the declared mounted Action, parsing its declared input.
  const invoke = (operation: TriageSourcePanelOperationV1) =>
    createTriageMountedUiActionHandler()(
      { mountId: 'detail', operation },
      {
        plugin: { id: 'happier.triage', version: '0.0.0' },
        contribution: {
          id: 'ui/mounted-v1',
          qualifiedId: 'happier.triage/actions/ui/mounted-v1',
        },
        invocationSurface: 'agent',
        signal: new AbortController().signal,
        ui: page.context.hostApi,
        ephemeralSharedScope: scope,
      },
    );
  function Surface() {
    const hostApi = usePluginHostApi();
    const panelActions = useTriageSourcePanelActionsV1(
      scope,
      'detail',
      'entry',
      true,
      hostApi,
    );
    commands = panelActions.commands;
    React.useLayoutEffect(
      () =>
        bindTriageMountedUiActions(scope, 'detail', async () => ({
          status: 'unavailable',
        })),
      [],
    );
    return (
      <TriageEvidenceDisclosureProvider
        disclosure={{
          available: false,
          disclose: async () => ({ kind: 'inert' }),
          panelActions: panelActions.actions,
        }}
      >
        <TriagePostMutationCompletionProvider onComplete={async () => {}}>
          <Tabs
            value="reviews"
            onValueChange={() => {}}
            ariaLabel="Merge request"
          >
            <Tabs.Item value="reviews" title="Reviews">
              {forge === 'bitbucket' ? <BitbucketMutationControls
                input={input} overview={{
                  ...projectBitbucketDetailOverview(input), state: { presentation: 'active', nativeLabel: null },
                }}
              /> : <SheetPublication />}
            </Tabs.Item>
          </Tabs>
        </TriagePostMutationCompletionProvider>
      </TriageEvidenceDisclosureProvider>
    );
  }
  await act(async () => {
    page = await createPluginUiTestkit({
      identity: { instanceId: 'publish-draft', mountNonce: 'publish-draft' },
      authorPlugin: { id: source.pluginId, version: '0.0.0' },
      surface: defineUiSurface(() => <Surface />),
      surfaceContext: createSurfaceContextFixture(),
      launchInput: input,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        actionControl: actionControls.handler,
        // The admitted round's saved Walkthrough and canonical Review comment window, as host Resources carry them.
        readResource: async ({ resource }) => {
          if (typeof resource !== 'string' && 'hostRead' in resource && resource.hostRead === 'reviews.comments.list') {
            const query = resource.input as { reviewId: string };
            const pageIndex = proposalRequests.length;
            proposalRequests.push({ ...query, ...(pageIndex > 0 ? { continuation: true } : {}) });
            const value = firstPage === 'empty' && pageIndex === 0
              ? {
                status: 'loaded',
                comments: [{ ...PROPOSALS[0], linkedRefs: [{ kind: 'pullRequest', url: 'https://example.test/another/pr' }] }],
                cursor: 'next',
              }
              : {
                status: 'loaded', comments: PROPOSALS,
                cursor: firstPage === 'hasContinuation' ? 'next' : null,
                loadingMore: firstPage === 'hasContinuation' && pageIndex > 0,
              };
            return {
              contentType: 'application/json',
              digest: `sha256:${String(pageIndex + 1).repeat(64)}`,
              bytes: new TextEncoder().encode(JSON.stringify(value)),
            };
          }
          return {
            contentType: 'application/json',
            digest: `sha256:${'1'.repeat(64)}`,
            bytes: new TextEncoder().encode(JSON.stringify({
              roundRevision: { roundOrdinal: 1, reviewedHead: revision.headSha },
              roundWalkthrough: { roundOrdinal: 1, stops: WALKTHROUGH_STOPS },
            })),
          };
        },
        executeAction: async ({ action, input: request }) => {
          const id = typeof action === 'string' ? action : action.localId;
          if (id === 'reviews.comments.list') {
            const query = request as { reviewId: string; cursor?: string };
            proposalRequests.push(query);
            if (firstPage === 'empty' && query.cursor === undefined) return {
              items: [{ ...PROPOSALS[0], linkedRefs: [{ kind: 'pullRequest', url: 'https://example.test/another/pr' }] }],
              cursor: 'next',
            };
            return { items: PROPOSALS, cursor: null };
          }
          // The shared publication preview the sheets read: the admitted round still matches the observed head.
          if (id === REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1) {
            const { roundOrdinal, headRevision, commentIds } = ReviewPublicationPreviewInputV1Schema.parse(request);
            return ReviewPublicationPreviewOutputV1Schema.parse({
              status: 'current', roundOrdinal, reviewedHead: headRevision,
              supportedVerdicts: [...readReviewPublicationVerdictKindsV1(undefined)], commentIds,
              findings: PROPOSALS.filter(row => commentIds.includes(row.id)).map(row => ({
                title: row.finding!.title, severity: row.finding!.severity, happierCommentId: row.id,
              })),
              walkthrough: WALKTHROUGH_STOPS,
            });
          }
          if (id === 'ui/mounted-v1')
            return await invoke(
              (request as { operation: TriageSourcePanelOperationV1 })
                .operation,
            );
          return {
            kind: 'unavailable',
            failure: { class: 'transient', code: 'fixture-unused' },
          };
        },
      },
    });
  });
  mounted.push(page);
  // Bitbucket's controls own their closed state, so the person's button opens its sheet.
  if (forge === 'bitbucket') await act(async () => {
    await page.press(await page.getByRole('button', { name: 'Publish review' }));
  });
  return { page, invoke, proposalRequests, actionControls, publishedInputs, commands: () => commands };
}

describe('the Publish sheet draft as agent Actions', () => {
  it.each(['gitlab', 'github', 'bitbucket', 'azure-devops'] as const)('edits the same mounted publication draft on %s', async (forge) => {
    const sheet = await mountPublishSheet(forge);
    const finding = (proposalId: string) =>
      sheet
        .commands()
        .find(
          (row) =>
            row.operation.kind === 'setPublicationFindingIncluded' &&
            row.operation.proposalId === proposalId,
        );
    await vi.waitFor(() => expect(finding('c1')?.operation).toMatchObject({ included: false }));
    expect(sheet.proposalRequests).toEqual([expect.objectContaining({ reviewId: 'admitted-review' })]);
    expect(sheet.proposalRequests[0]).not.toHaveProperty('sessionId');
    expect(finding('c2')?.operation).toMatchObject({ included: true });

    await act(async () => {
      expect(await sheet.invoke(finding('c1')!.operation)).toEqual({
        status: 'applied',
      });
    });
    await act(async () => {
      expect(await sheet.invoke(finding('c2')!.operation)).toEqual({
        status: 'applied',
      });
    });
    expect(finding('c1')?.operation).toMatchObject({ included: true });
    expect(finding('c2')?.operation).toMatchObject({ included: false });
    await expect(sheet.page.getByRole('checkbox', { name: 'Timer survives a manual reconnect' }))
      .resolves.toMatchObject({ state: { checked: false } });
    await expect(sheet.page.getByRole('checkbox', { name: 'README example uses the old option name' }))
      .resolves.toMatchObject({ state: { checked: true } });

    // Once a verdict carries a summary, the walkthrough fold has its command too, through the same Action.
    await changeVerdictAndSummary(sheet);
    const walkthrough = () => sheet.commands().find((row) => row.operation.kind === 'setPublicationWalkthroughIncluded');
    await vi.waitFor(() => expect(walkthrough()?.operation).toMatchObject({ included: false }));
    const submit = async () => {
      await act(async () => { await sheet.actionControls.press('Publish 1 comment'); });
      const payload = sheet.publishedInputs.at(-1);
      expect(payload).toMatchObject({
        publicationPlan: { entries: [{ happierCommentId: 'c2' }], verdict: { kind: 'comment' } },
      });
      return (payload as { publicationPlan: { verdict: { body: string } } }).publicationPlan.verdict.body;
    };
    await act(async () => {
      expect(await sheet.invoke({ kind: 'setPublicationSummary', summary: 'A verdict with evidence.' }))
        .toEqual({ status: 'applied' });
    });
    expect(await submit()).toContain('Retry ownership');
    await act(async () => { expect(await sheet.invoke(walkthrough()!.operation)).toEqual({ status: 'applied' }); });
    expect(await submit()).not.toContain('Retry ownership');
    expect(sheet.publishedInputs).toHaveLength(2);
    await expect(sheet.page.getByRole('switch', { name: 'Include the walkthrough' }))
      .resolves.toMatchObject({ state: { checked: false } });
    expect(walkthrough()?.operation).toMatchObject({ included: true });
    expect(sheet.proposalRequests).toHaveLength(1);
    await act(async () => { await sheet.page.press(await sheet.page.getByRole('button', { name: 'Cancel' })); });
    expect(sheet.commands()).toEqual([]);
    await expect(sheet.invoke({ kind: 'setPublicationSummary', summary: 'After closing' }))
      .resolves.toEqual({ status: 'unavailable' });
  });

  it.each(['gitlab', 'github', 'bitbucket', 'azure-devops'] as const)('continues past an empty matching proposals page on %s', async (forge) => {
    const label = 'Read more';
    const draft = await mountPublishSheet(forge, 'empty');
    await vi.waitFor(() => expect(draft.proposalRequests).toHaveLength(1));
    await draft.page.getByRole('button', { name: label });
    expect(draft.commands().some(row => row.operation.kind === 'setPublicationFindingIncluded')).toBe(false);
    const command = draft.commands().find(row => row.title === label);
    expect(command).toBeDefined();
    await act(async () => {
      expect(await draft.invoke(command!.operation)).toEqual({ status: 'applied' });
    });
    await vi.waitFor(() => expect(draft.commands().some(row => row.operation.kind === 'setPublicationFindingIncluded')).toBe(true));
    expect(draft.proposalRequests).toEqual([
      expect.objectContaining({ reviewId: 'admitted-review' }),
      expect.objectContaining({ reviewId: 'admitted-review', continuation: true }),
    ]);
    const clicked = await mountPublishSheet(forge, 'empty');
    await act(async () => { await clicked.page.press(await clicked.page.getByRole('button', { name: label })); });
    await vi.waitFor(() => expect(clicked.proposalRequests).toEqual(draft.proposalRequests));
  });

  it('keeps the findings and blocks Publish while Read more is busy', async () => {
    const sheet = await mountPublishSheet('gitlab', 'hasContinuation');
    const publish = () => sheet.actionControls.presentation('Publish 1 comment');
    await changeVerdictAndSummary(sheet);
    await vi.waitFor(() => {
      expect(publish()).toBeDefined();
      expect(publish()?.disabled).toBeFalsy();
    });
    const more = await sheet.page.getByRole('button', { name: 'Read more' });
    await act(async () => { await sheet.page.press(more); });
    await expect(sheet.page.getByRole('button', { name: 'Read more', state: { busy: true } })).resolves.toBeDefined();
    await expect(sheet.page.getByRole('checkbox', { name: 'Timer survives a manual reconnect' })).resolves.toBeDefined();
    await vi.waitFor(() => expect(publish()).toMatchObject({ disabled: true }));
    expect(sheet.proposalRequests).toEqual([{ reviewId: 'admitted-review' }, { reviewId: 'admitted-review', continuation: true }]);
  });

  it.each([
    ['github', false],
    ['gitlab', true],
    ['bitbucket', false],
    ['azure-devops', true],
  ] as const)('edits the visible verdict and summary on %s', async (forge, offersNoVerdict) => {
    const sheet = await mountPublishSheet(forge);
    await changeVerdictAndSummary(sheet);
    await act(async () => {
      expect(await sheet.invoke({ kind: 'setPublicationVerdict', verdict: 'requestChanges' })).toEqual({ status: 'applied' });
      expect(await sheet.invoke({ kind: 'setPublicationVerdict', verdict: 'none' }))
        .toEqual({ status: offersNoVerdict ? 'applied' : 'rejected' });
    });
    await expect(sheet.page.getByRole('radio', { name: offersNoVerdict ? 'No verdict' : 'Request changes' }))
      .resolves.toMatchObject({ state: { checked: true } });
  });
});

const FORGE_NAMES = { gitlab: 'GitLab', github: 'GitHub', bitbucket: 'Bitbucket', 'azure-devops': 'Azure DevOps' } as const;

describe('the Publish step after its answer', () => {
  const published = { kind: 'published', externalRef: 'https://example.test/comment/1' };
  const settled = (forge: Forge, verdict: JsonValue): JsonValue => ({ kind: 'settled', ...(forge === 'gitlab' ? { preexistingDraftCount: 0 } : {}), publication: {
    publicationPlanId: 'P'.repeat(43),
    entries: [{ happierCommentId: 'c1', publicationCorrelationId: 'A'.repeat(43), outcome: published }],
    verdict: { publicationCorrelationId: 'V'.repeat(43), outcome: verdict },
  } });

  it.each(['gitlab', 'github', 'bitbucket', 'azure-devops'] as const)('ends with its result in sight and nothing left to post twice on %s', async (forge) => {
    const sheet = await mountPublishSheet(forge, 'complete', settled(forge, published));
    await changeVerdictAndSummary(sheet);
    await act(async () => { await sheet.invoke({ kind: 'setPublicationSummary', summary: 'Ready to merge.' }); });
    await act(async () => { await sheet.actionControls.press('Publish 1 comment'); });

    await expect(sheet.page.queryByRole('textbox', { name: 'Review summary' })).resolves.toBeUndefined();
    expect(document.body.textContent).toContain('Review published');
    expect(document.body.textContent).toContain(`1 comment was posted to ${FORGE_NAMES[forge]}.`);
    // Nothing is left to post, so the way back in counts nothing.
    expect(document.body.textContent).not.toMatch(/0 of \d+ findings/u);
    // Every service posts the saved finding the same way, not its raw text.
    expect(sheet.publishedInputs.at(-1)).toMatchObject({ publicationPlan: { entries: [{
      body: expect.stringContaining('**Blocker · Timer survives a manual reconnect**'),
    }] } });
    await act(async () => { await sheet.page.press(await sheet.page.getByRole('button', { name: 'Publish review' })); });
    await expect(sheet.page.getByRole('checkbox', { name: 'Timer survives a manual reconnect' }))
      .resolves.toMatchObject({ state: { checked: false } });
    // Where a review may go without a verdict, the summary returns with one.
    if (await sheet.page.queryByRole('radio', { name: 'No verdict' }) !== undefined) {
      await act(async () => { await sheet.invoke({ kind: 'setPublicationVerdict', verdict: 'comment' }); });
    }
    await expect(sheet.page.getByRole('textbox', { name: 'Review summary' })).resolves.toMatchObject({ value: '' });
  });

  it.each(['gitlab', 'github', 'bitbucket', 'azure-devops'] as const)('keeps the draft and drops only what was published on %s', async (forge) => {
    const sheet = await mountPublishSheet(forge, 'complete', settled(forge, { kind: 'failed', code: 'forge/refused' }));
    await changeVerdictAndSummary(sheet);
    await act(async () => { await sheet.invoke({ kind: 'setPublicationSummary', summary: 'Ready to merge.' }); });
    await act(async () => { await sheet.actionControls.press('Publish 1 comment'); });

    await expect(sheet.page.getByRole('textbox', { name: 'Review summary' })).resolves.toMatchObject({ value: 'Ready to merge.' });
    await expect(sheet.page.getByRole('checkbox', { name: 'Timer survives a manual reconnect' }))
      .resolves.toMatchObject({ state: { checked: false } });
    expect(document.body.textContent).toContain('Review partially published');
  });
});

async function changeVerdictAndSummary(sheet: Awaited<ReturnType<typeof mountPublishSheet>>) {
  const operation = { kind: 'setPublicationVerdict', verdict: 'approve' } as const;
  expect(sheet.commands().map((row) => row.operation)).toContainEqual(operation);
  await act(async () => {
    expect(await sheet.invoke(operation)).toEqual({ status: 'applied' });
  });
  await expect(sheet.page.getByRole('radio', { name: 'Approve' }))
    .resolves.toMatchObject({ state: { checked: true } });

  const summary = '**Retry ownership**\n\nThe scheduler now owns retries.';
  await act(async () => {
    expect(await sheet.invoke({ kind: 'setPublicationSummary', summary: 'Draft to replace' })).toEqual({ status: 'applied' });
    expect(await sheet.invoke({ kind: 'setPublicationSummary', summary })).toEqual({ status: 'applied' });
  });
  await expect(sheet.page.getByRole('textbox', { name: 'Review summary' })).resolves.toMatchObject({ value: summary });
  const clear = { kind: 'setPublicationSummary', summary: '' } as const;
  expect(sheet.commands().map((row) => row.operation)).toContainEqual(clear);
  await act(async () => {
    expect(await sheet.invoke(clear)).toEqual({ status: 'applied' });
    expect(await sheet.invoke({ kind: 'setPublicationVerdict', verdict: 'comment' })).toEqual({ status: 'applied' });
  });
  await expect(sheet.page.getByRole('textbox', { name: 'Review summary' })).resolves.toMatchObject({ value: '' });
  await expect(sheet.page.getByRole('radio', { name: 'Comment' }))
    .resolves.toMatchObject({ state: { checked: true } });
}
