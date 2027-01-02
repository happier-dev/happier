import * as React from 'react';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { connectUiActionClient } from '@happier-tests/ui-action-client';
import { ProjectSetupSetOutputV1Schema } from '@happier-dev/protocol/projects/projectSetupSetV1';
import { MachineSetupApplyResultV1Schema, MachineSetupPlanResultV1Schema, machineSetupApplyTargetFromPlanV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedMachinePresetRecipientCensusResultV1Schema, PresetMutationResultV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams';
import { TeamInvitationCreateResultV1Schema } from '@happier-dev/protocol/teams/invitation';
import { HomeHubLayoutResultSchema } from '@happier-dev/protocol/actions/specs/homeHub';
import { ProjectSourcesListOutputV1Schema, ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { nameArtifactProjectSourceV1 } from '@happier-dev/protocol/artifacts/artifactProjectSourceV1';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { PROJECT_SETUP_ARTIFACT_KIND_V1, ProjectSharedSetupV1Schema } from '@happier-dev/protocol/projects/projectSetupV1';
import { ProjectCommandActionOutputV1Schema } from '@happier-dev/protocol/actions/actionCompletion';
import { ActionOperationGetV1ResponseSchema } from '@happier-dev/protocol/actions/operations/v1';
import { ProjectManifestV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';

import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';

import { buildHomeHubArtifactIdV1 } from '@happier-dev/protocol/home';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { prepareRetainedEncryptedSession } from '../../src/testkit/retainedEncryptedSession';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { resetRuntimeFetch, setRuntimeFetch } from '../../../../apps/ui/sources/utils/system/runtimeFetch';

// Only native UI/platform APIs are substituted. Home, Team discovery, Actions,
// Artifact persistence, socket delivery and the enrolled daemon stay real.
vi.mock('react-native-unistyles', async () =>
  (await import('../../../../apps/ui/sources/dev/testkit/mocks/unistyles')).createUnistylesMock());

const run = createRunDirs({ runLabel: 'team-home-demand' });
const testDir = run.testDir(`team-home-${randomUUID()}`);
let fixture: TeamSetupFFixture | undefined;
let ui: Awaited<ReturnType<typeof connectUiActionClient>> | undefined;
let credentials: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>['uiCredentials'];
let machineId: string;
let accountId: string;
let memberAccount: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
let unmountHome: (() => Promise<void>) | undefined;

beforeAll(async () => {
  fixture = await startTeamSetupFFixture({ testDir, serverEnv: {
    HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
    HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
  } });
  const account = await fixture.createAccount('member');
  memberAccount = account;
  accountId = readAccountIdFromToken(account.credentials.token);
  await fixture.claimHomeOwner(account);
  credentials = account.uiCredentials;
  const enrolled = await fixture.enrollDaemon(account);
  machineId = enrolled.target.machineId;
  await fixture.assertKnownGoodMachineControl(account, enrolled);
  // Let the server and daemon startup phases report their own failures.
}, 0);

// The UI test environment clears saved Homes before each test. Restore the
// mounted client after that reset while retaining the same PostgreSQL Home.
beforeEach(async () => {
  if (!fixture) throw new Error('Team Home fixture not started');
  ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials });
  await waitFor(() => ui!.isAccountReady() && ui!.isMachineActive(machineId), { timeoutMs: 60_000 });
});

afterEach(async () => {
  await unmountHome?.();
  unmountHome = undefined;
  resetRuntimeFetch();
  vi.restoreAllMocks();
  const client = ui;
  ui = undefined;
  await client?.close();
});

afterAll(async () => { await fixture?.stop(); });

it('TS.D.homeDemand offers the latest joined Team with setup without demanding it or revealing older joins on dismissal', async () => {
  if (!ui || !fixture) throw new Error('UI Action client not started');
  const { baseUrl } = fixture.server;
  const sessionAuthor = await fixture.createAccount('unrelated-session-author');
  const sessionAuthorId = readAccountIdFromToken(sessionAuthor.credentials.token);
  await setUsername(baseUrl, memberAccount.auth.token, 'home_offer_member');
  await setUsername(baseUrl, sessionAuthor.auth.token, 'unrelated_session_author');
  await addFriend(baseUrl, sessionAuthor.auth.token, accountId);
  await addFriend(baseUrl, memberAccount.auth.token, sessionAuthorId);
  const createUnrelatedSession = await prepareRetainedEncryptedSession(baseUrl, sessionAuthor.credentials, {
    accountId, homeId: fixture.serverId,
  });
  const context = { surface: 'ui', authority: 'present_user', serverId: ui.serverId,
    actionCaller: { kind: 'host' } } as const;
  // P04: prove this fresh Account's admitted UI → server → daemon path before
  // a missing Home offer can count as the behavior RED.
  const folder = join(testDir, 'member-project');
  await mkdir(folder, { recursive: true });
  const openInput = { serverId: ui.serverId, machineId,
    source: { kind: 'folder' as const, path: folder }, materialization: { kind: 'attach' as const } };
  const control = await ui.executeConfirmed('projects.open', openInput, context);
  expect(control).toMatchObject({ ok: true, result: { kind: 'opened', directory: folder,
    workspace: { machineId, rootPath: folder } } });
  const teams = [];
  // Seed the owner's observed census before measuring the returning Home.
  for (let index = 0; index < 11; index++) {
    const created = await ui.executeConfirmed('teams.create', { v: 1, name: 'Same team', initialOwnerAccountId: accountId,
      requestKey: randomUUID() }, context);
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(`Team creation refused (${created.errorCode})`);
    teams.push(TeamCreationResultV1Schema.parse(created.result));
  }
  const shareSetup = async (teamId: string) => {
    const source = await ui!.executeConfirmed('projects.sources.create', {
      serverId: context.serverId, requestKey: randomUUID(), name: `Setup for ${teamId}`,
      owner: { kind: 'team', teamId },
    }, context);
    if (!source.ok) throw new Error(`Shared Source creation refused (${source.errorCode})`);
    expect(ProjectSourcesReadOutputV1Schema.parse(source.result)).toMatchObject({ ok: true });
  };
  // Newer empty memberships must leave the latest eligible join visible.
  for (const team of teams.slice(0, 2)) await shareSetup(team.id);
  const { renderScreen } = await import('../../../../apps/ui/sources/dev/testkit');
  const { InjectedAuthProvider } = await import('../../../../apps/ui/sources/auth/context/AuthContext');
  const { AppShellPluginUiProjectionValueProvider } = await import('../../../../apps/ui/sources/components/appShell/plugins/AppShellPluginUiProjection');
  const { EMPTY_PLUGIN_UI_PROJECTION } = await import('../../../../apps/ui/sources/sync/domains/plugins/ui/projection');
  const { captureActiveServerAccountScopeLifetime } = await import('../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope');
  const { apiSocket } = await import('../../../../apps/ui/sources/sync/api/session/apiSocket');
  const machineCalls = vi.spyOn(apiSocket, 'machineRPC');
  const { HubSetupSection } = await import('../../../../apps/ui/sources/components/hub/HubSetupSection');
  const { presentReadyHome } = await import('../../../../apps/ui/sources/components/hub/homeArrival');
  const { WorkspaceNavigationProvider } = await import('../../../../apps/ui/sources/components/appShell/workspace/WorkspaceNavigationContext');
  const { createWorkspaceState } = await import('../../../../apps/ui/sources/components/appShell/workspace/workspaceState');
  const workspace = {
    active: true,
    state: createWorkspaceState({ id: 'home', target: { kind: 'home', params: {} }, pinned: false, preview: true }),
    canGoBack: false, canGoForward: false, openHref: () => true,
    activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
    navigationForTab: () => { throw new Error('Unexpected tab navigation'); },
    registerBackStep: () => () => {}, back: () => {}, forward: () => {},
  } satisfies import('../../../../apps/ui/sources/components/appShell/workspace/WorkspaceNavigationContext').WorkspaceNavigationContextValue;
  function PresentedHomeSetup() {
    React.useEffect(presentReadyHome, []);
    return React.createElement(HubSetupSection);
  }
  const signedSetupPaths = new Set([MACHINE_SETUP_PLAN_ACTION_ID_V1, MACHINE_SETUP_APPLY_ACTION_ID_V1]
    .map(actionId => `/v1/actions/${actionId}`));
  const layoutId = buildHomeHubArtifactIdV1(accountId);
  const layoutPath = `/v1/artifacts/${encodeURIComponent(layoutId)}`;
  let signedSetup = 0;
  const vaultReads: string[] = [];
  let layoutWrites = 0;
  setRuntimeFetch((input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (signedSetupPaths.has(path)) signedSetup++;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (method === 'GET' && /\/(?:saved-secrets|credential-resources)(?:\/|$)/.test(path)) vaultReads.push(path);
    const layoutCreate = path === '/v1/artifacts' && method === 'POST' && typeof init?.body === 'string'
      && JSON.parse(init.body).id === layoutId;
    if (layoutCreate || (path === layoutPath && method !== 'GET')) layoutWrites++;
    return fetch(input, init);
  });
  const commits = vi.fn();
  const element = () => React.createElement(InjectedAuthProvider, { credentials,
    children: React.createElement(AppShellPluginUiProjectionValueProvider, { value: {
      pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION, pluginBrowserProjection: null, phase: 'current',
      interactionEnabled: true, machineId: null, serverId: ui.serverId, platform: 'web',
      accountLifetime: captureActiveServerAccountScopeLifetime(), clientExecutableActivation: { status: 'ready' },
      reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
    } }, React.createElement(WorkspaceNavigationProvider, { value: workspace },
      React.createElement(React.Profiler, { id: 'home-setup', onRender: commits }, React.createElement(PresentedHomeSetup)))) });
  const screen = await renderScreen(element());
  unmountHome = () => screen.unmount();
  const latest = teams[1]!;
  expect(latest.viewerJoinedAt).toBeGreaterThan(teams[0]!.viewerJoinedAt!);
  const offerTestId = (teamId: string) => `hub-setup.team:${ui!.serverId}:${teamId}`;
  await vi.waitFor(() => expect(screen.findByTestId(offerTestId(latest.id))).not.toBeNull(),
    { timeout: 10_000 });
  for (const team of teams) if (team.id !== latest.id) {
    expect(screen.findByTestId(offerTestId(team.id))).toBeNull();
  }
  const demand = () => ({ signedSetup, machineRpcs: machineCalls.mock.calls.length, vaultReads });
  expect(demand()).toEqual({ signedSetup: 0, machineRpcs: 0, vaultReads: [] });
  const beforeDismiss = await ui.execute('home.hub.layout.get', {}, context);
  expect(beforeDismiss.ok).toBe(true);
  if (!beforeDismiss.ok) throw new Error(`Home layout unavailable (${beforeDismiss.errorCode})`);
  const beforeHidden = HomeHubLayoutResultSchema.parse(beforeDismiss.result).hiddenSetupStepIds;
  const beforeWrites = layoutWrites;
  await screen.update(element());
  expect(layoutWrites).toBe(beforeWrites);
  const { act } = await import('react-test-renderer');
  const { storage } = await import('../../../../apps/ui/sources/sync/domains/state/storage');
  const node = screen.findByTestId(offerTestId(latest.id));
  if (!node) throw new Error('Rendered Team setup tile missing');
  const tileProps = node.props;
  const beforePushCommits = commits.mock.calls.length;
  await act(async () => {
    const { sessionId } = await createUnrelatedSession(
      { path: '/unrelated', host: 'unrelated', flavor: 'claude' },
      { requests: {}, completedRequests: {} },
    );
    await waitFor(() => !!storage.getState().sessionListRowsByServerId[ui!.serverId]?.[sessionId],
      { timeoutMs: 60_000, context: 'unrelated Session push reached the App' });
  });
  const sessionPushCommits = commits.mock.calls.length - beforePushCommits;
  expect(screen.findByTestId(offerTestId(latest.id))?.props === tileProps,
    'the unrelated Session push leaves the rendered Team setup tile unchanged').toBe(true);
  const afterPush = await ui.execute('home.hub.layout.get', {}, context);
  expect(afterPush).toMatchObject({ ok: true, result: { hiddenSetupStepIds: beforeHidden } });
  expect(layoutWrites).toBe(beforeWrites);
  await screen.pressByTestIdAsync(`${offerTestId(latest.id)}.dismiss`);
  await waitFor(() => screen.findByTestId(offerTestId(latest.id)) === null,
    { context: 'Home setup tile dismissal persisted through PostgreSQL' });
  for (const team of teams) expect(screen.findByTestId(offerTestId(team.id))).toBeNull();
  const hidden = await ui.execute('home.hub.layout.get', {}, context);
  expect(hidden.ok).toBe(true);
  if (!hidden.ok) throw new Error(`Home layout unavailable (${hidden.errorCode})`);
  expect(HomeHubLayoutResultSchema.parse(hidden.result).hiddenSetupStepIds).toHaveLength(beforeHidden.length + 1);
  expect(layoutWrites - beforeWrites).toBe(1);
  expect(demand()).toEqual({ signedSetup: 0, machineRpcs: 0, vaultReads: [] });
  console.info('TS.D.homeDemand growth measurements', { memberships: teams.length,
    offered: 1, ...demand(), vaultReads: vaultReads.length, unrelatedSessionSectionCommits: sessionPushCommits,
    unchangedTileProps: true, hiddenIntentsAdded: 1, layoutWrites: layoutWrites - beforeWrites });
  // Dismissal changes discovery only. An explicit Team read and selected native
  // project open still use their owning Actions after the tile has gone away.
  const reopened = await ui.execute('teams.get', { v: 1, teamId: latest.id }, context);
  expect(reopened).toMatchObject({ ok: true, result: { id: latest.id } });
  const opened = await ui.executeConfirmed('projects.open', openInput, context);
  expect(opened).toMatchObject({ ok: true, result: { kind: 'opened', directory: folder,
    workspace: { machineId, rootPath: folder } } });
  // A Source push can make a newly eligible Team visible while Home stays mounted.
  const newest = teams.at(-1)!;
  await shareSetup(newest.id);
  await vi.waitFor(() => expect(screen.findByTestId(offerTestId(newest.id))).not.toBeNull(), { timeout: 10_000 });
  machineCalls.mockRestore();
});

it('TS.D.homeDemand pages the selected Team Sources at the server owner before a native open', async () => {
  if (!ui) throw new Error('UI Action client not started');
  const context = { surface: 'ui', authority: 'present_user', serverId: ui.serverId,
    actionCaller: { kind: 'host' } } as const;
  const folder = join(testDir, 'scoped-source-project');
  await mkdir(folder, { recursive: true });
  const openInput = { serverId: ui.serverId, machineId, source: { kind: 'folder' as const, path: folder },
    materialization: { kind: 'attach' as const } };
  expect(await ui.executeConfirmed('projects.open', openInput, context)).toMatchObject({ ok: true,
    result: { kind: 'opened', directory: folder, workspace: { machineId, rootPath: folder } } });
  const prefix = randomUUID();
  const created = await ui.executeConfirmed('teams.create', { v: 1, name: 'Source Team',
    initialOwnerAccountId: accountId, requestKey: randomUUID() }, context);
  if (!created.ok) throw new Error(`Team creation refused (${created.errorCode})`);
  const team = TeamCreationResultV1Schema.parse(created.result);
  const sourceIds: string[] = [];
  for (const [index, ownership] of [
    { owner: { kind: 'team', teamId: team.id } },
    { audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }] },
    {},
  ].entries()) {
    const result = await ui.executeConfirmed('projects.sources.create', { serverId: ui.serverId,
      name: `${prefix}-${index}`, requestKey: randomUUID(), ...ownership }, context);
    if (!result.ok) throw new Error(`Source creation refused (${result.errorCode})`);
    const output = ProjectSourcesReadOutputV1Schema.parse(result.result);
    if (!output.ok) throw new Error(`Source creation refused (${output.error})`);
    sourceIds.push(output.source.id);
  }
  const control = await ui.execute('projects.sources.list', { serverId: ui.serverId, query: prefix }, context);
  expect(control).toMatchObject({ ok: true });
  if (!control.ok) throw new Error(`Source control refused (${control.errorCode})`);
  expect(ProjectSourcesListOutputV1Schema.parse(control.result)).toMatchObject({ ok: true,
    sources: expect.arrayContaining(sourceIds.map(id => expect.objectContaining({ id }))) });
  const page = await ui.execute('projects.sources.list', { serverId: ui.serverId,
    sharedWithTeamId: team.id, query: prefix, limit: 1 }, context);
  expect(page).toMatchObject({ ok: true });
  if (!page.ok) throw new Error(`Scoped Source page refused (${page.errorCode})`);
  const first = ProjectSourcesListOutputV1Schema.parse(page.result);
  expect(first).toMatchObject({ ok: true, sources: [expect.anything()], coverage: { complete: false } });
  if (!first.ok) throw new Error(`Scoped Source page refused (${first.error})`);
  const more = await ui.execute('projects.sources.list', { serverId: ui.serverId, sharedWithTeamId: team.id,
    query: prefix, cursor: first.coverage.nextCursor!, limit: 1 }, context);
  expect(more).toMatchObject({ ok: true });
  if (!more.ok) throw new Error(`Scoped Source page refused (${more.errorCode})`);
  const last = ProjectSourcesListOutputV1Schema.parse(more.result);
  expect(last).toMatchObject({ ok: true, coverage: { complete: true, nextCursor: null } });
  if (!last.ok) throw new Error(`Scoped Source page refused (${last.error})`);
  expect([...first.sources, ...last.sources].map(source => source.id).sort()).toEqual(sourceIds.slice(0, 2).sort());
  expect(await ui.executeConfirmed('projects.open', openInput, context)).toMatchObject({ ok: true,
    result: { kind: 'opened', directory: folder } });
});

it('TS.D.changedReferences receives Source and preset pushes and keeps both effects until separate native reviews', async () => {
  if (!ui || !fixture) throw new Error('UI Action client not started');
  const context = { surface: 'ui', authority: 'present_user', serverId: ui.serverId,
    actionCaller: { kind: 'host' } } as const;
  const folder = join(testDir, 'changed-reference-project');
  await mkdir(folder, { recursive: true });
  const openedResult = await ui.executeConfirmed('projects.open', { serverId: ui.serverId, machineId,
    source: { kind: 'folder', path: folder }, materialization: { kind: 'attach' } }, context);
  expect(openedResult).toMatchObject({ ok: true, result: { kind: 'opened', directory: folder } });
  if (!openedResult.ok) throw new Error(openedResult.errorCode);
  const opened = OpenProjectResultV1Schema.parse(openedResult.result);
  if (opened.kind !== 'opened' || !opened.facts?.projectKey) throw new Error('Control omitted the admitted Project');
  const projectRef = { serverId: opened.workspace.serverId, projectKey: opened.facts.projectKey };
  const organizationRevision = await memberAccount.readProjectOrganizationRevision(projectRef);
  const author = await fixture.createAccount('setup-author');
  const authorAccountId = readAccountIdFromToken(author.credentials.token);
  expect(authorAccountId).not.toBe(accountId);
  // The Home owner assigns the new Team to its author. The author then admits
  // the consuming Account as a member; Source publication and native consent
  // therefore cross real Account authorities rather than two clients of one.
  const createdTeam = await ui.executeConfirmed('teams.create', { v: 1, name: 'Changed references',
    initialOwnerAccountId: authorAccountId, requestKey: randomUUID() }, context);
  if (!createdTeam.ok) throw new Error(createdTeam.errorCode);
  const team = TeamCreationResultV1Schema.parse(createdTeam.result);
  expect(await author.execute('teams.members.add', { v: 1, teamId: team.id, accountId,
    role: 'member', historyAccess: 'from_membership' },
  { presentUserConfirmation: { actionId: 'teams.members.add' } })).toMatchObject({ ok: true });
  const createdSource = await author.execute('projects.sources.create', { serverId: ui.serverId,
    name: 'Changed setup', owner: { kind: 'team', teamId: team.id }, requestKey: randomUUID() },
  { presentUserConfirmation: { actionId: 'projects.sources.create' } });
  if (!createdSource.ok) throw new Error(createdSource.errorCode);
  const created = ProjectSourcesReadOutputV1Schema.parse(createdSource.result);
  if (!created.ok) throw new Error(created.error);
  expect(created.source.createdByAccountId).toBe(authorAccountId);
  const publish = async (command: string, sourceRevision: number) => {
    const manifest = ProjectManifestV1Schema.parse({ version: 1, workspace: { setup: [{ kind: 'command', command }] } });
    // These are the author's protected executable command bytes. The member's
    // Machine runs neither version until that member accepts and consents.
    const header = nameArtifactProjectSourceV1({ title: 'Changed setup', kind: PROJECT_SETUP_ARTIFACT_KIND_V1 },
      created.source.id, created.source.owner, authorAccountId);
    const body = JSON.stringify(ProjectSharedSetupV1Schema.parse({ kind: PROJECT_SETUP_ARTIFACT_KIND_V1, manifest }));
    const publication = await author.execute('artifact.create', { artifactId: randomUUID(), header, body },
      { presentUserConfirmation: { actionId: 'artifact.create' } });
    if (!publication.ok) throw new Error(publication.errorCode);
    const artifact = ArtifactActionOutputSchemasV1['artifact.create'].parse(publication.result);
    const updated = await author.execute('projects.sources.update', { serverId: ui!.serverId,
      sourceId: created.source.id, expectedRevision: sourceRevision, patch: { attachment: { kind: 'attach', attachment: {
        purpose: 'setup', ref: { kind: 'doc', artifactId: artifact.artifactId, serverId: ui!.serverId },
        contentRevision: artifact.revision,
      } } } }, { presentUserConfirmation: { actionId: 'projects.sources.update' } });
    if (!updated.ok) throw new Error(updated.errorCode);
    const source = ProjectSourcesReadOutputV1Schema.parse(updated.result);
    if (!source.ok) throw new Error(source.error);
    return source.source;
  };
  const original = await publish('printf original > accepted-version', created.source.revision);
  expect(await ui.execute('projects.sources.read', { serverId: ui.serverId, sourceId: original.id }, context))
    .toMatchObject({ ok: true, result: { ok: true, canManage: false, source: { id: original.id } } });
  const accept = async (expectedRevision: number | 'absent') => {
    const result = await ui!.executeConfirmed('projects.setup.set', {
      projectRef, workspace: opened.workspace, expectedRevision, intent: { kind: 'accept', sourceId: original.id },
    }, context);
    if (!result.ok) throw new Error(`Accept setup Action refused (${result.errorCode})`);
    const receipt = ProjectSetupSetOutputV1Schema.parse(result.result);
    if (!receipt.ok) throw new Error(`Setup acceptance refused (${receipt.errorCode})`, { cause: receipt.failureCause });
    return receipt;
  };
  const accepted = await accept(organizationRevision);
  const acceptedDigest = accepted.row.setupSelection?.digest;
  if (!acceptedDigest) throw new Error('Accepted setup omitted its effect digest');
  expect(await ui.executeConfirmed('actions.policy.set', {
    actionId: 'projects.prepare', audience: 'ui', mode: 'ask_first',
  }, context)).toMatchObject({ ok: true, result: { mode: 'ask_first' } });
  const observe = async (operationId: string, options?: { waitForTerminal?: true; includeSetupReview?: true; refreshSetupReview?: true }) => {
    const result = await ui!.execute('action.operations.get', {
      serverId: ui!.serverId, machineId, operationId, ...options,
    }, context);
    if (!result.ok) throw new Error(result.errorCode);
    const observed = ActionOperationGetV1ResponseSchema.parse(result.result);
    if (observed.kind !== 'found') throw new Error(`Operation unavailable (${observed.kind})`);
    return observed.operation;
  };
  const hold = async () => {
    const prepared = await ui!.executeConfirmed('projects.prepare', { workspace: opened.workspace, phase: 'setup' }, context);
    if (!prepared.ok) throw new Error(prepared.errorCode);
    const { operationId } = ProjectCommandActionOutputV1Schema.parse(prepared.result).operation;
    const operation = await observe(operationId, { waitForTerminal: true, includeSetupReview: true });
    if (!operation.setupReview) {
      throw new Error(`Setup did not offer native review (${operation.state}${operation.error ? `: ${operation.error.errorCode}` : ''})`);
    }
    return { operationId, digest: operation.setupReview.reviewedEffectDigest };
  };
  const apply = async (review: Awaited<ReturnType<typeof hold>>, consentScope: 'untilChanged' | 'thisTime' = 'untilChanged') => {
    const result = await ui!.executeConfirmed('projects.prepare', { workspace: opened.workspace, phase: 'setup',
      heldOperationId: review.operationId, expectedEffectDigest: review.digest, consentScope }, context);
    if (!result.ok) throw new Error(`Reviewed Project Apply refused (${result.errorCode})`);
    expect(await observe(review.operationId, { waitForTerminal: true })).toMatchObject({ state: 'succeeded' });
  };
  const initialReview = await hold();
  await apply(initialReview);
  expect(await readFile(join(folder, 'accepted-version'), 'utf8')).toBe('original');

  const presetId = randomUUID();
  const homeId = fixture.serverId;
  const owner = { kind: 'team' as const, teamId: team.id };
  const machineTarget = { homeId, machineId };
  const presetMarker = join(folder, 'preset-version');
  const sealPreset = async (marker: '1' | '2') => {
    const response = await fetch(`${fixture!.server.baseUrl}/v1/machines/presets/recipient-census`, {
      method: 'POST', headers: { Authorization: `Bearer ${author.credentials.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ homeId, owner }),
    });
    expect(response.status).toBe(200);
    const census = ManagedMachinePresetRecipientCensusResultV1Schema.parse(await response.json());
    if (census.kind !== 'ready') throw new Error(`Team preset census refused (${census.code})`);
    return sealManagedMachinePresetContentV1({ presetId, mode: 'e2ee', content: { v: 1, name: 'Changed Machine setup',
      setup: { scripts: [{ body: `printf ${marker} >> '${presetMarker}'`, affects: 'none' }] } },
    teamId: team.id, homeId, recipientCensus: census.recipients, randomBytes,
    actor: { accountId: readAccountIdFromToken(author.credentials.token)!,
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(author.credentials) } });
  };
  const readSavedPreset = (result: Awaited<ReturnType<typeof author.executeAsPerson>>) => {
    if (!result.ok) throw new Error(`Preset publication refused (${result.errorCode})`);
    const saved = PresetMutationResultV1Schema.parse(result.result);
    if (saved.kind !== 'saved') throw new Error(`Preset publication failed (${saved.kind})`);
    return saved.preset;
  };
  // The author uses the same App fixture, so close the member before switching Accounts.
  await ui.close();
  ui = undefined;
  const originalPreset = readSavedPreset(await author.executeAsPerson('machines.presets.create', {
    id: presetId, homeId, owner, contentEncryptionMode: 'e2ee', ...await sealPreset('1'),
  }, { presentUserConfirmation: { actionId: 'machines.presets.create' } }));
  ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials });
  await waitFor(() => ui!.isAccountReady() && ui!.isMachineActive(machineId), { timeoutMs: 60_000 });

  // Both consumers stay mounted through publications by the separately signed-in author.
  const { useProjectSource, useProjectSources } = await import('../../../../apps/ui/sources/components/projects/sources/useProjectSources');
  const { getServerProfileById } = await import('../../../../apps/ui/sources/sync/domains/server/serverProfiles');
  const { useMachineField } = await import('../../../../apps/ui/sources/sync/store/hooks');
  const { readMachinePresetRevisionsSnapshot } =
    await import('../../../../apps/ui/sources/sync/engine/machines/machinePresetsResource');
  expect(getServerProfileById(ui.serverId)?.serverIdentityId).toBe(homeId);
  const { useMachinePresetUpdates } = await import('../../../../apps/ui/sources/components/machines/setup/useMachinePresetUpdates');
  const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
    await import('../../../../apps/ui/sources/sync/domains/scope/serverCredentialAccountScope');
  const { captureActiveServerAccountScopeLifetime } =
    await import('../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope');
  const { InjectedAuthProvider } = await import('../../../../apps/ui/sources/auth/context/AuthContext');
  const { renderScreen } = await import('../../../../apps/ui/sources/dev/testkit');
  const resolution = await resolveServerCredentialAccountScope(ui.serverId);
  if (resolution.kind !== 'bound') throw new Error(`Member Home scope unavailable (${resolution.kind})`);
  expect(resolution.scope.accountId).toBe(accountId);
  const activeLifetime = captureActiveServerAccountScopeLifetime();
  const lifetime = activeLifetime?.scope.serverId === ui.serverId && activeLifetime.scope.accountId === accountId
    ? activeLifetime : captureServerCredentialAccountScopeLifetime(resolution);
  const { createMachinePresetCollectionClient, isOpenedManagedMachinePresetV1 } =
    await import('../../../../apps/ui/sources/sync/ops/machines/machinePresetCollectionClient');
  const { prepareMachineSetupPresetApplyInput } =
    await import('../../../../apps/ui/sources/components/settings/machines/managed/machineSetupApply');
  const memberContext = { ...context, expectedAccountId: lifetime.scope.accountId };
  const presets = await createMachinePresetCollectionClient(lifetime.scope, homeId).list({ sharedWithTeamId: team.id });
  if (presets.kind !== 'succeeded') throw new Error(`Member preset list refused (${presets.code})`);
  const preset = presets.value.find(entry => entry.id === presetId && entry.revision === originalPreset.revision);
  if (!preset || !isOpenedManagedMachinePresetV1(preset)) throw new Error('Member could not open the published Team preset');
  const prepared = await prepareMachineSetupPresetApplyInput({
    executeAction: ui.execute, context: memberContext, homeId, machineId, preset, isCurrent: lifetime.isCurrent,
  });
  if (!prepared) throw new Error('Initial preset review did not complete');
  if (!prepared.ok) throw new Error(`Initial preset review refused (${prepared.errorCode}, ${prepared.failureCause?.phase ?? 'unknown phase'})`);
  const initialApply = await ui.executeConfirmed('machines.setup.apply', prepared.input, memberContext);
  if (!initialApply.ok) throw new Error(`Initial preset Apply refused (${initialApply.errorCode})`);
  const { operationId: initialPresetOperationId } = MachineSetupApplyResultV1Schema.parse(initialApply.result);
  expect(await observe(initialPresetOperationId, { waitForTerminal: true })).toMatchObject({ state: 'succeeded' });
  expect(await readFile(presetMarker, 'utf8')).toBe('1');

  let selectedSource: ReturnType<typeof useProjectSource> | null = null;
  let catalog: ReturnType<typeof useProjectSources> | null = null;
  let notices: ReturnType<typeof useMachinePresetUpdates> = [];
  let setupObservation: unknown;
  function SelectedSources() {
    setupObservation = useMachineField(machineId, 'daemonState', 'setup', { serverId: lifetime.scope.serverId });
    selectedSource = useProjectSource(lifetime, original.id);
    catalog = useProjectSources(lifetime.scope, { lifetime, sharedWithTeamId: team.id });
    notices = useMachinePresetUpdates({ serverId: lifetime.scope.serverId, machineId, active: true });
    return null;
  }
  const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials, children: React.createElement(SelectedSources) }));
  try {
    await vi.waitFor(() => expect(catalog?.state.rows.find(source => source.id === original.id)?.revision).toBe(original.revision));
    await waitFor(() => selectedSource?.source?.source.revision === original.revision,
      { context: 'mounted accepted Source read before publication', timeoutMs: 30_000 });
    const updated = await publish('printf updated > accepted-version', original.revision);
    await waitFor(() => selectedSource?.source?.source.revision === updated.revision,
      { context: 'mounted accepted Source receives the author revision', timeoutMs: 30_000 });
    await waitFor(() => catalog?.state.rows.find(source => source.id === updated.id)?.revision === updated.revision,
      { context: 'mounted Team catalog retains the updated Source', timeoutMs: 30_000 });
    const readPresetHeaders = () => readMachinePresetRevisionsSnapshot(
      lifetime.scope.serverId, homeId, accountId, { presetIds: [presetId] },
    );
    await vi.waitFor(() => expect(setupObservation).toMatchObject({
      attachedPresets: [expect.objectContaining({ kind: 'accountPreset', presetId,
        presetRevision: originalPreset.revision, setupRevision: originalPreset.setupRevision })],
    }), { timeout: 15_000 });
    await vi.waitFor(() => {
      const headers = readPresetHeaders();
      expect(headers.error, 'settled member preset headers').toBeNull();
      expect(headers.value?.[presetId], 'member initial preset header').toMatchObject({
        revision: originalPreset.revision, setupRevision: originalPreset.setupRevision,
      });
    }, { timeout: 15_000 });
    // A separately credentialed CLI writer keeps the member App mounted on its own Account.
    const updatedPreset = readSavedPreset(await author.execute('machines.presets.update', {
      id: presetId, homeId, expectedRevision: originalPreset.revision, patch: await sealPreset('2'),
    }, { presentUserConfirmation: { actionId: 'machines.presets.update' } }));
    expect(updatedPreset.setupRevision).toBeGreaterThan(originalPreset.setupRevision!);
    await vi.waitFor(() => {
      const headers = readPresetHeaders();
      expect(headers.error, 'settled member preset headers after publication').toBeNull();
      expect(headers.value?.[presetId], 'member updated preset header').toMatchObject({
        revision: updatedPreset.revision, setupRevision: updatedPreset.setupRevision,
      });
    }, { timeout: 20_000 });
    await waitFor(() => notices.some(notice => notice.kind === 'changed' && notice.presetId === presetId
      && notice.setupRevision === updatedPreset.setupRevision), { context: 'member sees the changed preset' });
    const retained = await ui.execute('projects.inspect', { workspace: opened.workspace, read: { kind: 'setup' } }, context);
    expect(retained).toMatchObject({ ok: true });
    expect(JSON.stringify(retained)).toContain(acceptedDigest);
    expect(JSON.stringify(retained)).not.toContain('printf updated');
    expect(await readFile(join(folder, 'accepted-version'), 'utf8')).toBe('original');
    expect(await readFile(presetMarker, 'utf8')).toBe('1');
    // Only the person's explicit accept changes the attached input, and only
    // native consent runs it. A stale reviewed digest keeps the owner's reason.
    expect(await accept(accepted.revision)).toMatchObject({ ok: true });
    const changedReview = await hold();
    expect(changedReview.digest).not.toBe(initialReview.digest);
    const stale = await ui.executeConfirmed('projects.prepare', { workspace: opened.workspace, phase: 'setup',
      heldOperationId: changedReview.operationId, expectedEffectDigest: initialReview.digest, consentScope: 'thisTime' }, context);
    if (!stale.ok) throw new Error(`Stale Project Apply refused (${stale.errorCode})`);
    expect(ProjectCommandActionOutputV1Schema.parse(stale.result).operation).toMatchObject({
      operationId: changedReview.operationId, setupReview: { code: 'project_setup_effect_changed' },
    });
    expect(await readFile(join(folder, 'accepted-version'), 'utf8')).toBe('original');
    const rereviewed = await observe(changedReview.operationId, { refreshSetupReview: true });
    expect(rereviewed.setupReview?.reviewedEffectDigest).toBe(changedReview.digest);
    await apply(changedReview, 'thisTime');
    expect(await readFile(join(folder, 'accepted-version'), 'utf8')).toBe('updated');
    expect(await readFile(presetMarker, 'utf8')).toBe('1');
    const nextPreset = await ui.execute('machines.setup.plan', { ...machineTarget, mode: 'effects',
      candidatePreset: { presetId, presetRevision: updatedPreset.revision },
    }, memberContext);
    if (!nextPreset.ok) throw new Error(`Updated preset review refused (${nextPreset.errorCode})`);
    const nextPresetPlan = MachineSetupPlanResultV1Schema.parse(nextPreset.result);
    const applied = await ui.executeConfirmed('machines.setup.apply', { ...machineTarget,
      targets: [machineSetupApplyTargetFromPlanV1(machineTarget, nextPresetPlan)] }, context);
    if (!applied.ok) throw new Error(`Updated preset Apply refused (${applied.errorCode})`);
    const { operationId } = MachineSetupApplyResultV1Schema.parse(applied.result);
    expect(await observe(operationId, { waitForTerminal: true })).toMatchObject({ state: 'succeeded' });
    expect(await readFile(presetMarker, 'utf8')).toBe('12');
    await waitFor(() => !notices.some(notice => notice.presetId === presetId),
      { context: 'member receives the applied preset observation' });
  } finally { await screen.unmount(); }
});

it('TS.D.memberSources keeps a repository-free Source shared by another principal visible on Team setup', async () => {
  if (!ui || !fixture) throw new Error('UI Action client not started');
  const context = { surface: 'ui', authority: 'present_user', serverId: ui.serverId,
    actionCaller: { kind: 'host' } } as const;
  const folder = join(testDir, 'member-source-control');
  await mkdir(folder, { recursive: true });
  // P04: the owner Account reaches the real server and daemon before testing the member projection.
  expect(await ui.executeConfirmed('projects.open', { serverId: ui.serverId, machineId,
    source: { kind: 'folder', path: folder }, materialization: { kind: 'attach' } }, context))
    .toMatchObject({ ok: true, result: { kind: 'opened', directory: folder } });
  const createdTeam = await ui.executeConfirmed('teams.create', { v: 1, name: 'Member setup Sources',
    initialOwnerAccountId: accountId, requestKey: randomUUID() }, context);
  if (!createdTeam.ok) throw new Error(createdTeam.errorCode);
  const team = TeamCreationResultV1Schema.parse(createdTeam.result);
  // Captured QA shape: an Account-owned Source shared with the Team, with no repository selector.
  const createdSource = await ui.executeConfirmed('projects.sources.create', { serverId: ui.serverId,
    name: 'Shared setup without a repository', requestKey: randomUUID(),
    audience: [{ principal: { kind: 'team', teamId: team.id }, level: 'view' }] }, context);
  if (!createdSource.ok) throw new Error(createdSource.errorCode);
  const source = ProjectSourcesReadOutputV1Schema.parse(createdSource.result);
  if (!source.ok) throw new Error(source.error);
  expect(source.source.repository).toBeUndefined();
  const invitation = await ui.executeConfirmed('teams.invitations.create', { v: 1, teamId: team.id,
    role: 'member', historyAccess: 'from_membership', recipientEmail: null, requestKey: randomUUID() }, context);
  if (!invitation.ok) throw new Error(invitation.errorCode);
  const { joinUrl } = TeamInvitationCreateResultV1Schema.parse(invitation.result);
  if (!joinUrl) throw new Error('Invitation URL unavailable');
  const recipient = await fixture.createAccount('setup-source-recipient');
  await ui.close();
  ui = undefined;
  const recipientUi = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: recipient.uiCredentials });
  try {
    await waitFor(() => recipientUi.isAccountReady(), { timeoutMs: 60_000 });
    const recipientAccountId = readAccountIdFromToken(recipient.credentials.token);
    if (!recipientAccountId) throw new Error('Recipient Account identity unavailable');
    const recipientContext = { ...context, serverId: recipientUi.serverId, expectedAccountId: recipientAccountId };
    const accepted = await recipientUi.executeConfirmed('teams.invitations.accept', {
      v: 1, token: new URL(joinUrl).pathname.split('/').at(-1)!,
    }, recipientContext);
    expect(accepted, 'the signed-in recipient accepts the Team invitation')
      .toMatchObject({ ok: true, result: { outcome: 'joined' } });
    // Native read controls distinguish query/admission defects from a consumer dropping the admitted row.
    expect(await recipientUi.execute('teams.get', { v: 1, teamId: team.id }, recipientContext))
      .toMatchObject({ ok: true, result: { id: team.id, hasSetup: true } });
    expect(await recipientUi.execute('projects.sources.list', {
      serverId: recipientUi.serverId, sharedWithTeamId: team.id,
    }, recipientContext)).toMatchObject({ ok: true, result: { ok: true,
      sources: [expect.objectContaining({ id: source.source.id, createdByAccountId: accountId })] } });
    const { TeamSetupScreen } = await import('../../../../apps/ui/sources/components/teams/setup/TeamSetupScreen');
    const { AuthenticatedTeamSetupPlanProvider } = await import('../../../../apps/ui/sources/components/teams/setup/TeamSetupPlanProvider');
    const { InjectedAuthProvider } = await import('../../../../apps/ui/sources/auth/context/AuthContext');
    const { renderScreen } = await import('../../../../apps/ui/sources/dev/testkit');
    const screen = await renderScreen(React.createElement(InjectedAuthProvider, { credentials: recipient.uiCredentials,
      children: React.createElement(AuthenticatedTeamSetupPlanProvider, null,
        React.createElement(TeamSetupScreen, { serverId: recipientUi.serverId, teamId: team.id })) }));
    try {
      await vi.waitFor(() => expect(screen.findByTestId(`team-setup-source:${source.source.id}`), screen.getTextContent()).not.toBeNull(),
        { timeout: 60_000 });
      expect(screen.findByTestId('team-setup-empty')).toBeNull();
      expect(screen.getTextContent()).toContain(source.source.name);
      expect(screen.findByTestId(`team-setup-repository-include:${source.source.id}`)).toBeNull();
    } finally { await screen.unmount(); }
  } finally {
    await recipientUi.close();
  }
});
