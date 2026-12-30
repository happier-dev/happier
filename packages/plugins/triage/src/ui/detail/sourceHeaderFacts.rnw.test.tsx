// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createPluginTestkit, createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
  readReviewPublicationVerdictKindsV1, ReviewPublicationPreviewInputV1Schema, ReviewPublicationPreviewOutputV1Schema,
} from '@happier-dev/protocol/reviews/reviewPublicationPreviewV1';
import { HappierPageBarFrameProvider } from '../../../../../plugin-ui/src/presentation/layout/pageBarFrame.js';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import {
  TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1,
  TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1, TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1,
  MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1, TriageDetailSurfaceInputV1JsonSchema, type TriageConfiguredSourceInstanceV1,
} from '@happier-dev/triage-protocol/v1';
import { AZURE_DEVOPS_PLUGIN } from '../../../../scm-azure-devops/src/manifest.js';
import { AZURE_DEVOPS_PULL_REQUEST_EVENT_ID } from '../../../../scm-azure-devops/src/events.js';
import { AZURE_DEVOPS_TRIAGE_ACTION_IDS } from '../../../../scm-azure-devops/src/triage/actions.js';
import { AZURE_DEVOPS_CONNECTED_ACCOUNT_ID, AZURE_DEVOPS_TRIAGE_DESCRIPTOR, AZURE_DEVOPS_TRIAGE_PURPOSE } from '../../../../scm-azure-devops/src/triage/descriptor.js';
import { encodeAzureSourceConfiguration } from '../../../../scm-azure-devops/src/triage/configuration.js';
import { buildAzureCollisionScope } from '../../../../scm-azure-devops/src/triage/identity.js';
import { normalizeAzureDevOpsBaseUrl } from '../../../../scm-azure-devops/src/triage/origin.js';
import { renderSurface as renderAzure } from '../../../../scm-azure-devops/src/ui/renderSurface.js';
import { GITLAB_EVENT_LOCAL_IDS } from '../../../../scm-gitlab/src/events.js';
import { GITLAB_PLUGIN } from '../../../../scm-gitlab/src/manifest.js';
import { GITLAB_TRIAGE_ACTION_IDS, GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../../scm-gitlab/src/triage/contribution.js';
import { createStubGitlabTransport, gitlabTestConfiguredInstance, GITLAB_TEST_COLLISION_SCOPE, GITLAB_TEST_ORIGIN } from '../../../../scm-gitlab/src/triage/testkit/gitlabTriage.test-support.js';
import { renderSurface as renderGitlab } from '../../../../scm-gitlab/src/ui/renderSurface.js';
import { readTriageEntryDetail } from '../../actions/readEntryDetail.js';
import { TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1, TriageReadSourceSessionLinksInputV1Schema } from '../../actions/sessionLinksProtocol.js';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, TriageReadEntryDetailInputV1Schema } from '../../actions/entryDetailProtocol.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryInputV1Schema } from '../../actions/reobserveEntryProtocol.js';
import { reobserveTriageEntry } from '../../actions/reobserveEntry.js';
import type { TriageAdmittedSourceV1 } from '../../actions/listEntries.js';
import { toTriageWireObservation } from '../../projection/listWindowWire.js';
import { createTestkitCorpusCollections } from '../../corpus/testkit/corpusCollections.test-support.js';
import { administerConfiguredSourceInstance } from '../../corpus/configuration/administerConfiguredSourceInstance.js';
import { createTestkitSourceSessionRelations } from '../../sessions/testkit/entrySessionTestkit.test-support.js';
import { createTriageEphemeralSharedScopeFixture } from '../window/ephemeralSharedScope.test-support.js';
import { projectTriageWindowRow } from '../marks/pinnedRows.js';
import { TRIAGE_UNREAD_ACTIONS_V1 } from '../actions/actionsCommand.js';
import type { TriageMountedActionsV1 } from '../actions/useTriageActions.js';
import { TriageDetailRegion } from './region.js';
import { useTriagePostMutationRow } from './useTriagePostMutationRow.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const actions: TriageMountedActionsV1 = { read: TRIAGE_UNREAD_ACTIONS_V1, revision: null, actions: [],
  loaded: false, busy: false, notice: null, unavailableReason: null, retry() {},
  resolveForExecution: async () => ({ status: 'missing' }), administer: async () => null };
const lanes = Object.freeze([]);

function gitlabFixture() {
  const route = 'group/subgroup/project';
  let checksReads = 0;
  let reviewReads = 0;
  const transport = createStubGitlabTransport({ respond: request => {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path.endsWith('/user')) return { status: 200, body: { id: 41, username: 'viewer' } };
    if (path.endsWith('/merge_requests/7')) return { status: 200, body: {
      id: 700, project_id: 3, iid: 7, diff_refs: { base_sha: 'b'.repeat(40), head_sha: 'a'.repeat(40) }, references: { full: route + '!7' }, title: 'Change 7',
      web_url: `${GITLAB_TEST_ORIGIN}/${route}/-/merge_requests/7`,
      state: 'opened', draft: false, sha: 'a'.repeat(40), author: { username: 'author' },
      source_branch: 'feature', target_branch: 'main', detailed_merge_status: 'mergeable', reviewers: [],
    } };
    if (path.endsWith('/pipelines')) {
      // Opening row metadata asks for just the newest pipeline status.
      if (url.searchParams.get('per_page') !== '1') checksReads += 1;
      return { status: 200, body: [] };
    }
    if (path.endsWith('/approvals')) {
      reviewReads += 1;
      return { status: 200, body: { approvals_required: 1, approvals_left: 0,
        approved_by: [{ user: { username: 'reviewer-one' } }] } };
    }
    if (path.endsWith('/diffs') || path.endsWith('/notes') || path.endsWith('/discussions')) return { status: 200, body: [] };
    return { status: 403, body: {} };
  } });
  return {
    module: GITLAB_PLUGIN, descriptor: GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1, render: renderGitlab,
    get: GITLAB_TRIAGE_ACTION_IDS.get, instance: gitlabTestConfiguredInstance(),
    localRef: { kindId: 'merge-request', collisionScope: GITLAB_TEST_COLLISION_SCOPE, entryId: '7' },
    route, services: { http: transport.context.services.http, connectedAccounts: transport.context.services.connectedAccounts },
    eventLocalId: GITLAB_EVENT_LOCAL_IDS.pullRequestLifecycle, number: 7,
    repositoryInput: { baseUrl: GITLAB_TEST_ORIGIN, repository: route },
    status: 'Mergeable', checks: 'No checks', body: 'Author',
    reviewer: 'reviewer-one', checksPanel: 'No pipelines', checksReads: () => checksReads, reviewReads: () => reviewReads,
    complete: null,
  };
}

function azureFixture() {
  const base = 'https://dev.azure.com/QACollection';
  let checksReads = 0;
  let status = 'active';
  const normalized = normalizeAzureDevOpsBaseUrl(base);
  if (!normalized.ok) throw new Error('Invalid Azure fixture base');
  const repository = { id: 'f4b7c1a2-3d4e-4f50-9a6b-7c8d9e0f1a2b', name: 'gateway', webUrl: `${base}/Payments/_git/gateway`,
    project: { id: '5feb1c2d-3e4f-4a5b-8c9d-0e1f2a3b4c5d', name: 'Payments' } };
  const collisionScope = buildAzureCollisionScope({ origin: normalized.origin, repositoryId: repository.id });
  if (collisionScope === null) throw new Error('Invalid Azure fixture scope');
  const source = { pluginId: AZURE_DEVOPS_PLUGIN.manifest.id, localId: 'azure-devops-forge' };
  const account = { service: { pluginId: source.pluginId, localId: AZURE_DEVOPS_CONNECTED_ACCOUNT_ID }, accountId: 'account-1' };
  const instance: TriageConfiguredSourceInstanceV1 = { v: 1,
    instance: { source, sourceInstanceId: '2f1c9c4e-8c1f-4a53-9c2a-4c9a7b1d3e05' }, localInstanceKey: base,
    binding: { purpose: AZURE_DEVOPS_TRIAGE_PURPOSE, account }, configuration: encodeAzureSourceConfiguration(normalized.origin), locator: { v: 1, displayLabel: "QACollection" } };
  const viewer = { id: 'a0d31c2e-4f50-4a6b-8c7d-9e0f1a2b3c4d', displayName: 'Ada' };
  const connectedAccounts = {
    async listAccounts() {
      return { status: 'complete' as const, accounts: [{ account, displayName: 'Azure fixture', state: 'connected' as const,
        connectedAccountOrigins: ['https://dev.azure.com'], connectedAccountBases: [base] }] };
    },
    async getBinding() {
      return { purpose: AZURE_DEVOPS_TRIAGE_PURPOSE, service: account.service, account, target: { kind: 'account' as const, displayName: 'Azure fixture' } };
    },
    async materializeListedAccount() { return { kind: 'httpHeaders' as const, headers: { authorization: 'Basic test-only' } }; },
  };
  const page = (value: readonly unknown[]) => ({ count: value.length, value });
  const http = { async request({ url }: { url: string }) {
    const path = new URL(url).pathname.toLowerCase();
    let body: unknown;
    if (path.endsWith('/connectiondata')) body = { authenticatedUser: viewer, deploymentType: 'hosted' };
    else if (path.endsWith('/pullrequests/22')) body = {
      pullRequestId: 22, repository, title: 'Change 22', status, isDraft: false, createdBy: viewer,
      creationDate: '2026-08-01T10:00:00Z', sourceRefName: 'refs/heads/feature', targetRefName: 'refs/heads/main',
      mergeStatus: 'succeeded', supportsIterations: true, lastMergeSourceCommit: { commitId: 'a'.repeat(40) },
      lastMergeTargetCommit: { commitId: 'b'.repeat(40) }, reviewers: [],
    };
    else if (path.endsWith('/iterations')) body = page([{ id: 1 }]);
    else if (path.endsWith('/changes')) body = { changeEntries: [{ changeTrackingId: 1, changeType: 'edit', item: { path: '/src/a.ts' } }] };
    else if (path.endsWith('/evaluations')) {
      checksReads += 1;
      body = page([{ evaluationId: 'build-1', status: 'rejected',
        configuration: { isBlocking: true, type: { id: 'aaaaaaaa-0000-0000-0000-000000000000', displayName: 'Build gate' } } }]);
    }
    else if (path.endsWith('/statuses')) body = page([]);
    else throw new Error('Unexpected Azure fixture request ' + path);
    return { status: 200, finalUrl: url, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) };
  } };
  return {
    module: AZURE_DEVOPS_PLUGIN, descriptor: AZURE_DEVOPS_TRIAGE_DESCRIPTOR, render: renderAzure,
    get: AZURE_DEVOPS_TRIAGE_ACTION_IDS.get, instance,
    localRef: { kindId: 'pull-request', collisionScope, entryId: '22' },
    route: 'QACollection/Payments/gateway', services: { http, connectedAccounts },
    eventLocalId: AZURE_DEVOPS_PULL_REQUEST_EVENT_ID, number: 22,
    repositoryInput: { baseUrl: normalized.origin.baseUrl, project: repository.project.id,
      repository: repository.id, changes: 'sourceBranch' },
    status: 'Succeeded', checks: '1 failing', body: 'Build gate', reviewer: 'Not available from this source',
    checksPanel: 'Policy evaluations', checksReads: () => checksReads, reviewReads: null,
    complete: () => { status = 'completed'; },
  };
}

describe('mounted change-request header and Overview', () => {
  it.each([
    ['GitLab without a linked Session', gitlabFixture, 'composer'],
    ['GitLab with more linked Sessions than the detail page carries', gitlabFixture, 'many-sessions'],
    ['Azure DevOps without a linked Session', azureFixture, 'composer'],
    ['Azure DevOps with a linked Session', azureFixture, 'session'],
    ['GitLab with a finished Review', gitlabFixture, 'review'],
    ['Azure DevOps with a finished Review on a phone', azureFixture, 'review', true],
    ['GitLab', gitlabFixture, null],
    ['Azure DevOps', azureFixture, null],
  ] as const)('uses the settled %s detail facts and available actions', async (_name, fixture, automation, pushed = false) => {
    const provider = fixture();
    const instance = { ...provider.instance, locator: { v: 1 as const, displayLabel: provider.route } };
    const source = instance.instance.source;
    const entryRef = { ...provider.localRef, source };
    const selection = { sectionId: null, entryRef, sourceInstanceId: instance.instance.sourceInstanceId,
      lastKnownLocator: { v: 1 as const, routingToken: provider.route } };
    const kit = await createPluginTestkit({ manifest: provider.module.manifest, module: provider.module, services: provider.services });
    const protocol = { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 };
    const custody = { kind: 'development' as const, registeredRootId: 'fixture' };
    const target = { pluginId: 'happier.triage', occurrenceId: 'triage-open', sourceCustody: custody };
    const contributor = { pluginId: source.pluginId, contributionId: source.localId, occurrenceId: 'source-open', sourceCustody: custody };
    const point = { pointId: TRIAGE_SOURCES_CONTRIBUTION_POINT_ID_V1, protocol };
    const get = { point, contributor, role: 'get', action: { pluginId: source.pluginId, localId: provider.get } };
    const detailSurface = { point, contributor, role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, presentation: 'content' as const };
    const admitted = [{ contributor, descriptor: provider.descriptor, operations: { get } }] as unknown as readonly TriageAdmittedSourceV1[];
    const corpus = createTestkitCorpusCollections();
    const { instance: _ref, ...draft } = instance;
    await administerConfiguredSourceInstance({ collections: corpus.collections, source,
      declaredPurpose: instance.binding.purpose, request: { kind: 'create', draft: { ...draft, keyStability: 'stable' } }, nowMs: 1,
      mintSourceInstanceId: () => instance.instance.sourceInstanceId });
    const relations = createTestkitSourceSessionRelations({ collections: corpus.collections, contributions: admitted });
    const sessionCount = automation === 'many-sessions' ? MAX_TRIAGE_LINKED_SESSIONS_PAGE_SIZE_V1 + 1
      : automation === 'session' ? 2 : 0;
    const sessionIds = Array.from({ length: sessionCount }, (_, index) => `session-pr-${index}`);
    if (sessionIds.length > 0) {
      const clock = vi.spyOn(Date, 'now');
      try {
        for (const [index, sessionId] of sessionIds.entries()) {
          clock.mockReturnValue(2_000 + index);
          await expect(relations.write({ entryRef, sessionId, sourceInstanceId: selection.sourceInstanceId,
            display: { locator: selection.lastKnownLocator, scopeLabel: provider.route }, linked: true }))
            .resolves.toMatchObject({ status: 'linked' });
        }
      } finally {
        clock.mockRestore();
      }
    }
    const openAutomationEvent = vi.fn();
    let reread!: () => unknown;
    function Open() {
      const [tab, setTab] = React.useState('overview');
      const [session, setSession] = React.useState<string | null>(null);
      const detail = useTriagePostMutationRow(null, lanes, selection);
      reread = detail.completePostMutation;
      if (detail.row === null) return <Text value="Opening change request" />;
      return <HappierPageBarFrameProvider><TriageDetailRegion row={detail.row} pushed={pushed} rows={[detail.row]} lanes={lanes}
        completePostMutation={detail.completePostMutation} exactRead={detail.exactRead} connectionLabel="Fixture"
        tabSelection={{ value: tab, onChange: setTab }}
        sessionSelection={{ value: session, onChange: setSession, onAvailableSessionsChange() {}, onLoadMore() {} }}
        admittedInstance={instance} target={{ kind: 'entry', ...selection }} actions={actions} originComposer={null}
        pin={{ row: projectTriageWindowRow(detail.row, new Map()), handlers: { busyKey: null, unavailableReason: null, onSetPinned() {} } }} /></HappierPageBarFrameProvider>;
    }
    let context!: Parameters<typeof renderAzure>[0];
    const surface = defineUiSurface(renderContext => { context = renderContext; return <Open />; });
    const renderer = { id: 'source-detail', kind: 'declarative' as const, root: { kind: 'text' as const, text: 'Source detail' } };
    const contributorManifest = definePlugin({ id: source.pluginId, version: '1.0.0', ui: { renderers: [renderer] } }).manifest;
    const identity = { pluginId: source.pluginId, localId: renderer.id };
    const mount = { kind: 'targetedSurface', target, point, contributor,
      role: TRIAGE_SOURCE_DETAIL_SURFACE_ROLE_V1, presentation: 'content', inputSchema: TriageDetailSurfaceInputV1JsonSchema,
      rendererChain: [identity],
      selectedRenderer: { identity, renderer: { kind: 'declarative', contributionId: renderer.id, model: {
        identity: { ...identity, qualifiedId: source.pluginId + '/' + renderer.id, occurrenceId: contributor.occurrenceId },
        visible: true, requiredHostMethods: [], declarativeInventory: { actions: [], destinations: [], settings: [], uiQueries: [] },
        root: { ...renderer.root, path: 'root', order: 0 } } },
        availability: { state: 'available', reason: 'available', diagnostics: [] } },
      executionOrigin: { serverIdentityId: 'srv_test', materializationRef: { machineId: 'machine-test', materializationId: 'source-open', pluginId: source.pluginId } },
      resourceCapability: { readable: true, dynamic: true },
      contributorTargetedContributions: { target: { pluginId: source.pluginId, occurrenceId: contributor.occurrenceId, sourceCustody: custody }, points: [] },
    } as const;
    const LoadedSurface = React.lazy(async () => {
      await new Promise(resolve => { setTimeout(resolve, 20); });
      return { default: ({ children }: Readonly<{ children: React.ReactElement }>) => children };
    });
    const publishing = createPluginUiActionControlTestHost(async () => ({ ok: true, result: { kind: 'settled',
      ...(source.pluginId === AZURE_DEVOPS_PLUGIN.manifest.id ? {} : { preexistingDraftCount: 0 }),
      publication: { publicationPlanId: 'P'.repeat(43), entries: [],
        verdict: { publicationCorrelationId: 'V'.repeat(43), outcome: { kind: 'published', externalRef: 'note-1' } } } } }));
    let shell: Awaited<ReturnType<typeof createPluginUiTestkit>> | undefined;
    // A source's page is its own bundle, so it arrives a moment after the detail around it.
    // Every text the header shows on its way to the settled facts, not only the last one.
    let calledUnavailable = false;
    const watching = new MutationObserver(() => {
      const facts = document.querySelector('[data-testid="triage-detail-facts"]')?.textContent;
      if (facts?.includes('Not available from this source')) calledUnavailable = true;
    });
    watching.observe(document.body, { childList: true, subtree: true, characterData: true });
    try {
      await act(async () => {
        shell = await createPluginUiTestkit({ identity: { instanceId: 'source-open', mountNonce: 'source-open' },
          authorPlugin: { id: target.pluginId, version: '0.0.0' }, surface,
          surfaceContext: createSurfaceContextFixture({ accountScope: { serverId: 'srv_test', accountId: 'alice' }, targetedContributions: { target, points: [{ pointId: point.pointId,
            protocols: [{ protocol, contributions: [{ contributor, protocol, descriptor: provider.descriptor,
              operations: [get], surfaces: [detailSurface] }] }] }] } }),
          adapter: createPluginUiRnwSemanticSurfaceAdapter({
            ephemeralSharedScope: createTriageEphemeralSharedScopeFixture(), sessions: true, overlays: true,
            targetedSurfaces: { readCurrentMounts: () => [mount], readContributorManifest: () => contributorManifest,
              renderAdmittedContent: ({ launchInput }) => <React.Suspense fallback={null}>
                <LoadedSurface>{provider.render({ ...context, launchInput, activity: { active: true } }) as React.ReactElement}</LoadedSurface>
              </React.Suspense> },
          }),
          handlers: { openAutomationEvent, actionControl: publishing.handler, readResource: async ({ resource }) => {
            if (typeof resource === 'string' || !('hostRead' in resource)) throw new Error('Unexpected Resource read');
            const value = resource.hostRead === 'review.get' ? {
              review: { reviewId: 'pr-review', state: 'completed', currentRoundOrdinal: 1, counts: { total: 0, needsDecision: 0 } },
              human: { needsYou: { needsYou: false }, verdicts: [], requests: [] }, roundRevision: { roundOrdinal: 1, reviewedHead: 'a'.repeat(40) },
            } : { status: 'loaded', cursor: null, pending: {}, comments: [], rows: [], unavailableFindings: [] };
            return { contentType: 'application/json', digest: `sha256:${'1'.repeat(64)}`,
              bytes: new TextEncoder().encode(JSON.stringify(value)) };
          }, executeAction: async request => {
            const id = typeof request.action === 'string' ? request.action : request.action.localId;
            if (typeof request.action !== 'string' && request.action.pluginId === source.pluginId) {
              return kit.invokeAction(id, request.input!, { surface: 'ui', signal: request.signal });
            }
            if (id === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1) {
              const input = TriageReobserveEntryInputV1Schema.parse(request.input);
              const result = await reobserveTriageEntry({ ...input, lastKnownLocator: selection.lastKnownLocator }, {
                readConfiguredInstance: async () => instance, readSourceSnapshot: async () => ({ contributions: admitted }),
                signal: request.signal, nowMs: () => Date.now(),
                executeGet: (_operation, getInput, options) => kit.invokeAction(provider.get, getInput, { surface: 'ui', signal: options?.signal }),
              });
              if (result.kind !== 'observed') return result;
              const { entryRef: ref, ...observation } = result.observation;
              return { ...result, entryRef: ref, observation: toTriageWireObservation(observation) };
            }
            if (id === TRIAGE_READ_SOURCE_SESSION_LINKS_ACTION_LOCAL_ID_V1) {
              const input = TriageReadSourceSessionLinksInputV1Schema.parse(request.input);
              if (!('entryRef' in input)) throw new Error('Automate must read the one mounted PR');
              return relations.read(input);
            }
            if (id === TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1) {
              const read = await readTriageEntryDetail(TriageReadEntryDetailInputV1Schema.parse(request.input), { sourceRelations: relations, signal: request.signal });
              return automation === 'review' ? { ...read, admittedReview: { reviewId: 'pr-review', roundOrdinal: 1 } } : read;
            }
            if (id === REVIEW_PUBLICATION_PREVIEW_ACTION_ID_V1) {
              const { roundOrdinal, headRevision, commentIds } = ReviewPublicationPreviewInputV1Schema.parse(request.input);
              return ReviewPublicationPreviewOutputV1Schema.parse({ status: 'current', roundOrdinal, reviewedHead: headRevision,
                supportedVerdicts: [...readReviewPublicationVerdictKindsV1(undefined)], commentIds, findings: [] });
            }
            throw new Error('Unexpected Triage Action ' + id);
          } },
        });
      });
      const cell = (name: string) => document.querySelector('[data-testid="triage-detail-facts.' + name + '"]')?.textContent;
      await vi.waitFor(() => expect(document.body.textContent).toContain(provider.body));
      await vi.waitFor(() => {
        expect(cell('status')).toContain(provider.status);
        expect(cell('checks')).toContain(provider.checks);
        expect(cell('reviewers')).toContain(provider.reviewer);
      });
      // GitLab knows all three facts, so none of them is ever called unavailable while it is still being read.
      if (provider.reviewReads !== null) expect(calledUnavailable).toBe(false);
      if (shell === undefined) throw new Error('Detail did not mount');
      const view = shell;
      if (automation === 'review') {
        // The Review card on Overview leads straight into the one Publish step, wherever this source keeps it.
        const isAzure = source.pluginId === AZURE_DEVOPS_PLUGIN.manifest.id;
        const forge = isAzure ? 'Azure DevOps' : 'GitLab';
        const accountName = isAzure ? 'Ada' : '@viewer';
        const publicationLead = `Posts on ${forge} as ${accountName}. Nothing is posted until you press Publish.`;
        expect(await view.queryByRole('radio', { name: 'Approve' })).toBeUndefined();
        const publish = await view.findByRole('button', { name: `Publish to ${forge}…` });
        // The fold of the ask's text never reaches the Review card, so pressing the card cannot unfold the page under it.
        const ask = document.querySelector('[data-testid="triage-story-ask-body"]')!;
        expect(ask.textContent).not.toContain(`Publish to ${forge}…`);
        await act(async () => { await view.press(publish); });
        await expect(view.findByRole('radio', { name: 'Approve' })).resolves.toBeDefined();
        await expect(view.getByText(publicationLead)).resolves.toBeDefined();
        // Publishing is one task with one way out, and its bar stays at the foot while everything above it scrolls.
        expect(await view.queryByRole('button', { name: 'Done' })).toBeUndefined();
        const scroller = document.querySelector('[data-testid="triage-detail-task-editor"]')!;
        const cancel = [...document.querySelectorAll('[role="button"], button')].find(node => node.textContent === 'Cancel')!;
        expect(scroller.contains(cancel)).toBe(false);
        const facts = document.querySelector('[data-testid="triage-detail-facts"]')!;
        expect(scroller.contains(facts), 'on a phone the pull request scrolls away with the form').toBe(pushed);
        await act(async () => { await view.press(await view.getByRole('button', { name: 'Cancel' })); });
        expect(await view.queryByText(publicationLead)).toBeUndefined();
        // Cancel ends where the person started: the Overview with its Review card.
        await expect(view.findByRole('button', { name: `Publish to ${forge}…` })).resolves.toBeDefined();
        await act(async () => { await view.press(await view.getByRole('button', { name: `Publish to ${forge}…` })); });
        await act(async () => { await view.press(await view.findByRole('radio', { name: 'Approve' })); });
        // Nothing stands in the way, so no reason stands beside the controls.
        await expect.poll(() => document.querySelector('[data-testid$="-publish-note"]')).toBeNull();
        await act(async () => { await publishing.press('Publish review'); });
        await expect.poll(() => document.body.textContent).toContain('Review published');
        await expect(view.getByText('Approved.')).resolves.toBeDefined();
        await expect(view.getByRole('button', { name: `Publish to ${forge}…` })).resolves.toBeDefined();
        if (provider.complete !== null) {
          // The pull request is completed elsewhere while the step stands open: the other changes come back with their way out.
          await act(async () => { await view.press(await view.getByRole('button', { name: `Publish to ${forge}…` })); });
          await expect(view.findByRole('radio', { name: 'Approve' })).resolves.toBeDefined();
          provider.complete();
          await act(async () => { await reread(); });
          await expect.poll(() => document.body.textContent).not.toContain(`Nothing is posted to ${forge} until you press Publish.`);
          await expect(view.findByRole('button', { name: 'Done' })).resolves.toBeDefined();
        }
        return;
      }
      if (automation !== null) {
        await act(async () => { await view.press(await view.getByRole('button', { name: 'More actions' })); });
        await act(async () => { await view.press(await view.getByRole('menuitem', { name: 'Automate' })); });
        if (automation === 'composer') {
          await vi.waitFor(() => expect(openAutomationEvent).toHaveBeenCalledWith(expect.objectContaining({ request: {
            eventRef: { pluginId: source.pluginId, localId: provider.eventLocalId },
            connectedAccount: instance.binding.account,
            setupInput: { credentialRef: instance.binding.account, ...provider.repositoryInput },
            initialFilter: { v: 1, all: [{ field: '/pullRequest/number', op: 'eq', value: provider.number }] },
          } })));
        } else {
          await vi.waitFor(() => expect(Array.from(document.querySelectorAll('[data-testid^="triage-pr-automations:"]'),
            section => section.getAttribute('data-testid'))).toEqual(
            sessionIds.toReversed().map(sessionId => `triage-pr-automations:${sessionId}-unavailable`),
          ));
          expect(openAutomationEvent).not.toHaveBeenCalled();
        }
        return;
      }
      await act(async () => { await view.press(await view.getByRole('tab', { name: 'Checks' })); });
      await expect(view.getByText(provider.checksPanel)).resolves.toBeDefined();
      expect(cell('checks')).toContain(provider.checks);
      expect(provider.checksReads()).toBe(1);
      if (provider.reviewReads !== null) {
        await act(async () => { await view.press(await view.getByRole('tab', { name: 'Activity' })); });
        await expect(view.getByText('Approved by')).resolves.toBeDefined();
        expect(cell('reviewers')).toContain(provider.reviewer);
        expect(provider.reviewReads()).toBe(1);
      }
    } finally {
      watching.disconnect();
      await act(async () => { await shell?.dispose(); });
      await kit.dispose();
    }
  });
});
