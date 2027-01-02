import React from 'react';
import { randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { router } from 'expo-router';
import { connectUiActionClient } from '@happier-tests/ui-action-client';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamInvitationCreateResultV1Schema } from '@happier-dev/protocol/teams/invitation';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { TEAM_SETUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { MACHINE_SETUP_PLAN_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';

import { TeamJoinScreen } from '../../../../apps/ui/sources/components/teams/join/TeamJoinScreen';
import { teamSetupPath } from '../../../../apps/ui/sources/components/settings/teams/teamsRoutes';
import { renderHook, renderScreen } from '../../../../apps/ui/sources/dev/testkit';
import { captureActiveServerAccountScopeLifetime, getActiveServerAccountScope } from '../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope';
import { storage } from '../../../../apps/ui/sources/sync/domains/state/storage';
import { createMachinePresetCollectionClient } from '../../../../apps/ui/sources/sync/ops/machines/machinePresetCollectionClient';
import { createProjectManifestActionClient } from '../../../../apps/ui/sources/components/projects/projectSetup/projectManifestActionClient';
import { createFrontDoorActionExecute } from '../../../../apps/ui/sources/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readNewSessionDraftProjectionFromRepository } from '../../../../apps/ui/sources/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { createNewSessionComposerDocumentOwner } from '../../../../apps/ui/sources/components/sessions/composer/newSessionComposerDocumentOwner';
import { resetRuntimeFetch, setRuntimeFetch } from '../../../../apps/ui/sources/utils/system/runtimeFetch';
import { prepareLocalSessionDraftScope } from '../../../../apps/ui/sources/sync/ops/sessionDrafts/sessionDraftRepository';
import { classifyPairingLink } from '../../../../apps/ui/sources/auth/pairing/classifyPairingLink';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { repoRootDir } from '../../src/testkit/paths';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { readLoggedCommandProcessOutcome, runLoggedCommandWithOutcome } from '../../src/testkit/process/spawnProcess';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { createServerLightDatabaseClient } from '../../src/testkit/process/serverLightDatabase';
import { encryptDataKeyBase64 } from '../../src/testkit/rpcCrypto';

const testDir = createRunDirs({ runLabel: 'core' }).testDir(`team-join-${randomUUID()}`);
let fixture: TeamSetupFFixture | undefined;
let ui: Awaited<ReturnType<typeof connectUiActionClient>> | undefined;
let machineId: string;
let invitationUrl: string;
let teamId: string;
let homeId: string;
let teamRepositorySourceId: string;
let member: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
let existingMember: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
let existingMemberInvitationToken: string;
let existingMachine: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
const cliLaunchSpec = { command: process.execPath, args: ['--import',
  resolve(repoRootDir(), 'packages/cli-common/registerSourceRuntime.mjs'),
  resolve(repoRootDir(), 'apps/cli/src/index.ts')], cwd: repoRootDir() };

beforeAll(async () => {
  fixture = await startTeamSetupFFixture({ testDir,
    dbProvider: process.env.HAPPIER_E2E_DB_PROVIDER === 'sqlite' ? 'sqlite' : 'postgres' });
  homeId = fixture.serverId;
  const owner = await fixture.createAccount('owner');
  await fixture.claimHomeOwner(owner);
  const ownerMachine = await fixture.enrollDaemon(owner, { cliLaunchSpec });
  const ownerUi = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: owner.uiCredentials });
  try {
    await waitFor(() => ownerUi.isAccountReady(), { timeoutMs: 60_000 });
    const context = { surface: 'ui', authority: 'present_user', serverId: ownerUi.serverId,
      actionCaller: { kind: 'host' } } as const;
    const ownerAccountId = getActiveServerAccountScope()?.accountId;
    if (!ownerAccountId) throw new Error('Fixture owner Account unavailable');
    await waitFor(() => ownerUi.isMachineActive(ownerMachine.target.machineId), { timeoutMs: 60_000 });
    const controlFolder = join(testDir, 'known-good-owner-project');
    await mkdir(controlFolder, { recursive: true });
    const control = await ownerUi.executeConfirmed('projects.open', { serverId: ownerUi.serverId,
      machineId: ownerMachine.target.machineId, source: { kind: 'folder', path: controlFolder },
      materialization: { kind: 'attach' } }, context);
    expect(control).toMatchObject({ ok: true, result: { kind: 'opened', directory: controlFolder } });
    const created = await ownerUi.executeConfirmed('teams.create', { v: 1, name: 'D Join', requestKey: randomUUID(),
      initialOwnerAccountId: ownerAccountId }, context);
    expect(created.ok).toBe(true);
    if (!created.ok) throw new Error(`Team creation refused: ${created.errorCode}`);
    teamId = TeamCreationResultV1Schema.parse(created.result).id;
    const sharedSource = await ownerUi.executeConfirmed('projects.sources.create', {
      serverId: ownerUi.serverId, requestKey: randomUUID(), name: 'Team first project',
      owner: { kind: 'team', teamId },
      repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
        repository: { nameWithOwner: 'happier-dev/onboarding', cloneUrl: 'https://github.com/happier-dev/onboarding.git' }, protocol: 'https' },
    }, context);
    if (!sharedSource.ok) throw new Error(`Team Source creation refused: ${sharedSource.errorCode}`);
    const createdSource = ProjectSourcesReadOutputV1Schema.parse(sharedSource.result);
    expect(createdSource).toMatchObject({ ok: true });
    if (!createdSource.ok) throw new Error(`Team Source unavailable: ${createdSource.error}`);
    teamRepositorySourceId = createdSource.source.id;
    const invited = await ownerUi.executeConfirmed('teams.invitations.create', { v: 1, teamId,
      role: 'member', historyAccess: 'from_membership', recipientEmail: null, requestKey: randomUUID() }, context);
    expect(invited.ok).toBe(true);
    if (!invited.ok) throw new Error(`Invitation creation refused: ${invited.errorCode}`);
    const { joinUrl } = TeamInvitationCreateResultV1Schema.parse(invited.result);
    if (!joinUrl) throw new Error('Invitation did not publish its one-time join URL');
    invitationUrl = joinUrl;
    const existingInvitation = await ownerUi.executeConfirmed('teams.invitations.create', { v: 1, teamId,
      role: 'member', historyAccess: 'from_membership', recipientEmail: null, requestKey: randomUUID() }, context);
    if (!existingInvitation.ok) throw new Error(`Existing-Machine invitation refused: ${existingInvitation.errorCode}`);
    const existingUrl = TeamInvitationCreateResultV1Schema.parse(existingInvitation.result).joinUrl;
    if (!existingUrl) throw new Error('Existing-Machine invitation URL unavailable');
    existingMemberInvitationToken = new URL(existingUrl).pathname.split('/').at(-1)!;
  } finally { await ownerUi.close(); }
  existingMember = await fixture.createAccount('existing-member');
  existingMachine = await fixture.enrollDaemon(existingMember, { cliLaunchSpec });
  machineId = existingMachine.target.machineId;
  member = await fixture.createAccount('fresh-member');
  ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: member.uiCredentials });
  await waitFor(() => ui!.isAccountReady(), { timeoutMs: 60_000 });
  // Let each startup phase enforce its own deadline across both daemon enrollments.
}, 0);

afterAll(async () => {
  const failures: unknown[] = [];
  for (const stop of [() => ui?.close(), () => fixture?.stop()]) {
    try { await stop(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, 'D1 fixture cleanup failed');
});

it('TS.D.join continues the admitted Account into setup instead of ending at Open Team', async () => {
  const admittedScope = getActiveServerAccountScope();
  if (!admittedScope) throw new Error('Fresh member Account unavailable');
  await prepareLocalSessionDraftScope(admittedScope);
  const context = { surface: 'ui', authority: 'present_user', serverId: ui!.serverId,
    expectedAccountId: admittedScope.accountId, actionCaller: { kind: 'host' } } as const;
  // The owner-principal projects.open control ran before this fresh Account was created.
  expect(Object.keys(storage.getState().machines)).toEqual([]);
  const entry = classifyPairingLink(invitationUrl);
  if (entry?.kind !== 'team_join') throw new Error('Invitation did not resolve to the Team join route');
  const invitation = new URL(entry.path, fixture!.server.baseUrl);
  const token = invitation.pathname.split('/').at(-1);
  if (!token) throw new Error('Team join route omitted its token');
  const requests: string[] = [];
  setRuntimeFetch(async (input, init) => {
    requests.push(new URL(input instanceof Request ? input.url : String(input)).pathname);
    return fetch(input, init);
  });
  const navigation = vi.spyOn(router, 'replace').mockClear();
  const joinScreen = await renderScreen(React.createElement(TeamJoinScreen, {
    token,
    homeTarget: invitation.searchParams.get('target'),
    targetBinding: invitation.searchParams.get('targetBinding'),
  }));
  try {
    await waitFor(() => Boolean(joinScreen.findByTestId('team-auth-entry-join')), { timeoutMs: 60_000 });
    // This observes HTTP resource reads only; Machine RPC count is not inferred from it.
    expect(requests.filter(path => path.includes('/projects/sources') || path.includes('/machines/presets'))).toEqual([]);
    await joinScreen.pressByTestIdAsync('team-auth-entry-join');
    await waitFor(() => Boolean(joinScreen.findByTestId('team-auth-entry-admission-complete-action')), { timeoutMs: 60_000 });
    expect(navigation).not.toHaveBeenCalled();
    expect(await ui!.execute('teams.get', { v: 1, teamId }, context))
      .toMatchObject({ ok: true, result: { id: teamId, hasSetup: true } });
    await vi.waitFor(() => expect(joinScreen.findByTestId('team-join-joined-summary-projectSources')).not.toBeNull(), { timeout: 60_000 });
    await joinScreen.pressByTestIdAsync('team-auth-entry-admission-complete-setup');
    await waitFor(() => navigation.mock.calls.length > 0, { timeoutMs: 60_000 });
    expect(navigation).toHaveBeenCalledExactlyOnceWith(teamSetupPath({ serverId: ui!.serverId, teamId }));
    expect(requests.filter(path => path === '/v1/team-invitations/accept')).toHaveLength(1);
  } finally {
    await joinScreen.unmount();
    navigation.mockRestore();
    resetRuntimeFetch();
  }
  const { useTeamSetupPlan } = await import('../../../../apps/ui/sources/components/teams/setup/useTeamSetupPlan');
  const lifetime = captureActiveServerAccountScopeLifetime();
  if (!lifetime) throw new Error('Admitted Account lifetime unavailable');
  let freshTaskDraftId: string | undefined;
  const composer = createFrontDoorActionExecute(undefined, { sessionAuthoringPresentation: {
    navigateToNewSession: input => { freshTaskDraftId = input.draftId; },
  } });
  const setupHook = await renderHook(() => useTeamSetupPlan(composer, context));
  try {
    const paired = await fixture!.enrollDaemon(member, { cliLaunchSpec });
    const freshMachineId = paired.target.machineId;
    await waitFor(() => ui!.isMachineActive(freshMachineId), { timeoutMs: 60_000 });
    const folder = join(testDir, 'first-project');
    await mkdir(folder, { recursive: true });
    const prepared = await setupHook.getCurrent().prepare({ target: { serverId: ui!.serverId, homeId, machineId: freshMachineId },
      repositories: [{ id: 'first-project', input: { source: { kind: 'folder', path: folder }, materialization: { kind: 'attach' } } }],
      isCurrent: lifetime.isCurrent });
    if (!prepared?.ok) throw new Error('Fresh member setup plan unavailable');
    const settled = await setupHook.getCurrent().run({ plan: prepared.plan });
    expect(settled.repositories).toMatchObject([{ id: 'first-project', result: { ok: true, result: { kind: 'opened', directory: folder } } }]);
    const opened = settled.repositories[0]?.result;
    if (!opened?.ok) throw new Error('Fresh project not opened');
    const firstProject = OpenProjectResultV1Schema.parse(opened.result);
    if (firstProject.kind !== 'opened') throw new Error('Fresh project not ready');
    expect(freshTaskDraftId).toBeUndefined();
    const authored = await setupHook.getCurrent().openFirstTask({ project: firstProject, machineId: freshMachineId, lifetime,
      prompt: 'Inspect this project and suggest a first task.' });
    expect(authored.kind).toBe('opened');
    expect(freshTaskDraftId).toBeTruthy();
    const scope = getActiveServerAccountScope();
    if (!scope || !freshTaskDraftId) throw new Error('Fresh member editable composer unavailable');
    expect(readNewSessionDraftProjectionFromRepository({ scope, draftId: freshTaskDraftId })?.draft).toMatchObject({
      input: 'Inspect this project and suggest a first task.',
    });
  } finally {
    await setupHook.unmount();
  }
});

it('TS.D.selectedEffects applies only selected Machine setup and opens an editable first task', async () => {
  await ui!.close();
  ui = await connectUiActionClient({ serverUrl: fixture!.server.baseUrl, credentials: existingMember.uiCredentials });
  await waitFor(() => ui!.isAccountReady() && ui!.isMachineActive(machineId), { timeoutMs: 60_000 });
  const scope = getActiveServerAccountScope();
  if (!scope) throw new Error('Member Account not ready');
  await prepareLocalSessionDraftScope(scope);
  const context = { surface: 'ui', authority: 'present_user', serverId: ui!.serverId,
    expectedAccountId: scope.accountId, actionCaller: { kind: 'host' } } as const;
  const admission = await ui!.executeConfirmed('teams.invitations.accept', { v: 1, token: existingMemberInvitationToken }, context);
  expect(admission).toMatchObject({ ok: true, result: { outcome: 'joined', teamId } });
  const marker = join(testDir, 'selected-setup.txt');
  const presets = createMachinePresetCollectionClient(scope, homeId);
  const saved = await presets.saveDraft({ id: randomUUID(), owner: { kind: 'account', accountId: scope.accountId },
    draft: { name: 'Existing member setup', setup: { scripts: [{ body: `printf selected > '${marker.replaceAll("'", "'\\''")}'` }] } } });
  expect(saved.kind).toBe('succeeded');
  if (saved.kind !== 'succeeded' || saved.value.kind !== 'saved') throw new Error('Member setup preset unavailable');
  const directory = join(testDir, 'selected-project');
  await mkdir(directory, { recursive: true });
  execFileSync('git', ['init', '--quiet', directory]);
  execFileSync('git', ['-C', directory, 'config', 'remote.origin.url', 'https://github.com/happier-dev/onboarding.git']);
  const dirtyPath = join(directory, 'person-draft.txt');
  await writeFile(dirtyPath, 'Keep my unfinished work\n');
  const existing = await ui!.executeConfirmed('projects.open', { serverId: ui!.serverId, machineId,
    source: { kind: 'folder', path: directory }, materialization: { kind: 'attach' } }, context);
  if (!existing.ok) throw new Error(`Existing checkout unavailable: ${existing.errorCode}`);
  const checkout = OpenProjectResultV1Schema.parse(existing.result);
  if (checkout.kind !== 'opened' || !('machineId' in checkout.workspace)) throw new Error('Existing checkout not opened on member Machine');
  const sourceRead = await ui!.execute('projects.sources.read', { serverId: ui!.serverId, sourceId: teamRepositorySourceId }, context);
  if (!sourceRead.ok) throw new Error(`Member could not read the Team Source: ${sourceRead.errorCode}`);
  const sourceResult = ProjectSourcesReadOutputV1Schema.parse(sourceRead.result);
  if (!sourceResult.ok) throw new Error(`Team Source unavailable: ${sourceResult.error}`);
  const source = sourceResult.source;
  const selector = source.repository;
  if (!selector) throw new Error('Joined Team repository fixture unavailable');
  let draftId: string | undefined;
  const executeAction = createFrontDoorActionExecute(undefined, { sessionAuthoringPresentation: {
    navigateToNewSession: input => { draftId = input.draftId; },
  } });
  const missingFolder = { source: { kind: 'folder' as const, path: join(testDir, 'unavailable-checkout') },
    materialization: { kind: 'attach' as const } };
  // Characterize the real owner refusal, then require the batch receiver to retain it.
  const nativeRefusal = await executeAction.confirmed('projects.open', {
    ...missingFolder, serverId: ui!.serverId, machineId,
  }, context);
  const missingDirectory = nativeRefusal.ok
    ? { ok: true, result: { kind: 'refused', code: 'invalid_directory' } }
    : { ok: false, errorCode: 'invalid_directory' };
  expect(nativeRefusal, JSON.stringify(nativeRefusal)).toMatchObject(missingDirectory);
  const { useTeamSetupPlan } = await import('../../../../apps/ui/sources/components/teams/setup/useTeamSetupPlan');
  const { useTeamSetupBatchProgress } = await import('../../../../apps/ui/sources/components/teams/setup/useTeamSetupBatchProgress');
  const setupHook = await renderHook(() => {
    const controller = useTeamSetupPlan(executeAction, context);
    return { ...controller, repositoryProgress: useTeamSetupBatchProgress(controller.batch, source.id) };
  });
  const lifetime = captureActiveServerAccountScopeLifetime();
  if (!lifetime) throw new Error('Member Account lifetime unavailable');
  const prepare = () => setupHook.getCurrent().prepare({ target: { serverId: ui!.serverId, homeId, machineId },
    preset: saved.value.preset, isCurrent: lifetime.isCurrent,
    repositories: [{ id: 'unavailable-checkout', input: missingFolder }, { id: source.id, input: {
      source: { kind: 'source', id: source.id, revision: source.revision, selector, checkout: checkout.workspace },
      materialization: { kind: 'attach' },
    } }],
  });
  const planPath = `/v1/actions/${MACHINE_SETUP_PLAN_ACTION_ID_V1}`;
  const reads: string[] = [];
  let planCalls = 0;
  setRuntimeFetch((input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    if (path === planPath) planCalls++;
    if (path.startsWith('/v1/artifacts/') || path.includes('/projects/sources')) reads.push(path);
    return fetch(input, init);
  });
  const measure = async () => {
    planCalls = 0;
    reads.length = 0;
    const plan = await prepare();
    return { plan, requests: reads.slice().sort(), planCalls };
  };
  const preparing = async () => {
    const before = await measure();
    if (process.env.HAPPIER_E2E_DB_PROVIDER === 'sqlite') return before.plan;
    await seedUnrelatedInventory(scope.accountId);
    const grown = await measure();
    expect(before.plan?.ok).toBe(true);
    expect(grown.planCalls).toBe(before.planCalls);
    expect(grown.requests).toEqual(before.requests);
    expect(grown.planCalls).toBeGreaterThan(0);
    console.info('TS.D.selectedEffects growth measurements', { inventory: [100, 1000, 2000],
      before: { nativePlanRequests: before.planCalls, bodyRequests: before.requests.length },
      grown: { nativePlanRequests: grown.planCalls, bodyRequests: grown.requests.length } });
    return grown.plan;
  };
  let prepared: Awaited<ReturnType<typeof prepare>>;
  try { prepared = await preparing(); } finally { resetRuntimeFetch(); }
  expect(prepared?.ok).toBe(true);
  if (!prepared?.ok) throw new Error('Machine effects review unavailable');
  // Review alone must not run executable preset bytes.
  await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  try {
    const settled = await setupHook.getCurrent().run({ plan: prepared.plan,
      selection: { team: { serverId: ui!.serverId, teamId }, lifetime, sources: [source] } });
    expect(settled.machine).toMatchObject({ ok: true, result: { operationId: expect.any(String) } });
    expect(settled.machineSettlement).toBeNull();
    expect(await readFile(marker, 'utf8')).toBe('selected');
    expect(settled.repositories[0]).toMatchObject({ id: 'unavailable-checkout',
      result: missingDirectory });
    expect(settled.completed).toBe(false);
    const opened = settled.repositories[1]?.result;
    if (!opened) throw new Error('Selected project was not attempted');
    if (!opened.ok) throw new Error(`Selected project refused: ${opened.errorCode}`);
    const openedProject = OpenProjectResultV1Schema.parse(opened.result);
    if (openedProject.kind !== 'opened') throw new Error(`Project not opened: ${openedProject.kind}`);
    await waitFor(() => setupHook.getCurrent().repositoryProgress?.ready === true, { timeoutMs: 60_000 });
    expect(setupHook.getCurrent().repositoryProgress).toMatchObject({ phase: 'ready', queued: false,
      team: { serverId: ui!.serverId, teamId }, source: { id: source.id, name: source.name },
      target: { serverId: ui!.serverId, homeId, machineId } });
    expect(setupHook.getCurrent().batch?.selection.repositories).toHaveLength(1);
    expect(openedProject.directory).toBe(directory);
    expect(await readFile(dirtyPath, 'utf8')).toBe('Keep my unfinished work\n');
    // R-D2: setup edits reference-only Project metadata through the existing writer;
    // agent service choices remain with F defaults and ordinary Session admission.
    if (!openedProject.facts?.projectKey) throw new Error('Project binding target unavailable');
    const projectRef = { serverId: ui!.serverId, projectKey: openedProject.facts.projectKey };
    const organization = storage.getState().projectAccountRows?.organizations.find(row =>
      row.key.serverId === projectRef.serverId && row.key.projectKey === projectRef.projectKey);
    const projectClient = createProjectManifestActionClient({ workspace: checkout.workspace,
      expectedAccountId: scope.accountId, execute: executeAction, signal: lifetime.signal });
    const reference = { ref: 'happier:shared-secret:v1:member-selected-key', revision: 1 };
    const bound = await projectClient.updateEnvironmentBinding({ projectRef,
      expectedRevision: organization?.revision ?? 'absent', environmentBinding: { name: 'DEPLOY_TOKEN', reference } });
    expect(bound).toMatchObject({ ok: true, row: { environmentBindings: { v: 1,
      bindings: { DEPLOY_TOKEN: reference } } } });
    if (!bound.ok || !('row' in bound)) throw new Error('Project binding writer refused the selected reference');
    const removed = await projectClient.updateEnvironmentBinding({ projectRef, expectedRevision: bound.revision,
      environmentBinding: { name: 'DEPLOY_TOKEN', reference: null } });
    expect(removed.ok).toBe(true);
    if (!removed.ok || !('row' in removed)) throw new Error('Project binding removal refused');
    expect(removed.row.environmentBindings?.bindings.DEPLOY_TOKEN).toBeUndefined();
    expect(draftId).toBeUndefined();
    const authored = await setupHook.getCurrent().openFirstTask({ project: openedProject, machineId, lifetime,
      prompt: 'Review the project and propose the first change.' });
    expect(authored.kind).toBe('opened');
    expect(draftId).toBeTruthy();
    if (!draftId) throw new Error('Normal task composer was not opened');
    await waitFor(async () => {
      try { return await readFile(marker, 'utf8') === 'selected'; } catch { return false; }
    }, { timeoutMs: 60_000 });
    expect(readNewSessionDraftProjectionFromRepository({ scope, draftId })?.draft).toMatchObject({
      input: 'Review the project and propose the first change.', selectedMachineId: machineId, selectedPath: directory,
    });
    const composer = createNewSessionComposerDocumentOwner({ scope, ref: { kind: 'newSession', instanceId: draftId } });
    const current = composer.read();
    composer.apply(current.revision, { text: 'My edited first task', references: [], attachments: [] });
    expect(readNewSessionDraftProjectionFromRepository({ scope, draftId })?.draft.input).toBe('My edited first task');
  } finally { await setupHook.unmount(); }
});

async function seedUnrelatedInventory(accountId: string) {
  const databaseUrl = fixture?.server.databaseUrl;
  if (!databaseUrl) throw new Error('Selected effects growth requires the isolated PostgreSQL fixture');
  const dataKey = randomBytes(32);
  const wrapped = sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: existingMember.credentials.encryption.publicKey,
    randomBytes: length => randomBytes(length) });
  const machines = Array.from({ length: 100 }, () => ({ id: randomUUID(), accountId, dataEncryptionKey: wrapped,
    metadata: encryptDataKeyBase64({ host: 'unrelated', platform: 'linux', homeDir: '/home/unrelated',
      happyHomeDir: '/home/unrelated/.happier', happyCliVersion: 'test' }, dataKey) }));
  const sessions = Array.from({ length: 1_000 }, (_, index) => ({ id: randomUUID(), accountId, tag: randomUUID(),
    metadata: encryptDataKeyBase64({ path: '/home/unrelated', machineId: machines[index % machines.length]!.id,
      host: 'unrelated', flavor: 'claude' }, dataKey), agentState: encryptDataKeyBase64({ requests: {} }, dataKey) }));
  const db = await createServerLightDatabaseClient('postgres', databaseUrl);
  try {
    await db.$transaction(async tx => {
      expect(await tx.machine.createMany({ data: machines })).toEqual({ count: 100 });
      expect(await tx.session.createMany({ data: sessions })).toEqual({ count: 1_000 });
      expect(await tx.sessionDataKeyEnvelope.createMany({ data: sessions.map(({ id }) => ({
        sessionId: id, recipientAccountId: accountId, encryptedDataKey: wrapped,
      })) })).toEqual({ count: 1_000 });
      expect(await tx.$executeRawUnsafe(`INSERT INTO "ProjectSource" ("id", "createdByAccountId", "owner", "name", "audience", "attachments", "updatedAt")
        SELECT $1 || '-' || n::text, $2, jsonb_build_object('kind', 'account', 'accountId', $2::text), 'Unrelated Source', '[]'::jsonb, '[]'::jsonb, now()
        FROM generate_series(1, 2000) AS series(n)`, randomUUID(), accountId)).toBe(2_000);
    });
  } finally { await db.$disconnect(); }
}

it('TS.D.cliReview sends the reviewed batch to the signed-in requester App', async () => {
  if (!fixture) throw new Error('Team Setup fixture unavailable');
  await ui?.close();
  ui = await connectUiActionClient({ serverUrl: fixture.server.baseUrl, credentials: existingMember.uiCredentials });
  await waitFor(() => ui!.isAccountReady() && ui!.isMachineActive(machineId), { timeoutMs: 60_000 });
  const directory = join(testDir, 'cli-reviewed-project');
  await mkdir(directory, { recursive: true });
  const input = { serverId: ui.serverId, homeId, machineId,
    repositories: [{ id: 'cli-checkout', input: { serverId: ui.serverId, machineId,
      source: { kind: 'folder', path: directory }, materialization: { kind: 'attach' } } }] };
  const { Modal } = await import('../../../../apps/ui/sources/modal');
  const { ClientActionReverseRuntime } = await import('../../../../apps/ui/sources/components/appShell/runtime/ClientActionReverseRuntime');
  const receiver = await renderScreen(React.createElement(ClientActionReverseRuntime));
  const review = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  async function invoke(attempt: string, exitCode: number) {
    const stdoutPath = join(testDir, `cli-review-${attempt}.stdout.log`);
    const stderrPath = join(testDir, `cli-review-${attempt}.stderr.log`);
    const outcome = await runLoggedCommandWithOutcome({ ...cliLaunchSpec,
      args: ['--conditions=happier-source', ...cliLaunchSpec.args, 'actions', 'invoke', TEAM_SETUP_RUN_ACTION_ID_V1,
        '--input-json', JSON.stringify(input), '--server-id', existingMachine.cliServerId, '--json', '--yes'],
      env: { ...sanitizeCliTestEnv(process.env), HAPPIER_HOME_DIR: existingMachine.homeDir,
        HAPPIER_SERVER_URL: fixture!.server.baseUrl, HAPPIER_WEBAPP_URL: fixture!.server.baseUrl,
        HAPPIER_VARIANT: 'dev', CI: '1' },
      stdoutPath, stderrPath, timeoutMs: null,
    }).catch((error: unknown) => {
      const outcome = readLoggedCommandProcessOutcome(error);
      if (!outcome) throw error;
      return outcome;
    });
    const envelope = JSON.parse((await readFile(stdoutPath, 'utf8')).trim().split(/\r?\n/).at(-1) ?? '');
    expect(outcome).toEqual({ exitCode, signal: null });
    return envelope;
  }
  try {
    expect(await invoke('decline', 1)).toMatchObject({ v: 1, ok: false, error: { code: 'approval_canceled' } });
    expect(review).toHaveBeenCalledTimes(1);
    expect(await invoke('accept', 0)).toMatchObject({ v: 1, ok: true, data: { completed: true,
      repositories: [{ id: 'cli-checkout', result: { ok: true, result: { kind: 'opened', directory } } }] } });
    expect(review).toHaveBeenCalledTimes(2);
  } finally {
    review.mockRestore();
    await receiver.unmount();
  }
});
