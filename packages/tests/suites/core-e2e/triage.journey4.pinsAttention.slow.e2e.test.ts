/*
 * QB-25 QB-28 QB-36 QB-85
 * Journey 4: durable pins and cross-client currentness.
 * The composed path uses a native UI Account executable and server/Postgres.
 * The daemon restarts and then stops before the retained pin is read.
 */
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { InternalTaskMutationOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { connectUiPersonActionClient, connectUiTriageActionClient, mountUiInboxJourney } from '@happier-tests/ui-action-client';
import { createReviewRecordPortV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ReviewHumanActionStateV1Schema } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { REVIEW_HUMAN_ACTION_IDS_V1, REVIEW_NEW_ROUND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { AccountEncryptionModeResponseSchema } from '@happier-dev/protocol';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { ReviewCommentCreateResponseV1Schema, ReviewCommentTransitionResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { buildReviewTriageTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/triageTransition';
import { createReviewFindingIdentityV1, createReviewFindingMessageHashV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import { createAcknowledgedAccountArtifactTransport, createCredentialedAccountArtifactStore } from '../../../../apps/cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials';
import { startFinJourneyFixture } from '../../src/testkit/finJourney';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { fetchJson } from '../../src/testkit/http';
import { TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1, TriageListEntriesResultV1Schema } from '../../../plugins/triage/src/actions/listEntriesProtocol';
import {
  TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
  TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1,
  TriageListPinnedEntriesResultV1Schema,
  TriageSetEntryPinnedResultV1Schema,
} from '../../../plugins/triage/src/actions/userMarksProtocol';
import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import { createTestAuth } from '../../src/testkit/auth';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startServerLight } from '../../src/testkit/process/serverLight';
import { startTestDaemon } from '../../src/testkit/daemon/daemon';
import { waitFor } from '../../src/testkit/timing';
import { createGitRepoWithChanges } from '../../src/testkit/uiE2e/gitRepoFixtures';

const run = createRunDirs({ runLabel: 'triage-journey4' });

it('keeps pins across fresh clients and daemon restart, and reads them with the daemon stopped', async () => {
  const testDir = run.testDir(`pins-${randomUUID()}`);
  const sourceRuntime = [process.env.NODE_OPTIONS, '--import', pathToFileURL(join(repoRootDir(),
    'packages/cli-common/registerSourceRuntime.mjs')).href].filter(Boolean).join(' ');
  const server = await startServerLight({ testDir, extraEnv: {
    NODE_OPTIONS: sourceRuntime,
    HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
    HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '1',
  } });
  const auth = await createTestAuth(server.baseUrl);
  const homeDir = join(testDir, 'daemon-home');
  await seedCliAuthForTestAccount({ cliHome: homeDir, serverUrl: server.baseUrl, auth, mode: 'dataKey' });
  const daemonParams = { testDir, happyHomeDir: homeDir, requireMachineControlReady: true, env: {
    ...process.env, NODE_OPTIONS: sourceRuntime, CI: '1', HAPPIER_VARIANT: 'dev',
    HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: server.baseUrl, HAPPIER_WEBAPP_URL: server.baseUrl,
    HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_E2E_PROVIDER_USE_CLI_SOURCE_ENTRYPOINT: '1',
    HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1',
  } };
  let daemon = await startTestDaemon(daemonParams);
  type Client = Awaited<ReturnType<typeof connectUiTriageActionClient>>;
  let mountedClient: Client | undefined;
  const closeMountedClient = async () => {
    const client = mountedClient;
    mountedClient = undefined;
    await client?.close();
  };
  const connect = async () => {
    await closeMountedClient();
    const client = await connectUiTriageActionClient({ serverUrl: server.baseUrl, accountSecret: auth.accountSigningSeed });
    mountedClient = client;
    return client;
  };
  const context = (client: Client) => ({ surface: 'ui' as const, authority: 'present_user' as const,
    actionCaller: { kind: 'host' as const }, serverId: client.serverId });
  const invoke = async (client: Client, localId: string, input: unknown) => {
    const result = await client.execute('action.invoke', { action: { pluginId: 'happier.triage', localId }, input }, context(client));
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    if (!result.ok) throw new Error(`Triage Action ${localId} refused (${result.errorCode})`);
    return result.result;
  };
  try {
    const first = await connect();
    await waitFor(() => first.isAccountReady(), { timeoutMs: 60_000 });
    const created = await first.executeConfirmed('tasks.internal.create', {
      fields: { title: `Cross-client pin ${randomUUID()}` },
    }, context(first));
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
    if (!created.ok) throw new Error(`Pin Task creation refused (${created.errorCode})`);
    const task = InternalTaskMutationOutputSchema.parse(created.result);
    expect(task.status).toBe('applied');
    if (task.status !== 'applied') throw new Error('Pin Task was not created');
    const materialized = TriageListEntriesResultV1Schema.parse(await invoke(first,
      TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1, { v: 1, sources: { kind: 'allConfigured' }, limit: 1, order: 'newest' }));
    const row = materialized.window.rows.find(candidate => candidate.entryRef.entryId === task.todo.id);
    expect(row?.observation?.outcome.kind).toBe('present');
    if (row?.observation?.outcome.kind !== 'present') throw new Error('Pin Task was not materialized');
    const entryRef = row.entryRef;
    const { title, scopeLabel } = row.observation.outcome.snapshot;
    const displayAtMark = { title, scopeLabel };
    expect(TriageSetEntryPinnedResultV1Schema.parse(await invoke(first, TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1,
      { v: 1, pinned: true, entryRef, displayAtMark }))).toMatchObject({ v: 1, status: 'pinned' });
    const second = await connect();
    const listed = TriageListPinnedEntriesResultV1Schema.parse(await invoke(second, TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
      { v: 1, limit: 20 }));
    expect(listed.pins).toEqual(expect.arrayContaining([expect.objectContaining({ entryRef, displayAtMark })]));
    // The cold reader must open the pin from Account storage.
    await closeMountedClient();
    await daemon.stop();
    daemon = await startTestDaemon(daemonParams);
    await daemon.stop();
    const cold = await connect();
    await waitFor(() => cold.isAccountReady(), { context: 'fresh pin reader Account readiness' });
    const retained = TriageListPinnedEntriesResultV1Schema.parse(await invoke(cold, TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
      { v: 1, limit: 20 }));
    expect(retained.pins).toEqual(expect.arrayContaining([expect.objectContaining({ entryRef, displayAtMark })]));
    expect(TriageSetEntryPinnedResultV1Schema.parse(await invoke(cold, TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1,
      { v: 1, pinned: false, entryRef }))).toMatchObject({ v: 1, status: 'unpinned' });
    const after = TriageListPinnedEntriesResultV1Schema.parse(await invoke(cold, TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
      { v: 1, limit: 20 }));
    expect(after.pins).not.toEqual(expect.arrayContaining([expect.objectContaining({ entryRef })]));
    // Re-pin must use the existing tombstone revision rather than treating
    // this durable identity as absent forever after its first Unpin.
    expect(TriageSetEntryPinnedResultV1Schema.parse(await invoke(cold, TRIAGE_SET_ENTRY_PINNED_ACTION_LOCAL_ID_V1,
      { v: 1, pinned: true, entryRef, displayAtMark }))).toMatchObject({ v: 1, status: 'pinned' });
    expect(TriageListPinnedEntriesResultV1Schema.parse(await invoke(cold, TRIAGE_LIST_PINNED_ENTRIES_ACTION_LOCAL_ID_V1,
      { v: 1, limit: 20 })).pins).toEqual(expect.arrayContaining([expect.objectContaining({ entryRef, displayAtMark })]));
  } finally {
    await closeMountedClient();
    await daemon.stop(); await server.stop();
  }
});

it.each(['plain', 'e2ee'] as const)('publishes daemon Review attention into the %s person Inbox after another Account decides the shared findings', async mode => {
  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  // The Home decides the mode of a new Account, so each mode has its own Home.
  const fixture = await startFinJourneyFixture({ testDir: run.testDir(`review-attention-${randomUUID()}`), dbProvider: 'postgres',
    serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl, HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: mode } }).catch(async error => { await postgres.stop(); throw error; });
  let ui: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
  let inbox: Awaited<ReturnType<typeof mountUiInboxJourney>> | undefined;
  try {
    // Only an encrypted Account enrolls recovery material; the plain one starts without it.
    const enrollment = { enrollPqRecovery: mode === 'e2ee' };
    const actor = await fixture.createAccount('review-attention-owner', enrollment);
    const credentialsFor = async (account: typeof actor) => {
      const current = await fetchJson<unknown>(`${fixture.server.baseUrl}/v1/account/encryption`, {
        headers: { Authorization: `Bearer ${account.auth.token}` } });
      expect(current.status).toBe(200);
      expect(AccountEncryptionModeResponseSchema.parse(current.data).mode).toBe(mode);
      if (mode === 'e2ee') return account.credentials;
      // CLI, UI and daemon clients of a plain Account receive no Account encryption material.
      return { ...account.credentials, encryption: null };
    };
    const ownerCredentials = await credentialsFor(actor);
    const actionsFor = (credentials: typeof ownerCredentials) => createCliActionExecutorFromCredentials({ credentials,
      readCredentials: async () => credentials, serverId: fixture.serverId,
      serverIdentityId: fixture.serverId, serverApiUrl: fixture.server.baseUrl });
    const ownerActions = actionsFor(ownerCredentials);
    const cliContext = () => ({ surface: 'cli' as const, authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const }, serverId: fixture.serverId, serverIdentityId: fixture.serverId,
      actionRequestId: randomUUID() });
    // Real stored terminal sign-in, daemon activation and ApiMachine changes
    // ingress own this producer. Do not start a second attention lifecycle here.
    const machine = await fixture.enrollDaemon(actor, { credentialMode: mode === 'plain' ? 'tokenOnly' : 'dataKey' });
    ui = await connectUiPersonActionClient({ serverUrl: fixture.actionServerApiUrl,
      accountSecret: actor.auth.accountSigningSeed, accountEncryptionMode: mode });
    await waitFor(() => ui!.isMachineActive(machine.target.machineId), { context: 'Review attention daemon is visible to the person' });
    inbox = await mountUiInboxJourney();
    const reviewId = randomUUID();
    const title = `Private Review attention ${randomUUID()}`;
    const records = createReviewRecordPortV1(createAcknowledgedAccountArtifactTransport(createCredentialedAccountArtifactStore(ownerCredentials)));
    await runWithServerHttpBaseUrl(fixture.server.baseUrl, async () => {
      const { reviewRound: round } = await records.start({ reviewId, title, subjectKind: 'repository', sourceKind: 'direct', reviewerIds: [], startedAt: Date.now() });
      await records.settle({ ...round, outcome: 'completed', finishedAt: Date.now(), runs: [] });
    });
    const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const }, serverId: ui.serverId };
    const peer = await fixture.createAccount('shared-review-editor', enrollment);
    const peerActions = actionsFor(await credentialsFor(peer));
    await fixture.claimHomeOwner(actor);
    const team = await ui.executeConfirmed('teams.create', { v: 1, name: 'Review editors', requestKey: randomUUID(),
      initialOwnerAccountId: readAccountIdFromToken(actor.credentials.token) }, context);
    if (!team.ok) throw new Error(`Review editor Team refused (${team.errorCode})`);
    const teamId = TeamCreationResultV1Schema.parse(team.result).id;
    const member = await ui.executeConfirmed('teams.members.add', { v: 1, teamId,
      accountId: readAccountIdFromToken(peer.credentials.token), role: 'member', historyAccess: 'from_membership' }, context);
    if (!member.ok) throw new Error(`Review editor membership refused (${member.errorCode})`);
    const granted = await ui.executeConfirmed('artifact.access.grants.set', { artifactId: reviewId,
      principal: { kind: 'account', accountId: readAccountIdFromToken(peer.credentials.token) }, accessLevel: 'edit' }, context);
    expect(granted).toMatchObject({ ok: true });
    const createFinding = async (findingTitle: string) => {
      const path = `${findingTitle}.ts`;
      const fingerprint = { normalizedMessageHash: createReviewFindingMessageHashV1(findingTitle) };
      const response = await ui!.execute('reviews.comments.create', { reviewId, body: findingTitle,
        finding: { id: findingTitle, title: findingTitle, summary: findingTitle, severity: 'high', category: 'correctness' },
        findingIdentity: createReviewFindingIdentityV1({ title: findingTitle, path, fingerprint }), fingerprint,
        anchor: { kind: 'file', filePath: path }, snapshot: { kind: 'none', capturedAt: 1 },
        authorIntent: 'open', clientMutationId: randomUUID() }, context);
      if (!response.ok) throw new Error(`Create Review finding refused (${response.errorCode})`);
      return ReviewCommentCreateResponseV1Schema.parse(response.result).comment;
    };
    const first = await createFinding('First pending decision');
    const second = await createFinding('Second pending decision');
    const notices = () => inbox!.getCurrent()?.openAccountNotices.filter(entry => entry.header.title === title) ?? [];
    await waitFor(() => notices().length === 1, { context: 'Daemon attention reaches the mounted person Inbox through real Account sync' });
    const noticeId = notices()[0]!.artifact.id;
    expect(notices()[0]!.header).toMatchObject({ source: { kind: 'plugin', pluginId: 'happier.triage' },
      type: 'decision', resolved: false, reviewAttention: { requestedVerdict: false, subjectKind: 'repository' } });
    expect(inbox.getCurrent()!.items).toEqual(expect.arrayContaining([expect.objectContaining({ title, view: 'needs_you' })]));
    const outsider = await fixture.createAccount('unshared-review-observer', enrollment);
    const outside = await actionsFor(await credentialsFor(outsider)).execute('artifact.list', { artifactIds: [reviewId, noticeId] }, cliContext());
    if (!outside.ok) throw new Error(`Unshared Account inventory refused (${outside.errorCode})`);
    expect(ArtifactActionOutputSchemasV1['artifact.list'].parse(outside.result).items).toEqual([]);
    const transition = async (comment: typeof first) => {
      // A distinct Account writes through its own ordinary credentialed CLI
      // Action owner while the owner's Inbox remains mounted, never refreshed.
      const result = await peerActions.execute('reviews.comments.transition', buildReviewTriageTransitionRequestV1({ comment,
        decision: 'reject', clientMutationId: randomUUID() }), cliContext());
      if (!result.ok) throw new Error(`Review finding decision refused (${result.errorCode})`);
      return ReviewCommentTransitionResponseV1Schema.parse(result.result);
    };
    await transition(first);
    await waitFor(async () => {
      const current = await ownerActions.execute('review.get', { reviewId }, cliContext());
      if (!current.ok) throw new Error(current.errorCode);
      return ReviewGetResponseV1Schema.parse(current.result).review.counts.needsDecision === 1;
    }, { context: 'One decision remains authoritative after the first transition' });
    expect(notices().map(entry => entry.artifact.id)).toEqual([noticeId]);
    await transition(second);
    await waitFor(() => notices().length === 0, { context: 'Final decision resolves the daemon-produced Inbox entry without a manual refresh' });
    const retained = await ownerActions.execute('artifact.get', { artifactId: noticeId }, cliContext());
    expect(retained).toMatchObject({ ok: true, result: { artifact: { header: { title, resolved: true } } } });
    expect(inbox.getCurrent()!.items).not.toEqual(expect.arrayContaining([expect.objectContaining({ title })]));

    // A requested person needs attention even when no Agent or finding exists.
    // Keep the real requester, Home, Team admission, daemon and mounted Inbox.
    await createGitRepoWithChanges({ repoDir: machine.workspaceDir, fileCount: 1 });
    const target = { kind: 'machine' as const, machineId: machine.target.machineId };
    const source = { kind: 'workingTree' as const, area: 'both' as const };
    const capture = await ownerActions.execute('scm.diffSummary.capture', { cwd: machine.workspaceDir, source },
      { ...cliContext(), externalActionTarget: target });
    if (!capture.ok) throw new Error(`Human Review comparison refused (${capture.errorCode})`);
    const captured = ScmComparisonCaptureOutputSchema.parse(capture.result);
    if (!captured.success) throw new Error(captured.errorCode);
    const humanReviewId = randomUUID();
    const humanTitle = `No-findings requested Review ${randomUUID()}`;
    await runWithServerHttpBaseUrl(fixture.server.baseUrl, async () => {
      const { reviewRound: round } = await records.start({ reviewId: humanReviewId, title: humanTitle, subjectKind: 'comparison',
        sourceKind: 'direct', reviewerIds: [], startedAt: Date.now(), comparisonId: captured.comparison.id,
        comparisonCapture: { target, input: { cwd: machine.workspaceDir, source, comparisonId: captured.comparison.id } } });
      await records.settle({ ...round, outcome: 'completed', finishedAt: Date.now(), runs: [] });
    });
    const grantPeer = async (accessLevel: 'view' | 'edit') => expect(await ui!.executeConfirmed('artifact.access.grants.set', {
      artifactId: humanReviewId, principal: { kind: 'account', accountId: readAccountIdFromToken(peer.credentials.token) },
      accessLevel }, context)).toMatchObject({ ok: true });
    const humanNotices = () => inbox!.getCurrent()?.openAccountNotices.filter(entry => entry.header.title === humanTitle) ?? [];
    const personContext = { ...cliContext(), presentUserConfirmation: { actionId: REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict } };
    const verdictInput = { reviewId: humanReviewId, roundOrdinal: 1, verdict: 'comment' as const };
    // View without a request gives no verdict. Edit gives one unasked, so the peer starts with View.
    await grantPeer('view');
    expect(await peerActions.execute(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict, verdictInput, personContext))
      .toMatchObject({ ok: false, errorCode: 'review_reviewer_not_requested' });
    await grantPeer('edit');
    const requested = await peerActions.execute(REVIEW_HUMAN_ACTION_IDS_V1.setReviewers, {
      reviewId: humanReviewId, roundOrdinal: 1, reviewers: [
        { principal: { kind: 'account', accountId: readAccountIdFromToken(actor.credentials.token) }, required: true },
        { principal: { kind: 'team', teamId }, required: false },
      ],
    }, { ...cliContext(), presentUserConfirmation: { actionId: REVIEW_HUMAN_ACTION_IDS_V1.setReviewers } });
    if (!requested.ok) throw new Error(`Named and Team request refused (${requested.errorCode})`);
    expect(ReviewHumanActionStateV1Schema.parse(requested.result).requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ principal: { kind: 'account', accountId: readAccountIdFromToken(actor.credentials.token) }, required: true }),
      expect.objectContaining({ principal: { kind: 'team', teamId }, required: false }),
    ]));
    await waitFor(() => humanNotices().length === 1, { context: 'No-findings person request reaches the real daemon Inbox' });
    const humanNoticeId = humanNotices()[0]!.artifact.id;
    expect(humanNotices()[0]!.header.reviewAttention).toMatchObject({ requestedVerdict: true });
    expect(await ownerActions.execute(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict, verdictInput,
      { ...personContext, surface: 'agent', authority: 'account_automation', bypassApprovals: true }))
      .toMatchObject({ ok: false, errorCode: 'action_disabled' });
    const teamVerdict = await peerActions.execute(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
      { ...verdictInput, body: 'An admitted Team member reviewed this round' }, personContext);
    if (!teamVerdict.ok) throw new Error(`Team member verdict refused (${teamVerdict.errorCode})`);
    expect(ReviewHumanActionStateV1Schema.parse(teamVerdict.result).needsYou.requestedVerdict).toBe(false);
    const stillRequested = await ownerActions.execute(REVIEW_HUMAN_ACTION_IDS_V1.get, { reviewId: humanReviewId }, cliContext());
    if (!stillRequested.ok) throw new Error(stillRequested.errorCode);
    expect(ReviewHumanActionStateV1Schema.parse(stillRequested.result).needsYou.requestedVerdict).toBe(true);
    expect(humanNotices().map(entry => entry.artifact.id)).toEqual([humanNoticeId]);
    expect(await ui.executeConfirmed(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict,
      { ...verdictInput, body: 'The separately named person reviewed this round' }, context)).toMatchObject({ ok: true });
    await waitFor(() => humanNotices().length === 0, { context: 'Person verdict resolves the no-findings Review attention' });
    const next = await ownerActions.execute(REVIEW_NEW_ROUND_ACTION_ID_V1, { reviewId: humanReviewId }, cliContext());
    expect(next).toMatchObject({ ok: true, result: { reviewRound: { reviewId: humanReviewId, roundOrdinal: 2 } } });
    await waitFor(() => humanNotices().length === 1, { context: 'New round renews the same requested Review attention' });
    expect(humanNotices().map(entry => entry.artifact.id)).toEqual([humanNoticeId]);
    const renewed = await ownerActions.execute(REVIEW_HUMAN_ACTION_IDS_V1.get, { reviewId: humanReviewId }, cliContext());
    if (!renewed.ok) throw new Error(renewed.errorCode);
    expect(ReviewHumanActionStateV1Schema.parse(renewed.result)).toMatchObject({ roundOrdinal: 2,
      requests: expect.arrayContaining([expect.objectContaining({ required: true, roundOrdinal: 2 }),
        expect.objectContaining({ required: false, roundOrdinal: 2 })]),
      verdicts: expect.arrayContaining([expect.objectContaining({ roundOrdinal: 1,
        body: 'The separately named person reviewed this round' })]),
      needsYou: { requestedVerdict: true } });
    expect(await ownerActions.execute(REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict, verdictInput, personContext))
      .toMatchObject({ ok: false, errorCode: 'review_round_not_admitted' });
  } finally {
    await inbox?.unmount();
    await ui?.close();
    try { await fixture.stop(); } finally { await postgres.stop(); }
  }
});
