
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { resolveOrganizationPolicyFilePath } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';
import { describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { connectUiPersonActionClient, connectUiSignedInActionClient, installBundledPluginUiDeclarationsForTests, installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/account/settings/personalSavedSecretActionsV1';
import { ActionApprovalRequestCreatedResultSchema, ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { PROMPT_DOC_ARTIFACT_KIND_V2 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { QualifiedConnectedAccountCredentialSnapshotV4Schema, QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { encodeQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { ProviderConnectionIdSchema, normalizeCustomProviderTemplateV1 } from '@happier-dev/protocol/providers';
import { DaemonProviderConnectionsDescribeResponseV1Schema, DaemonProviderModelProjectionResponseV1Schema } from '@happier-dev/protocol/rpc/providers';
import { ActionOperationListV1ResponseSchema, type ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { bindMachineAccessActionHttpRequestV1 } from '@happier-dev/protocol/actions/machineAccessActionFamily';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { SharedSavedSecretMutationOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, SESSION_MESSAGE_SEND_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ANTHROPIC_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { InternalTaskMutationOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { GITHUB_ISSUE_RESPONSE, GITHUB_FIXTURE_OWNER, GITHUB_FIXTURE_OTHER_REPOSITORY, GITHUB_FIXTURE_OTHER_REPOSITORY_ID } from '../../../plugins/scm-github/src/triage/__fixtures__/githubResponses';
import { GITHUB_PLUGIN_ID } from '../../../plugins/scm-github/src/observations/githubProviderContracts';
import { GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 } from '../../../plugins/scm-github/src/triage/contribution';
import { decodeGithubIssueBody, projectGithubEntry } from '../../../plugins/scm-github/src/triage/mapping/entry';
import { toTriageLocator, toTriageLocalRef } from '../../../plugins/scm-github/src/triage/mapping/protocol';
import { buildTriageEntryAttachmentPresentation, planTriageEntryAttachmentMutation } from '../../../plugins/triage/src/composer/mutationPlan';
import { INTERNAL_TASK_SOURCE_RECORD_V1 } from '../../../plugins/triage/src/internalTasks/configuration';
import { mountUiTriageDispatchComposer } from '@happier-tests/ui-action-client';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { BotTemplateDraftResultV1Schema, BotTemplateInstantiateResultV1Schema, BotTemplateReleaseResultV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionSchemasV1';
import { refuseAgentActionWithoutRequesterSignInV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { ScmComparisonCaptureOutputSchema } from '@happier-dev/protocol/scm/diffSummary';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { readReviewStartActionResultV1, readReviewWorkflowStartActionResultV1 } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { ExecutionRunGetResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ReviewListResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ReviewCommentListResponseV1Schema } from '@happier-dev/protocol/reviews/comments/actions';
import { openReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { reviewReviewerIdForSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { ReviewNativeNewRoundResultV1Schema } from '@happier-dev/protocol/reviews/reviewRoundActionsV1';
import { SESSION_FOLLOW_GUEST_SOURCE_KEY_ROUTE_V1, SessionFollowGuestSourceKeyRecipientResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import { SetSessionFollowSourceResponseSchema } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import { deriveSessionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { CREW_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions/crews/crewActionIdsV1';
import { CrewActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/crews/crewActionsV1';
import { SessionForkRpcSuccessSchema } from '@happier-dev/protocol/sessions/fork';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { TeamCredentialResourceDiscoveryPageV1Schema, TeamCredentialResourceEntitledPageV1Schema, TeamCredentialResourceSummaryV1Schema, teamCredentialDisplayNamePrivateLabelBindingV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { sessionModelSelectionV2TeamBindingIntent } from '@happier-dev/protocol/providers/selection/v2';
import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import type { TeamCredentialProviderApplicationQueryV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { createCredentialedAccountArtifactStore } from '../../../../apps/cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { prepareSavedSecretResourceCreateForOperation } from '../../../../apps/cli/src/settings/secrets/hydrateSavedSecretCatalog';
import { buildTestAccountCliAuthCredentials } from '../../src/testkit/cliAuth';
import { enrollProjectDaemonHome, startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, fakeClaudeEchoResponseText, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { CLAUDE_ACCOUNT_SERVICE as SERVICE, connectClaudeAccountForReconnect, connectEncryptedClaudeAccount, readClaudeSignInDeclaration } from '../../src/testkit/encryptedClaudeAccount';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { fetchJson } from '../../src/testkit/http';
import { startConnectedServiceRecoveryTokenServer } from '../../src/testkit/connectedServicesRecovery';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { listPendingQueueV2 } from '../../src/testkit/pendingQueueV2';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { waitFor, waitForApi } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { buildReviewTriageTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/triageTransition';
import { WorkflowInvocationGetResultV1Schema, WorkflowInvocationListResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunStartResultV1Schema, WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { ReviewFindingsApplyResultV1Schema } from '@happier-dev/protocol/reviews/reviewApplyV1';
import { readDaemonDiagnostics } from '../../src/testkit/daemon/daemon';
import { parsePendingDeliveryStatusV1 } from '@happier-dev/protocol/sessions/messages/pendingDeliveryStatusV1';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { redactHarnessLogText } from '../../src/testkit/process/harnessLogRedaction';

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
/** The variables of the Project folder below. The Agent notes a digest of each. */
const SHOP_NAMES = ['SHOP_TOKEN', 'SHOP_LATER_GONE', 'SHOP_FROM_START', 'SHOP_OWNER_ONLY'] as const;
type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;
type Execute = Parameters<Parameters<Person['withPersonActionClient']>[0]>[0];

async function accept(person: Person, actionId: ActionId, input: unknown) {
  const settled = await person.executeAsPerson(actionId, input);
  if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
  return settled.result;
}

function accountIdOf(person: Person) {
  const accountId = readAccountIdFromToken(person.credentials.token);
  if (!accountId) throw new Error('Fixture credential omitted its Account');
  return accountId;
}

/** One person's own Project in a folder of the computer: the variables it names, each filled from a secret of theirs unless it has no value. */
async function giveProject(baseUrl: string, person: Person, target: Readonly<{ serverId: string; machineId: string }>, path: string, variables: Readonly<Record<string, string | null>>) {
  const opened = OpenProjectResultV1Schema.parse(await accept(person, 'projects.open', { ...target,
    source: { kind: 'folder', path }, materialization: { kind: 'attach' } }));
  if (opened.kind !== 'opened' || !opened.facts?.projectKey) throw new Error(`Project open: ${opened.kind}`);
  const projectRef = { serverId: opened.workspace.serverId, projectKey: opened.facts.projectKey };
  type Act = (actionId: ActionId, input: unknown) => Promise<unknown>;
  const change = async (actionId: ActionId, input: Readonly<Record<string, unknown>>, act: Act = (id, value) => accept(person, id, value)) => {
    const changed = await act(actionId, { projectRef, expectedRevision: await person.readProjectOrganizationRevision(projectRef), ...input });
    expect(changed, `${actionId}: ${JSON.stringify(changed)}`).toMatchObject({ ok: true });
  };
  const bind = (name: string, reference: Readonly<{ ref: string; revision: number }> | null, act?: Act) =>
    change('projects.organization.update', { environmentBinding: { name, reference } }, act);
  await change('projects.setup.set', { workspace: opened.workspace, intent: { kind: 'personal', setupOverrides: { version: 1,
    environmentVariables: Object.keys(variables).map(name => ({ name, kind: 'secret', required: name !== 'SHOP_LATER_GONE' })) } } });
  for (const [name, value] of Object.entries(variables)) {
    if (value === null) continue;
    const resourceId = randomUUID();
    const secret = SharedSavedSecretMutationOutputV1Schema.parse(await accept(person, 'secrets.shared.create',
      await prepareSavedSecretResourceCreateForOperation({ credentials: person.credentials, accountId: accountIdOf(person), accountMode: 'e2ee',
        resourceId, displayName: name, kind: 'token', value, serverHttpBaseUrl: baseUrl })));
    await bind(name, { ref: formatSharedSavedSecretRefV1(resourceId), revision: secret.revision });
  }
  /** `act` is the App that the person has open: this process holds one App, and opening another replaces its sign-in. */
  return { remove: (name: string, act: Act) => bind(name, null, act) };
}

async function filesContaining(directory: string, values: readonly string[]) {
  const files = (await readdir(directory, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
  const found = await Promise.all(files.map(async entry => {
    const path = join(entry.parentPath, entry.name);
    const bytes = await readFile(path).catch(() => Buffer.alloc(0));
    return values.some(value => bytes.includes(value)) ? path : null;
  }));
  return found.filter(path => path !== null);
}

/** The process that runs this Session, and whether that computer has recorded an answer it is working on. */
async function readRunner(homeDir: string, sessionId: string): Promise<{ pid: number; working: boolean; quietInterval?: number | null } | null> {
  const directory = join(homeDir, 'tmp');
  for (const name of await readdir(directory, { recursive: true })) {
    if (!/daemon-sessions[^/\\]*[/\\][^/\\]+\.json$/u.test(name)) continue;
    const marker = JSON.parse(await readFile(join(directory, name), 'utf8').catch(() => 'null')) as
      { happySessionId?: unknown; pid?: unknown; activeTurnId?: unknown; scopedSessionRequester?: { tellLeadWhenQuietAfterMs?: number | null } } | null;
    if (marker?.happySessionId === sessionId && typeof marker.pid === 'number' && marker.pid > 1) return { pid: marker.pid, working: Boolean(marker.activeTurnId),
      quietInterval: marker.scopedSessionRequester?.tellLeadWhenQuietAfterMs };
  }
  return null;
}

/** An encrypted guest with their own AI account, and somebody else's computer they may use fully. */
async function shareComputer(scenario: 'auth-refused-while-stale-key' | 'echo-user-text' | 'review-json' | 'session-mcp-tool', workspaceDir?: string,
  guestJourney?: Readonly<{ mode?: 'plain' | 'e2ee'; holdProviderReceipt?: true; ownComputer?: true; plainOwner?: true; providers?: true; approveInstallationWithRecoveryKey?: true; existingTerminal?: true; receiverQuietPolicy?: true; holdSessionStart?: true; inferenceUrl?: string; captureReviewSignIn?: true; ownerClaudeKey?: string; directModelLoan?: true }>) {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  onTestFinished(installBundledPluginUiDeclarationsForTests([await readClaudeSignInDeclaration()]));
  const testDir = createRunDirs({ runLabel: 'core' }).testDir(`encrypted-guest-${randomUUID()}`);
  const plainGuest = guestJourney?.mode === 'plain';
  const plainOwner = plainGuest || guestJourney?.plainOwner;
  const releaseProviderReceipt = join(testDir, 'release-provider-receipt');
  const reviewFailurePath = /^\/v1\/reviews(?:\/|$)/u;
  const appClosers = new Set<() => Promise<void>>();
  let appScopeFinished = false;
  function connectOwnedApp<Options, App extends { close(): Promise<void> }>(connect: (options: Options) => Promise<App>) {
    return async (options: Options) => {
      if (appScopeFinished) throw new Error('The guest journey already ended');
      const connected = connect(options);
      let closing: Promise<void> | undefined;
      const close = () => closing ??= connected.then(app => app.close(), () => undefined)
        .finally(() => { appClosers.delete(close); });
      appClosers.add(close);
      try {
        const app = await connected;
        if (closing) throw new Error('The guest journey ended while opening its App');
        return { ...app, close };
      } catch (error) {
        appClosers.delete(close);
        throw error;
      }
    };
  }
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite',
    personActionClient: {
      connectUiPersonActionClient: connectOwnedApp(connectUiPersonActionClient),
      connectUiSignedInActionClient: connectOwnedApp(connectUiSignedInActionClient),
    },
    ...(guestJourney?.inferenceUrl ? { serverStartupTimeoutMs: 240_000 } : {}),
    ...(guestJourney?.existingTerminal ? { daemonAuthentication: 'existing-terminal' } : {}),
    ...(guestJourney?.mode ? {
      advertiseRequestObservationEndpoint: true,
      requestObservation: {
        captureRequestBody: ({ method, path }) => method === 'POST' && /^\/v1\/sessions\/[^/]+\/machine-secret-grants$/u.test(path),
        captureResponseBody: ({ path }) => /^\/v1\/sessions\/[^/]+\/machine-secret-grants(?:\/lent)?$/u.test(path),
      },
    } : { personActionSurface: 'coreAction', ...(scenario === 'review-json' ? {
      advertiseRequestObservationEndpoint: true,
      requestObservation: { captureResponseBody: ({ path }) => reviewFailurePath.test(path) },
    } : {}) }),
    serverEnv: {
      ...(guestJourney?.directModelLoan ? {
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
        HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
      } : {}),
      ...(guestJourney?.mode ? { HAPPIER_SERVER_LOG_FORMAT: 'json' } : {}),
      ...(plainOwner ? { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } : {}),
      ...(plainGuest ? { HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}),
      ...(guestJourney?.plainOwner || guestJourney?.providers || plainGuest && scenario === 'review-json'
        ? { HAPPIER_FEATURE_PROVIDERS__ENABLED: '1' } : {}),
    } });
  onTestFinished(async () => {
    // Vitest can finish the case while its callback still awaits an App operation.
    // Disconnect its App before stopping Home and starting the next case.
    appScopeFinished = true;
    const closed = await Promise.allSettled([...appClosers].map(close => close()));
    const errors = closed.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    try { await fixture.stop(); } catch (error) { errors.push(error); }
    if (errors.length) throw new AggregateError(errors, 'Guest journey cleanup failed');
  });
  const mixedModeGuest = guestJourney?.plainOwner ? await fixture.createAccount('guest') : undefined;
  const homeOwner = mixedModeGuest ? await fixture.createAccount('home-owner') : undefined;
  if (homeOwner) {
    await fixture.claimHomeOwner(homeOwner);
    const home = HomeGovernanceProjectionV1Schema.parse(await accept(homeOwner, 'home.governance.get', {}));
    await accept(homeOwner, 'home.policy.set', {
      expectedRevision: home.policy.revision, confirmWidening: true,
      authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' },
    });
  }
  const accountMode = plainOwner ? { encryptionMode: 'plain' as const } : {};
  const owner = await fixture.createAccount('owner', accountMode);
  const guest = mixedModeGuest ?? (guestJourney?.ownComputer ? owner : await fixture.createAccount('guest', accountMode));
  if (!homeOwner) await fixture.claimHomeOwner(owner);
  let sharedTeamId: string | undefined;
  if (guest !== owner) {
    const teamOwner = homeOwner ?? owner;
    const team = TeamCreationResultV1Schema.parse(await accept(teamOwner, 'teams.create', { v: 1, name: 'Shared computer',
      initialOwnerAccountId: accountIdOf(teamOwner), requestKey: randomUUID() }));
    sharedTeamId = team.id;
    for (const member of homeOwner ? [owner, guest] : [guest]) {
      await accept(teamOwner, 'teams.members.add', { v: 1, teamId: team.id, accountId: accountIdOf(member), role: 'member', historyAccess: 'all_existing' });
    }
  }
  const agent = await createIsolatedFakeClaudeControlShim({ testDir,
    captureEnvironmentKeys: scenario === 'auth-refused-while-stale-key' ? ['ANTHROPIC_API_KEY']
      : guestJourney?.ownerClaudeKey ? ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN']
      : guestJourney?.captureReviewSignIn ? ['ANTHROPIC_API_KEY'] : SHOP_NAMES,
    logFullStdin: true, scenario, keepLaunchConfigDir: true, inferenceUrl: guestJourney?.inferenceUrl,
    ...(guestJourney?.holdProviderReceipt ? { runtimeContinuityReleaseFile: releaseProviderReceipt } : {}),
    captureStartupInstructions: true });
  let policyEnv: Record<string, string> = {};
  if (guestJourney?.receiverQuietPolicy) {
    const policyDocument = join(testDir, 'machine-policy.json');
    await writeFile(policyDocument, JSON.stringify({
      schemaVersion: 3, organization: 'Receiver policy',
      sessionDefaults: { locked: true, values: { settings: { coordinationHelperQuietReport: { afterMinutes: 8 }, sessionMessageCollect: { afterMinutes: 2 } } } },
    }));
    const preload = join(testDir, 'read-machine-policy.mjs');
    await writeFile(preload, `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const readFileSync = fs.readFileSync;
const policyPath = ${JSON.stringify(resolveOrganizationPolicyFilePath('linux'))};
fs.readFileSync = function(path, ...args) {
  return readFileSync.call(this, path === policyPath ? process.env.TEST_MACHINE_POLICY_DOCUMENT : path, ...args);
};
syncBuiltinESMExports();
`);
    policyEnv = { NODE_OPTIONS: [fixture.sourceOptions, '--import', pathToFileURL(preload).href].join(' '),
      TEST_MACHINE_POLICY_DOCUMENT: policyDocument };
  }
  if (guestJourney?.holdSessionStart) {
    const preload = join(testDir, 'hold-session-start.mjs');
    await writeFile(preload, `import { existsSync, watch, writeFileSync } from 'node:fs';
import { Server } from 'node:http';
const directory = ${JSON.stringify(testDir)};
const armed = directory + '/hold-session-start';
const emit = Server.prototype.emit;
Server.prototype.emit = function(event, ...args) {
  if (event !== 'request' || args[0].method !== 'POST' || args[0].url !== '/session-started' || !existsSync(armed)) {
    return emit.call(this, event, ...args);
  }
  const check = () => {
    if (existsSync(armed)) return;
    watcher.close();
    if (!args[1].destroyed) emit.call(this, event, ...args);
  };
  const watcher = watch(directory, check);
  args[1].once('close', () => watcher.close());
  writeFileSync(directory + '/session-start-held', '');
  check();
  return true;
};
`);
    policyEnv.NODE_OPTIONS = [policyEnv.NODE_OPTIONS ?? fixture.sourceOptions, '--import', pathToFileURL(preload).href].join(' ');
  }
  // Pairing from the owner's recovery-key device signs the proof required for scoped encrypted Runs.
  const approver = guestJourney?.approveInstallationWithRecoveryKey
    ? { ...owner, uiCredentials: buildTestAccountCliAuthCredentials({ auth: owner.auth, mode: 'legacy' }) }
    : owner;
  const machine = await fixture.enrollDaemon(approver, { ...(workspaceDir ? { workspaceDir } : {}), env: { HAPPIER_CLAUDE_PATH: agent.executablePath, ...policyEnv,
    ...(guestJourney?.ownerClaudeKey ? { ANTHROPIC_API_KEY: guestJourney.ownerClaudeKey } : {}),
  } });
  if (guest !== owner) {
    expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass: 'full',
      principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });
    if (!mixedModeGuest) await accept(owner, 'machines.access.prepareKeys', machine.target);
  }
  const connectedServices: Awaited<ReturnType<typeof connectEncryptedClaudeAccount>> = plainGuest || mixedModeGuest
    ? { v: 2, bindingsByServiceId: {} }
    : await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest);
  return { fixture, owner, guest, agent, machine, connectedServices, testDir, releaseProviderReceipt, sharedTeamId };
}

function guestCalls(execute: Execute, { machine, connectedServices }: Awaited<ReturnType<typeof shareComputer>>) {
  const act = async (actionId: ActionId, input: unknown) => {
    const settled = await execute(actionId, input);
    if (!settled.ok) throw new Error(`${actionId} refused: ${JSON.stringify(settled)}`);
    return settled.result;
  };
  const submit = async (input: Readonly<Record<string, unknown>>) => await joinSessionStart({ executeAsPerson: execute },
    machine.target.serverId, await execute('session.spawn_new', {
      executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir }, agentTarget, permissionMode: 'read-only',
      approvalProfileId: null, connectedServices, terminal: { mode: 'plain' }, ...input }));
  const start = async (input: Readonly<Record<string, unknown>> = {}, recoverUnknown = false) => {
    const read = (result: Awaited<ReturnType<typeof submit>>) =>
      result.ok ? SessionSpawnNewActionResultV1Schema.safeParse(result.result).data : undefined;
    let started = await submit(input);
    let session = read(started);
    if (recoverUnknown && typeof input.creationKey === 'string' && session?.type === 'pending'
      && session.outcome === 'unknown' && session.retryWithSameCreationKey) {
      started = await submit(input);
      session = read(started);
    }
    if (session?.type !== 'success') throw new Error(`Session start: ${JSON.stringify(started)}`);
    return session.sessionId;
  };
  return { act, start, submit };
}

it("sends and retries a guest's Task from the App when they have only a shared computer", async ({ signal }) => {
  // The headless App otherwise combines native attachment storage with the web MMKV key rules.
  const nativeModule = 'react-native';
  const { Platform } = await import(nativeModule);
  const platform = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
  onTestFinished(() => {
    if (platform) Object.defineProperty(Platform, 'OS', platform);
  });
  const shared = await shareComputer('echo-user-text', undefined, { mode: 'e2ee' });
  const { guest, machine, agent } = shared;
  const originalTitle = `Original guest Task ${randomUUID()}`;
  const changedTitle = `Guest Task after edit ${randomUUID()}`;
  const notes = `Guest Task notes ${randomUUID()}`;
  const heard = (message: string) => waitForFakeClaudeUserText(agent.logPath, text => text.includes(message));
  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const { act, start } = guestCalls(execute, shared);
    const sessionId = await start();
    const page = await openSession(sessionId);
    const created = InternalTaskMutationOutputSchema.parse(await act('tasks.internal.create', { fields: { title: originalTitle, notes } }));
    if (created.status !== 'applied' || created.todo.version === undefined) throw new Error('Guest Task creation did not apply');
    const task = created.todo;
    const taskInstance = INTERNAL_TASK_SOURCE_RECORD_V1.value.configured.instance;
    const taskRef = { source: taskInstance.source, ...internalTaskLocalRefV1(task.id, accountIdOf(guest)) };
    const taskSelection = {
      entryRef: taskRef,
      sourceInstance: taskInstance,
      presentation: buildTriageEntryAttachmentPresentation({ entryRef: taskRef, title: originalTitle, scopeLabel: 'Tasks' }),
    };
    type Composer = Awaited<ReturnType<typeof mountUiTriageDispatchComposer>>;
    const attach = async (composer: Composer, selection: Omit<Extract<Parameters<typeof planTriageEntryAttachmentMutation>[0],
      { intent: 'attach' }>, 'intent' | 'snapshot'>) => {
      const plan = planTriageEntryAttachmentMutation({ intent: 'attach', snapshot: composer.readSnapshot(), ...selection });
      if (plan.status !== 'transaction') throw new Error(`Triage attachment did not plan: ${JSON.stringify(plan)}`);
      expect(await composer.hostHandlers.applyComposer({ ref: composer.ref, transaction: plan.transaction, signal }))
        .toMatchObject({ status: 'applied' });
    };
    const inDraft = async (text: string, use: (composer: Composer) => Promise<void>) => {
      const composer = await mountUiTriageDispatchComposer({ sessionId, machineId: machine.target.machineId, text,
        selection: { start: text.length, end: text.length }, publishSnapshot: () => {} });
      try { await use(composer); } finally { composer.close(); }
    };
    try {
      const directText = `Read this Task ${randomUUID()}`;
      await inDraft(directText, async composer => {
        await attach(composer, taskSelection);
        const sent = await composer.submitDraft();
        if (!sent.ok) throw new Error(`Guest Task composer send refused: ${JSON.stringify(sent)}`);
        expect(composer.readSnapshot().attachments).toEqual([]);
      });
      const direct = await heard(directText);
      expect(direct).toContain(originalTitle);
      expect(direct).toContain(notes);

      // Reopen a saved Issue selection with no configured source Action in this App.
      // The provider fixture supplies the saved identity and the real Composer creates the attachment.
      const githubRoute = { owner: GITHUB_FIXTURE_OWNER, name: GITHUB_FIXTURE_OTHER_REPOSITORY };
      const rawIssue = decodeGithubIssueBody(GITHUB_ISSUE_RESPONSE, githubRoute);
      const issue = rawIssue && projectGithubEntry(rawIssue, GITHUB_FIXTURE_OTHER_REPOSITORY_ID);
      if (!issue) throw new Error('The GitHub HTTP fixture did not produce an Issue');
      const source = { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 };
      const issueRef = { source, ...toTriageLocalRef(issue.localRef) };
      const issueText = `Look at this Issue ${randomUUID()}`;
      await inDraft(issueText, async composer => {
        await attach(composer, { entryRef: issueRef, sourceInstance: { source, sourceInstanceId: randomUUID() },
          presentation: buildTriageEntryAttachmentPresentation({ ...issue.snapshot, entryRef: issueRef }),
          lastKnownLocator: toTriageLocator(issue.locator) });
        const draft = composer.readSnapshot();
        const refused = await composer.submitDraft();
        expect(refused, JSON.stringify(refused)).toMatchObject({
          ok: false, errorCode: 'plugin_surface_action_projection_unavailable',
        });
        expect(composer.readSnapshot()).toEqual(draft);
      });
      expect(JSON.stringify(await act('session.transcript.get', { sessionId }))).not.toContain(issueText);

      const queuedText = `Read the queued Task ${randomUUID()}`;
      await inDraft(queuedText, async composer => {
        await attach(composer, taskSelection);
        const localId = randomUUID();
        const queued = await composer.enqueueDraft(localId, true);
        expect(queued, JSON.stringify(queued)).toMatchObject({ ok: true, ack: { localId, accepted: false } });
        const changed = InternalTaskMutationOutputSchema.parse(await act('tasks.internal.edit', {
          taskId: task.id, expectedVersion: task.version, fields: { title: changedTitle },
        }));
        expect(changed).toMatchObject({ status: 'applied', todo: { title: changedTitle } });
        const retried = await composer.enqueueDraft(localId);
        expect(retried, JSON.stringify(retried)).toMatchObject({ ok: true, ack: { localId, accepted: true } });
        const repeated = await heard(queuedText);
        expect(repeated).toContain(`title: ${originalTitle}`);
        expect(repeated).toContain(notes);
        expect(repeated).not.toContain(`title: ${changedTitle}`);
      });
      const freshText = `Read the same Task again ${randomUUID()}`;
      await inDraft(freshText, async composer => {
        await attach(composer, taskSelection);
        const sent = await composer.submitDraft();
        if (!sent.ok) throw new Error(`Guest Task composer send refused: ${JSON.stringify(sent)}`);
      });
      const fresh = await heard(freshText);
      expect(fresh).toContain(`title: ${changedTitle}`);
      expect(fresh).not.toContain(`title: ${originalTitle}`);
      expect((await readFakeClaudeLogEvents(agent.logPath)).filter(event =>
        event.type === 'sdk_stdin' && JSON.stringify(event).includes(queuedText))).toHaveLength(1);
    } finally { page.close(); }
  }, { surface: 'appShell' });
}, 900_000);

it.each(['e2ee', 'plain', 'access changes'] as const)('queues a completed Follow once for a guest after a shared daemon restart (%s)', async scenario => {
  const mode = scenario === 'plain' ? 'plain' : 'e2ee';
  const shared = await shareComputer('echo-user-text', undefined, mode === 'plain' ? { mode } : undefined);
  const { fixture, owner, guest, agent, machine } = shared;
  const baseUrl = fixture.server.baseUrl;
  const token = guest.auth.token;
  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const { start, act } = guestCalls(execute, shared);
    const destinationSessionId = await start();
    const sourceSessionId = await start();
    await openSession(destinationSessionId);
    await openSession(sourceSessionId);
    const edge = {
      receiver: { kind: 'session', sessionId: destinationSessionId },
      source: { kind: 'session', sessionId: sourceSessionId },
    };
    const attached = SetSessionFollowSourceResponseSchema.parse(await act('follow.set', {
      ...edge, policy: { preset: 'custom', events: { finished: { delivery: 'quiet' } } },
    }));
    expect(attached.source).toMatchObject({ sourceSessionId, destinationSessionId });
    const grantPath = SESSION_FOLLOW_GUEST_SOURCE_KEY_ROUTE_V1
      .replace(':destinationSessionId', encodeURIComponent(destinationSessionId))
      .replace(':sourceSessionId', encodeURIComponent(sourceSessionId));
    const readGrant = () => fetchJson<unknown>(`${baseUrl}${grantPath}`, { headers: { Authorization: `Bearer ${token}` } });
    if (mode === 'e2ee') {
      const installed = await readGrant();
      expect(installed.status).toBe(200);
      expect(SessionFollowGuestSourceKeyRecipientResponseV1Schema.parse(installed.data).outcome).toBe('installed');
    }

    const stopReceiver = async () => {
      await act('session.stop', { sessionId: destinationSessionId });
      await waitForApi(async () => !(await fetchSessionV2(baseUrl, token, destinationSessionId)).active,
        { context: 'the Follow recipient is stopped', timeoutMs: 60_000 });
    };
    const keepsReceiverWorkSignIn = async () =>
      (await readdir(join(machine.homeDir, 'requester-session-credentials'), { recursive: true }).catch(() => []))
        .some(name => name.endsWith(`session-${encodeURIComponent(destinationSessionId)}.json`));
    if (scenario === 'access changes') expect(await keepsReceiverWorkSignIn()).toBe(true);
    await stopReceiver();
    await machine.restart();

    const finishSourceTurn = async (sourceSessionId: string) => {
      const prior = (await fetchSessionV2(baseUrl, token, sourceSessionId)).latestTurnId;
      await act('session.message.send', { sessionId: sourceSessionId, message: `follow-source-${randomUUID()}`, reply: 'none' });
      let turnId: string | null = null;
      await waitForApi(async () => {
        const row = await fetchSessionV2(baseUrl, token, sourceSessionId);
        const latestTurnId = row.latestTurnId;
        if (typeof latestTurnId !== 'string' || !latestTurnId || latestTurnId === prior || row.latestTurnStatus !== 'completed') return false;
        turnId = latestTurnId;
        return true;
      }, { context: 'Home commits a new completed source turn', timeoutMs: 90_000 });
      if (!turnId) throw new Error('Home did not identify the completed turn');
      return deriveSessionFollowInputLocalIdV1({ destinationSessionId,
        original: { sourceSessionId, sourceTurn: { id: turnId, status: 'completed' } } });
    };
    const pending = async () => {
      const result = await listPendingQueueV2({ baseUrl, token, sessionId: destinationSessionId });
      expect(result.status).toBe(200);
      return result.data.pending ?? [];
    };
    const expectQueuedFollow = async (localId: string) => {
      await waitForApi(async () => (await pending()).some(row => row.localId === localId),
        { context: 'Home queues the completed Follow for the stopped guest recipient', timeoutMs: 60_000, failFast: true });
      expect((await pending()).filter(row => row.localId === localId)).toEqual([
        expect.objectContaining({ status: 'queued', content: mode === 'e2ee'
          ? { t: 'encrypted', c: expect.any(String) }
          : { t: 'plain', v: expect.anything() } }),
      ]);
    };
    const first = await finishSourceTurn(sourceSessionId);
    await expectQueuedFollow(first);

    await machine.restart();
    expect((await pending()).filter(row => row.localId === first)).toHaveLength(1);
    if (scenario === 'access changes') {
      const setAccess = async (accessClass: 'full' | 'restricted') => {
        // Keep the guest App connected while the owner changes the grant from their own sign-in.
        const grant = bindMachineAccessActionHttpRequestV1('machines.access.grant.set', {
          ...machine.target, level: 'view', accessClass, principal: { kind: 'account', accountId: accountIdOf(guest) },
        });
        expect(await fetchJson(new URL(grant.path, baseUrl).href, { method: grant.method,
          headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(grant.body) })).toMatchObject({ status: 200, data: { kind: 'saved' } });
      };
      await setAccess('restricted');
      await waitFor(async () => !await keepsReceiverWorkSignIn(),
        { context: 'the stopped receiver loses its Full Work sign-in', timeoutMs: 60_000 });
      const restricted = await finishSourceTurn(sourceSessionId);
      await expectQueuedFollow(restricted);
      await expectQueuedFollow(first);

      const reopenText = `follow-receiver-reopen-${randomUUID()}`;
      await act('session.message.send', { sessionId: destinationSessionId, message: reopenText, reply: 'none' });
      await waitForFakeClaudeUserText(agent.logPath, text => text.includes(reopenText), { timeoutMs: 60_000 });
      expect(await keepsReceiverWorkSignIn()).toBe(false);
      await stopReceiver();
      await expectQueuedFollow(await finishSourceTurn(sourceSessionId));

      await setAccess('full');
      await expectQueuedFollow(await finishSourceTurn(sourceSessionId));
      expect(await keepsReceiverWorkSignIn()).toBe(false);
    }
    await act('follow.remove', edge);
    if (mode === 'e2ee') expect((await readGrant()).status).toBe(404);
    const withdrawn = await finishSourceTurn(sourceSessionId);
    await machine.restart();
    expect((await pending()).some(row => row.localId === withdrawn)).toBe(false);

    if (scenario === 'e2ee') {
      const ownMachine = await fixture.enrollDaemon(guest, { env: { HAPPIER_CLAUDE_PATH: shared.agent.executablePath } });
      const ownSource = await guestCalls(execute, { ...shared, machine: ownMachine }).start();
      await openSession(ownSource);
      await act('follow.set', {
        ...edge, source: { kind: 'session', sessionId: ownSource },
        policy: { preset: 'custom', events: { finished: { delivery: 'quiet' } } },
      });
      const crossMachine = await finishSourceTurn(ownSource);
      await expectQueuedFollow(crossMachine);
      await Promise.all([ownMachine.restart(), machine.restart()]);
      expect((await pending()).filter(row => row.localId === crossMachine)).toHaveLength(1);
    }
  }, { surface: 'coreAction' });
});

it.each(['e2ee', 'plain'] as const)('reopens the guest’s retained Run from the App and CLI after its Session stops (%s)', async mode => {
  const shared = await shareComputer('echo-user-text', undefined, { mode, ...(mode === 'e2ee' ? { approveInstallationWithRecoveryKey: true } : {}) });
  const { fixture, owner, guest, machine, testDir } = shared;
  const other = await fixture.createAccount('different-run-reader', { encryptionMode: mode === 'plain' ? mode : undefined });
  expect(new Set([accountIdOf(owner), accountIdOf(guest), accountIdOf(other)]).size).toBe(3);
  const cliHomeDir = join(testDir, 'guest-run-cli');
  await enrollProjectDaemonHome({
    account: guest, homeDir: cliHomeDir, testDir: join(testDir, 'guest-run-login'),
    serverUrl: fixture.actionServerApiUrl, serverId: fixture.serverId, sourceOptions: fixture.sourceOptions,
  });
  const { sessionId, runId } = await guest.withPersonActionClient(async execute => {
    const { start, act } = guestCalls(execute, shared);
    const { ExecutionRunStartResponseSchema } = await import('@happier-dev/protocol/execution/runs/index');
    const sessionId = await start();
    const launchOrigin = { kind: 'session', sessionId, draftCorrelationId: randomUUID() } as const;
    const started = await execute('execution.run.start', {
      sessionId, intent: 'delegate', backendTarget: agentTarget, connectedServices: shared.connectedServices,
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      launchOrigin,
    }, { defaultSessionId: sessionId, executionRunTargetMachineId: machine.target.machineId, executionRunLaunchOrigin: launchOrigin });
    if (!started.ok) throw new Error(`The guest’s Run did not start (${started.errorCode})`);
    const runId = ExecutionRunStartResponseSchema.parse(started.result).runId;
    expect(ExecutionRunGetResponseSchema.parse(await act('execution.run.get', { sessionId, runId })).run)
      .toMatchObject({ runId, status: 'running' });
    await act('session.stop', { sessionId });
    return { sessionId, runId };
  }, { confirmation: 'direct' });
  await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).active,
    { context: 'the Run owner reopens the stopped Session' });

  const setMachineAccess = async (person: Person, accessClass: 'full' | 'restricted') => {
    const saved = await accept(owner, 'machines.access.grant.set', {
      ...machine.target, level: 'view', accessClass, principal: { kind: 'account', accountId: accountIdOf(person) },
    });
    expect(saved, JSON.stringify(saved)).toMatchObject({ kind: 'saved' });
  };
  const read = async (accessClass: 'full' | 'restricted') => {
    const checks = [
      { verb: 'get', action: 'execution.run.get', input: { sessionId, runId }, result: { run: { runId } } },
      { verb: 'list', action: 'execution.run.list', input: { sessionId }, result: { runs: [expect.objectContaining({ runId })] } },
      { verb: 'wait', action: 'execution.run.wait', input: { sessionId, runId }, result: { result: { run: { runId } } } },
    ] as const;
    await guest.withPersonActionClient(async execute => {
      for (const { verb, action, input, result } of checks) {
        const outcome = await execute(action, input);
        expect.soft(outcome.ok ? outcome : { errorCode: outcome.errorCode, failureCause: outcome.failureCause },
          `App ${verb} with ${accessClass} access`).toMatchObject({ ok: true, result });
      }
    });
    for (const { verb, result } of checks) {
      const outcome = await runCliJson({
        testDir, cliHomeDir, serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl,
        env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions }, label: `retained-run-${accessClass}-${verb}`, acceptedExitCodes: [1],
        launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
        args: ['session', 'run', verb, sessionId, ...(verb === 'list' ? [] : [runId]), '--json'],
      });
      const success = `CLI ${verb} with ${accessClass} access`;
      expect.soft(outcome.ok, outcome.ok ? success : `${success} (${typeof outcome.error === 'object' && outcome.error && 'code' in outcome.error ? outcome.error.code : outcome.kind})`).toBe(true);
      if (outcome.ok) expect.soft(outcome.data, success).toMatchObject(verb === 'wait' ? { runId, sessionId } : result);
    }
  };
  await read('full');
  await setMachineAccess(guest, 'restricted');
  await read('restricted');

  const { dispatchOriginalAccountAction } = await import('../../../../apps/cli/src/api/externalActionExecutionAuthorization');
  const lookup = (id: string) => dispatchOriginalAccountAction({
    actionId: 'execution.run.get', input: { sessionId, runId: id }, requestId: randomUUID(),
    target: { kind: 'machine', machineId: machine.target.machineId }, credentials: other.credentials,
    serverHttpBaseUrl: fixture.actionServerApiUrl, serverIdentityId: fixture.serverId,
  });
  const expectNothingToSee = async (errorCode: string) => {
    for (const id of [runId, `run_${randomUUID()}`]) expect.soft(await lookup(id), id === runId ? 'existing Run' : 'absent Run').toMatchObject({ ok: false, errorCode });
  };
  await expectNothingToSee('access_denied');
  // With full access to the computer, which only a person of the owner's Teams can get, the guest's Run looks like one that isn't there.
  const readers = TeamCreationResultV1Schema.parse(await accept(owner, 'teams.create', { v: 1, name: 'Other readers',
    initialOwnerAccountId: accountIdOf(owner), requestKey: randomUUID() }));
  await accept(owner, 'teams.members.add', { v: 1, teamId: readers.id, accountId: accountIdOf(other), role: 'member', historyAccess: 'all_existing' });
  await setMachineAccess(other, 'full');
  await accept(owner, 'machines.access.prepareKeys', machine.target);
  await expectNothingToSee('execution_run_not_found');
}, 600_000);

it('reads the owner’s retained Run on their own scoped computer', async () => {
  const shared = await shareComputer('echo-user-text', undefined, { mode: 'plain', ownComputer: true, existingTerminal: true });
  const { fixture, owner, machine } = shared;
  const { dispatchOriginalAccountAction } = await import('../../../../apps/cli/src/api/externalActionExecutionAuthorization');
  const dispatchOwner = (actionId: ActionId, input: unknown) => dispatchOriginalAccountAction({
    actionId, input, requestId: randomUUID(), credentials: owner.credentials,
    target: { kind: 'machine', machineId: machine.target.machineId }, authority: 'present_user',
    serverHttpBaseUrl: fixture.actionServerApiUrl, serverIdentityId: fixture.serverId,
  });
  const { start, act } = guestCalls(dispatchOwner, shared);
  const sessionId = await start();
  const launchOrigin = { kind: 'session', sessionId, draftCorrelationId: randomUUID() } as const;
  const run = await act('execution.run.start', {
    sessionId, intent: 'delegate', backendTarget: agentTarget,
    instructions: 'Reply ready in the retained Run.',
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
    launchOrigin,
  });
  const { ExecutionRunStartResponseSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
  const { runId } = ExecutionRunStartResponseSchema.parse(run);
  await act('session.stop', { sessionId });
  await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, owner.auth.token, sessionId)).active,
    { context: 'the owner’s Session stopped' });

  // Exercise an already retained Run after the fixture's installation becomes Restricted.
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'));
  try {
    expect(Number(db.prepare("UPDATE Machine SET accessClass = 'restricted' WHERE id = ? AND accountId = ?")
      .run(machine.target.machineId, accountIdOf(owner)).changes)).toBe(1);
  } finally { db.close(); }
  const { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } = await import('@happier-dev/protocol/machines/machineAccessV1');
  const { ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } =
    await import('@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1');
  const access = await fetchJson<unknown>(new URL(`/v1/machines/${encodeURIComponent(machine.target.machineId)}`, fixture.server.baseUrl).href,
    { headers: { Authorization: `Bearer ${owner.auth.token}`, [MACHINE_ACCESS_CLASS_HTTP_HEADER_V1]: '1',
      [ACCOUNT_STORED_CONTENT_COMPATIBILITY_HTTP_HEADER]: String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) } });
  expect(access).toMatchObject({ status: 200, data: { machine: { access: { sessionStart: 'scoped' } } } });

  for (const [actionId, input, result] of [
    ['execution.run.get', { sessionId, runId }, { run: { runId } }],
    ['execution.run.list', { sessionId }, { runs: [expect.objectContaining({ runId })] }],
    ['execution.run.wait', { sessionId, runId }, { result: { run: { runId } } }],
  ] as const) {
    const response = await dispatchOwner(actionId, input);
    expect.soft(response, actionId).toMatchObject({ ok: true, result });
  }
}, 600_000);

it.each(['full', 'restricted'] as const)('sends an encrypted guest message from their paired CLI with %s computer access', async accessClass => {
  const shared = await shareComputer('echo-user-text');
  const { fixture, owner, guest, agent, machine, testDir } = shared;
  const cliHomeDir = join(testDir, 'guest-cli');
  const cli = await enrollProjectDaemonHome({
    account: guest, homeDir: cliHomeDir, testDir: join(testDir, 'guest-login'),
    serverUrl: fixture.actionServerApiUrl, serverId: fixture.serverId, sourceOptions: fixture.sourceOptions,
  });
  const sessionId = await guest.withPersonActionClient(execute => guestCalls(execute, shared).start());
  const holdsGuestSignIn = async () => (await readdir(join(machine.homeDir, 'requester-session-credentials'), { recursive: true }).catch(() => []))
    .some(name => name.endsWith(`session-${encodeURIComponent(sessionId)}.json`));
  if (accessClass === 'restricted') {
    expect(await accept(owner, 'machines.access.grant.set', {
      ...machine.target, level: 'view', accessClass, principal: { kind: 'account', accountId: accountIdOf(guest) },
    })).toMatchObject({ kind: 'saved' });
    await waitFor(async () => !(await holdsGuestSignIn()), { context: 'the guest sign-in leaves the restricted computer' });
  }
  const receive = (message: string) => waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(message));
  const appMessage = `guest-app-${randomUUID()}`;
  expect(await guest.withPersonActionClient((_execute, compose) => compose(sessionId, appMessage))).toMatchObject({ type: 'success' });
  await receive(appMessage);

  const send = (message: string, label: string, machineId?: string) => runCliJson({
    testDir, cliHomeDir, serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl,
    env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions }, label, acceptedExitCodes: [1],
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    args: ['actions', 'invoke', 'session.message.send', '--server-id', cli.serverId,
      ...(machineId ? ['--machine-id', machineId] : []),
      '--input-json', JSON.stringify({ sessionId, message, reply: 'none' }), '--yes', '--json'],
  });
  const unpinned = `guest-cli-${randomUUID()}`;
  expect(await send(unpinned, 'unpinned-send')).toMatchObject({ ok: true });
  await receive(unpinned);
  const pinned = `guest-cli-${randomUUID()}`;
  const delivered = await send(pinned, 'pinned-send', machine.target.machineId);
  if (!delivered.ok) {
    const error = delivered.error as { code?: string; failureCause?: { phase?: string; nativeErrorReason?: string } } | undefined;
    throw new Error(`Pinned send refused (${accessClass}): ${JSON.stringify({ code: error?.code, phase: error?.failureCause?.phase,
      reason: error?.failureCause?.nativeErrorReason })}`);
  }
  await receive(pinned);
  const wrongPin = `guest-cli-${randomUUID()}`;
  expect(await send(wrongPin, 'wrong-pin', cli.machineId)).toMatchObject({ ok: false, error: { code: 'target_unavailable' } });
  expect(JSON.stringify(await readFakeClaudeLogEvents(agent.logPath)).includes(wrongPin)).toBe(false);
  if (accessClass === 'restricted') expect(await holdsGuestSignIn()).toBe(false);
});

it('answers a guest message on the guest’s replacement Anthropic key after a 401', async () => {
  const { getActiveServerAccountScope, captureActiveServerAccountScopeLifetime } = await import('../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope');
  const { storage } = await import('../../../../apps/ui/sources/sync/domains/state/storage');
  const { getSyncSingleton } = await import('../../../../apps/ui/sources/sync/runtime/getSyncSingleton');
  const { SESSION_OWNER_METADATA_PROJECTION } = await import('../../../../apps/ui/sources/sync/domains/session/readSessionOwnerMetadataView');
  const { preparePickedSessionConnectedAccount } = await import('../../../../apps/ui/sources/sync/ops/connectedAccounts/renewLentConnectedAccounts');
  const { settleGuestSessionConnectedServiceAuthSwitch } = await import('../../../../apps/ui/sources/sync/ops/connectedServices/sessionAuthSwitch');
  const service = ANTHROPIC_CONNECTED_ACCOUNT_SERVICE;
  const serviceKey = buildQualifiedPluginContributionKey(service);
  const guestOldKey = 'sk-ant' + '-synthetic-guest-stale';
  const guestNewKey = 'sk-ant' + '-synthetic-guest-replacement';
  const ownerKey = 'sk-ant' + '-synthetic-owner-decoy';
  const received: Array<{ apiKey: string; userText: string; status: number }> = [];
  const vendor = await startConnectedServiceRecoveryTokenServer({
    respond: ({ path, body }) => {
      if (path !== '/v1/messages') return { status: 404, body: {} };
      const { apiKey, userText } = JSON.parse(body);
      const status = apiKey === guestNewKey ? 200 : 401;
      received.push({ apiKey, userText, status });
      return { status, body: status === 401 ? { error: { type: 'authentication_error', message: 'Invalid API key.' } } : {} };
    },
  });
  onTestFinished(() => vendor.stop());
  const shared = await shareComputer('auth-refused-while-stale-key', undefined, {
    mode: 'plain', inferenceUrl: new URL('/v1/messages', vendor.tokenUrl).href,
  });
  const { fixture, owner, guest, machine } = shared;
  expect(accountIdOf(guest)).not.toBe(accountIdOf(owner));
  const { baseUrl } = fixture.server;
  await connectEncryptedClaudeAccount(baseUrl, owner, ownerKey, 'plain');
  const originalBindings = await connectEncryptedClaudeAccount(baseUrl, guest, guestOldKey, 'plain');
  const replacement = await connectEncryptedClaudeAccount(baseUrl, guest, guestNewKey, 'plain');
  const originalBinding = originalBindings.bindingsByServiceId[serviceKey];
  const replacementBinding = replacement.bindingsByServiceId[serviceKey];
  if (!originalBinding || !replacementBinding) throw new Error('The guest App has no saved Anthropic accounts');

  await guest.withPersonActionClient(async (execute, compose, openSession) => {
    const { start } = guestCalls(execute, { ...shared, connectedServices: originalBindings });
    const sessionId = await start({ creationKey: randomUUID() }, true);
    const page = await openSession(sessionId);
    try {
      const original = `guest-original-${randomUUID()}`;
      const readSession = () => fetchSessionV2(baseUrl, guest.auth.token, sessionId);
      expect(await compose(sessionId, original)).toMatchObject({ type: 'success' });
      await waitForApi(async () => (await readSession()).latestTurnStatus === 'failed', {
        timeoutMs: 90_000, context: 'the guest Session receives the runner’s original refusal',
      });
      expect((await readSession()).lastRuntimeIssue).toMatchObject({
        source: 'auth_error', code: 'claude_authentication_failed',
        usageLimit: { connectedService: { serviceId: serviceKey, profileId: originalBinding.profileId } },
      });
      expect(received).toEqual([
        { apiKey: guestOldKey, userText: expect.stringContaining(original), status: 401 },
        { apiKey: guestOldKey, userText: expect.stringContaining(original), status: 401 },
      ]);
      const scope = getActiveServerAccountScope();
      if (!scope) throw new Error('The guest App has no Home');
      const session = storage.getState().sessions[sessionId];
      const pick = { machineId: machine.target.machineId, ref: { service, accountId: replacementBinding.profileId } };
      expect(await preparePickedSessionConnectedAccount({ scope, sessionId, encryptionMode: 'plain',
        start: session?.[SESSION_OWNER_METADATA_PROJECTION], pick })).toBeUndefined();
      const result = await execute(SESSION_CONNECTED_SERVICE_AUTH_SET_ACTION_ID_V1, {
        sessionId, machineId: pick.machineId, routing: { agentId: agentTarget.identity.localId, selectedServiceId: serviceKey, bindings: replacement },
      });
      const accountLifetime = captureActiveServerAccountScopeLifetime();
      const choice = await settleGuestSessionConnectedServiceAuthSwitch(result, {
        bindings: replacement,
        writeOwnerMetadata: update => getSyncSingleton().patchSessionMetadataWithRetry(sessionId, update, { accountLifetime, serverId: scope.serverId }),
      });
      expect(choice, JSON.stringify({ result, choice })).toMatchObject({ ok: true, continuationV1: { status: 'admitted' } });
      await waitForApi(async () => {
        const accepted = received.find(({ status }) => status === 200);
        return Boolean(accepted && page.text().includes(fakeClaudeEchoResponseText(accepted.userText))
          && (await readSession()).latestTurnStatus === 'completed');
      }, { timeoutMs: 90_000, context: 'the shared computer answers the exact guest message on the lent replacement' });
      const accepted = received.filter(({ status }) => status === 200);
      expect(accepted).toEqual([{ apiKey: guestNewKey, userText: expect.stringContaining(original), status: 200 }]);
      expect(received.some(({ apiKey }) => apiKey === ownerKey)).toBe(false);
      const answer = fakeClaudeEchoResponseText(accepted[0]!.userText);
      expect(Object.values(JSON.parse(page.text())).filter(message => JSON.stringify(message).includes(answer))).toHaveLength(1);
    } finally { page.close(); }
  });
}, 600_000);

it.each(['shared', 'own'] as const)('keeps the message available for resend when Claude exits on a vendor refusal (%s computer)', async computer => {
  const ownComputer = computer === 'own';
  const shared = await shareComputer('auth-refused-while-stale-key', undefined, { mode: 'e2ee', ...(ownComputer ? { ownComputer: true } : {}) });
  const { fixture, owner, guest, agent, machine } = shared;
  if (!ownComputer) expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
  const oldKey = `sk-ant-synthetic-stale-${randomUUID()}`;
  const newKey = `sk-ant-synthetic-renewed-${randomUUID()}`;
  const { connectedServices, reconnect } = await connectClaudeAccountForReconnect(fixture.server.baseUrl, guest, oldKey);

  await guest.withPersonActionClient(async (execute, compose, openSession) => {
    const { act, start } = guestCalls(execute, { ...shared, connectedServices });
    const sessionId = await start({ creationKey: randomUUID() }, true);
    let page = await openSession(sessionId);
    const warmup = `ACCEPT_BEFORE_KEY_REFUSAL_${randomUUID()}`;
    const refused = `REFUSE_STALE_KEY_AND_EXIT_${randomUUID()}`;
    const send = async (message: string) => {
      expect(await compose(sessionId, message)).toMatchObject({ type: 'success' });
    };
    const grantWrites = () => (fixture.requestProxy?.entries() ?? []).filter(entry =>
      entry.method === 'POST' && entry.path === `/v1/sessions/${sessionId}/machine-secret-grants`
        && entry.statusCode === 200 && JSON.parse(entry.body?.text ?? '{}').operation === 'set');
    const expectVendorSignIn = async (invocationId: unknown, key: string) => {
      const invocation = (await readFakeClaudeLogEvents(agent.logPath)).find(event =>
        event.type === 'invocation' && event.invocationId === invocationId);
      expect(invocation?.environmentAttestation).toMatchObject({
        ANTHROPIC_API_KEY: { sha256: createHash('sha256').update(key).digest('hex') },
      });
    };
    const attempts = async () => (await readFakeClaudeLogEvents(agent.logPath))
      .filter(event => event.type === 'sdk_auth_refused' || event.type === 'sdk_auth_accepted');
    try {
      await send(warmup);
      const first = await waitForFakeClaudeUserText(agent.logPath, text => text.includes(warmup));
      await waitFor(() => page.text().includes(fakeClaudeEchoResponseText(first)), {
        timeoutMs: 65_000, context: 'the open Session answered once with the original key',
      });

      await send(refused);
      await waitFor(async () => (await attempts()).some(event => event.type === 'sdk_auth_refused'), {
        timeoutMs: 65_000, context: 'Claude receives the next App Send and exits on a vendor refusal',
      });
      const receivedRefusal = (await attempts()).filter(event => event.type === 'sdk_auth_refused');
      expect(receivedRefusal).toEqual([expect.objectContaining({ type: 'sdk_auth_refused', userText: expect.stringContaining(refused) })]);
      await expectVendorSignIn(receivedRefusal[0]!.invocationId, oldKey);
      const readPending = async () => (await listPendingQueueV2({
        baseUrl: fixture.server.baseUrl, token: guest.auth.token, sessionId,
      })).data.pending ?? [];
      await waitFor(async () => (await readPending()).some(row => {
        const deliveryStatus = parsePendingDeliveryStatusV1('deliveryStatus' in row ? row.deliveryStatus : undefined);
        return deliveryStatus?.status === 'blocked'
          && deliveryStatus.runtimeIssueV1?.code === 'connected_service_credential_reconnect_required';
      }), {
        timeoutMs: 65_000, context: 'credential recovery leaves the exact Pending input blocked for reconnect',
      });
      const pending = await readPending();
      const refusedDelivery = expect.objectContaining({
        localId: expect.any(String),
        deliveryStatus: expect.objectContaining({
          status: 'blocked', reason: 'provider_rejected_before_acceptance',
          runtimeIssueV1: expect.objectContaining({
            code: 'connected_service_credential_reconnect_required',
            failureCause: expect.objectContaining({ httpStatus: 401, failureReason: 'authentication_required' }),
          }),
        }),
      });
      expect(pending).toEqual([refusedDelivery]);
      const localId = pending[0]!.localId;
      expect((await attempts()).filter(event => String(event.userText).includes(refused))).toEqual(receivedRefusal);
      const previousGrants = grantWrites().length;
      if (!ownComputer) expect(previousGrants).toBeGreaterThan(0);

      await reconnect(newKey);
      page.close();
      page = await openSession(sessionId);
      if (!ownComputer) {
        await act('session.open', { sessionId, intent: 'resume' });
        const afterRetry = await readPending();
        expect(afterRetry.find(row => row.localId === localId)).toEqual(refusedDelivery);
        expect((await attempts()).filter(event => String(event.userText).includes(refused))).toEqual(receivedRefusal);
        await act('session.pending.sendNow', { sessionId, localId, deliveryIntent: 'interrupt_and_send' });
      }
      // A verified sign-in replacement on the person's own computer resumes the same input.
      await waitFor(async () => {
        const accepted = (await attempts()).find(event => event.type === 'sdk_auth_accepted' && String(event.userText).includes(refused));
        return !!accepted && page.text().includes(fakeClaudeEchoResponseText(String(accepted.userText)))
          && (await readPending()).every(row => row.localId !== localId);
      }, { timeoutMs: 65_000, context: 'the same Session answers the original message with the renewed key' });
      const received = (await attempts()).filter(event => String(event.userText).includes(refused));
      expect(received).toEqual([
        ...receivedRefusal,
        expect.objectContaining({ type: 'sdk_auth_accepted', sessionId: receivedRefusal[0]!.sessionId }),
      ]);
      await expectVendorSignIn(received[1]!.invocationId, newKey);
      const renewedAnswer = fakeClaudeEchoResponseText(String(received[1]!.userText));
      expect(Object.values(JSON.parse(page.text())).filter(message => JSON.stringify(message).includes(renewedAnswer))).toHaveLength(1);
      if (!ownComputer) expect(grantWrites().length).toBeGreaterThan(previousGrants);
    } finally {
      page.close();
    }
  });
}, 720_000);

it("lets an encrypted guest hand work to a background Agent in their own Session on somebody else's computer, also after a restart", async () => {
  const shared = await shareComputer('echo-user-text');
  const { fixture, owner, guest, agent, machine } = shared;
  const answered = async (text: string) => fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(text)));

  // Both have a Project for the same folder of that computer, each with secrets of their own.
  const shop = join(machine.workspaceDir, 'shop');
  await mkdir(shop);
  const { baseUrl } = fixture.server;
  const own = { SHOP_TOKEN: `guest-shop-${randomUUID()}`, SHOP_LATER_GONE: `guest-gone-${randomUUID()}` };
  const guestProject = await giveProject(baseUrl, guest, machine.target, shop, { ...own, SHOP_FROM_START: null });
  await giveProject(baseUrl, owner, machine.target, shop, { SHOP_TOKEN: `owner-shop-${randomUUID()}`, SHOP_OWNER_ONLY: `owner-only-${randomUUID()}` });

  await guest.withPersonActionClient(async (execute, compose, openSession) => {
    const { act, start } = guestCalls(execute, shared);
    const say = async (sessionId: string, text: string) => {
      await act('session.message.send', { sessionId, message: text, reply: 'none' });
      const answer = await answered(text);
      await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId })).includes(answer),
        { timeoutMs: 60_000, context: `the answer to ${text}` });
    };
    // What "Delegate" on the Session's Agents page sends.
    const delegate = async (sessionId: string) => {
      const task = `guest-task-${randomUUID()}`;
      const started = await act('subagents.delegate.start', { sessionId, backendTargetKeys: ['agent:claude'], instructions: task });
      await answered(task).catch(async cause => {
        // Say what the start and the Run themselves reported.
        throw new Error(`The background Agent never got the task: ${JSON.stringify({ started,
          runs: await execute('execution.run.list', { sessionId }) })}`, { cause });
      });
    };

    // What the Agent that answers in a Session was started with.
    const expectAgentHas = async (sessionId: string, values: Readonly<Partial<Record<typeof SHOP_NAMES[number], string>>>) => {
      const text = `guest-shop-${randomUUID()}`;
      await say(sessionId, text);
      const events = await readFakeClaudeLogEvents(agent.logPath);
      const received = events.find(event => event.type === 'sdk_stdin' && JSON.stringify(event).includes(text));
      const launch = events.find(event => event.type === 'invocation' && event.invocationId === received?.invocationId);
      expect(launch?.environmentAttestation).toEqual(Object.fromEntries(SHOP_NAMES.map(name => {
        const value = values[name];
        return [name, value === undefined ? { present: false }
          : { present: true, byteLength: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex') }];
      })));
    };
    const inShop = await start({ directory: { kind: 'path', path: shop }, environmentVariables: { SHOP_FROM_START: 'typed-for-this-start' } });
    await expectAgentHas(inShop, { ...own, SHOP_FROM_START: 'typed-for-this-start' });
    // An Agent that repeats a secret of the Project doesn't put it into the conversation.
    await act('session.message.send', { sessionId: inShop, message: 'say environment SHOP_TOKEN', reply: 'none' });
    let conversation = '';
    await waitFor(async () => (conversation = JSON.stringify(await act('session.transcript.get', { sessionId: inShop }))).includes('said '),
      { timeoutMs: 90_000, intervalMs: 1_000, context: 'the answer about SHOP_TOKEN' });
    expect(conversation).toContain('said [redacted]');
    expect(conversation).not.toContain(own.SHOP_TOKEN);
    await guestProject.remove('SHOP_LATER_GONE', act);

    const sessionId = await start();
    await say(sessionId, `guest-first-${randomUUID()}`);
    await delegate(sessionId);

    await machine.restart();
    await say(sessionId, `guest-later-${randomUUID()}`);
    // The App brought their Project as it is now, so the variable they removed is gone and the others are there.
    await expectAgentHas(inShop, { SHOP_TOKEN: own.SHOP_TOKEN, SHOP_FROM_START: 'typed-for-this-start' });
    // Their message opened the Session again with the account they lent, so its background Agents work again too.
    await delegate(sessionId);

    // A file goes to the Session that runs, and to one that stopped, which Send opens again.
    const page = await openSession(sessionId);
    const sendFile = async () => {
      const text = `guest-file-${randomUUID()}`;
      const [name, content] = [`${text}.txt`, `written by the guest ${text}`];
      const sent = await compose(sessionId, `Read it: ${text}`, { name, bytes: new TextEncoder().encode(content) });
      expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
      const received = await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(`Read it: ${text}`));
      // The Agent is told a place, and the file there is the guest's.
      const place = received.match(/[^\s"'`(]*\.txt/u)?.[0];
      if (!place) throw new Error(`The Agent wasn't told where the file is: ${received}`);
      expect(await readFile(resolve(machine.workspaceDir, place), 'utf8')).toBe(content);
      await waitFor(async () => await page.openFile(name) === content, { timeoutMs: 60_000, intervalMs: 1_000, failFast: true, context: `the guest opens ${name}` });
    };
    await sendFile();
    await act('session.stop', { sessionId });
    await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).active,
      { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session stopped' });
    // As the page does on Send: a stopped Session opens before it takes the file.
    await act('session.open', { sessionId, intent: 'resume' });
    await sendFile();
    page.close();

    // Their sign-in is kept for this Session only, and no log or Agent received it. No Account key ever reached the computer.
    const kept = await filesContaining(machine.homeDir, [guest.credentials.token]);
    expect(kept.filter(path => path.endsWith('.log') || path.includes('fake-claude'))).toEqual([]);
    expect(await filesContaining(agent.logPath.slice(0, agent.logPath.lastIndexOf('/')), [guest.credentials.token]).then(paths =>
      paths.filter(path => path === agent.logPath))).toEqual([]);
    const secrets = [guest.auth.accountSigningSeed, deriveAccountContentRootV2(guest.auth.accountSigningSeed)]
      .flatMap(secret => (['base64', 'base64url', 'hex'] as const).map(encoding => Buffer.from(secret).toString(encoding)));
    expect(await filesContaining(machine.homeDir, secrets)).toEqual([]);

    // The Session's process dies in the middle of an answer. Its computer can't write into the sealed Session, but the Home
    // hears from it, as the guest, that the answer was cut off: nobody keeps reading "working".
    // Once a second: the Home counts these reads as the guest's own, together with those of the computer that works for them.
    const answerIs = (status: 'in_progress' | 'failed') => waitFor(async () =>
      (await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).latestTurnStatus === status,
      { timeoutMs: 90_000, intervalMs: 1_000, context: `the answer is ${status}` });
    const cutOff = `guest-cut-off-${randomUUID()}`;
    await act('session.message.send', { sessionId, message: `${cutOff} lsl 400 20 100`, reply: 'none' });
    await answered(cutOff);
    await answerIs('in_progress');
    let runner: Awaited<ReturnType<typeof readRunner>> = null;
    await waitFor(async () => (runner = await readRunner(machine.homeDir, sessionId))?.working === true,
      { timeoutMs: 60_000, context: 'the Agent is answering' });
    process.kill(runner!.pid, 'SIGKILL');
    await answerIs('failed');
  });

  // Access withdrawn: nothing more starts there, on nobody's sign-in.
  await accept(owner, 'machines.access.grant.remove', { ...machine.target, principal: { kind: 'account', accountId: accountIdOf(guest) } });
  await expect(guestCalls(guest.executeAsPerson, shared).start()).rejects.toThrow('Session start');
}, 900_000);

it("answers an encrypted guest after their Session's process ended on somebody else's computer, without the setup steps they skipped", async () => {
  const shared = await shareComputer('echo-user-text', undefined, { holdProviderReceipt: true });
  const { fixture, guest, agent, machine, releaseProviderReceipt } = shared;
  const shop = join(machine.workspaceDir, 'with-setup');
  await mkdir(join(shop, '.happier'), { recursive: true });
  const setUp = (command: string) => writeFile(join(shop, '.happier/project.json'), JSON.stringify({ version: 1,
    workspace: { setup: [{ kind: 'command', command }] } }));
  await setUp('printf first > setup-ran.txt');
  await giveProject(fixture.server.baseUrl, guest, machine.target, shop, { SHOP_TOKEN: `guest-shop-${randomUUID()}` });

  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const { act, start } = guestCalls(execute, shared);
    const starting = start({ directory: { kind: 'path', path: shop } });
    starting.catch(() => undefined);
    // The page asks about the setup steps, and the guest presses Skip.
    let asked: ActionOperationSnapshotV1 | undefined;
    await waitFor(async () => {
      const { items } = ActionOperationListV1ResponseSchema.parse(await act('action.operations.list', machine.target));
      asked = items.find(item => item.setupReview);
      return asked !== undefined;
    }, { timeoutMs: 90_000, intervalMs: 1_000, failFast: true, context: 'the question about the setup steps' });
    if (asked?.domainRef?.kind !== 'projectCommand' || !asked.setupReview) throw new Error(`Setup question: ${JSON.stringify(asked)}`);
    await act('projects.prepare', { workspace: asked.domainRef.sourceWorkspace, phase: 'setup', heldOperationId: asked.operationId,
      expectedEffectDigest: asked.setupReview.reviewedEffectDigest, skipForInvocation: true });
    const sessionId = await starting;

    const send = async (text: string) => { await act('session.message.send', { sessionId, message: text, reply: 'none' }); };
    const answeredOnce = async (text: string) => {
      const answer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(text)));
      await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId })).includes(answer),
        { timeoutMs: 90_000, intervalMs: 1_000, context: `the answer to ${text}` });
      const received = (await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'sdk_stdin' && String(event.userText).includes(text));
      expect(received).toHaveLength(1);
      expect((await readdir(shop)).filter(name => name.startsWith('setup-ran'))).toEqual([]);
    };
    const runnerPid = async () => {
      const runner = await readRunner(machine.homeDir, sessionId);
      if (!runner) throw new Error('The Session has no process');
      return runner.pid;
    };
    const say = async (text: string) => { await send(text); await answeredOnce(text); };
    const timesHeard = async (text: string) => (await readFakeClaudeLogEvents(agent.logPath))
      .filter(event => event.type === 'sdk_stdin' && String(event.userText).includes(text)).length;
    const isActive = async () => (await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).active;
    await say(`guest-first-${randomUUID()}`);

    // Its process ends and nobody waits: it stays ended, and the next message opens it.
    process.kill(await runnerPid(), 'SIGKILL');
    await waitFor(async () => !(await isActive()), { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session ended' });
    await say(`guest-next-${randomUUID()}`);

    // Its process ends before it takes a message: the message opens it by itself.
    const stuck = await runnerPid();
    process.kill(stuck, 'SIGSTOP');
    const waiting = `guest-waiting-${randomUUID()}`;
    await send(waiting);
    process.kill(stuck, 'SIGKILL');
    await answeredOnce(waiting);

    // Its process ends in the middle of an answer. As the computer can't read whether the guest stopped the Session, it starts
    // nothing by itself: the guest reads that the answer was cut off, and goes on with a message.
    const cutOff = `guest-cut-off-${randomUUID()}`;
    await send(`${cutOff} lsl 400 20 100`);
    await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(cutOff));
    await waitFor(async () => (await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).latestTurnStatus === 'in_progress',
      { timeoutMs: 60_000, intervalMs: 1_000, context: 'the Home knows that the Agent is answering' });
    process.kill(await runnerPid(), 'SIGKILL');
    const page = await openSession(sessionId);
    await waitFor(async () => (await page.status()).latestTurnStatus === 'failed', { timeoutMs: 90_000, intervalMs: 1_000, context: 'the page shows the cut-off answer' });
    expect(await page.status()).toMatchObject({ stop: false });
    page.close();
    expect((await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).lastRuntimeIssue).toMatchObject({ code: 'session_host_lost' });
    await say(`guest-after-cut-off-${randomUUID()}`);
    expect(await timesHeard(cutOff)).toBe(1);

    // Hold the provider receipt after it reads the message, so Home still has a claim without proof of acceptance.
    const taken = `DAEMON_RUNTIME_CONTINUITY_HOLD_BEFORE_RECEIPT_${randomUUID()}`;
    await send(taken);
    await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(taken));
    const claimed = await listPendingQueueV2({ baseUrl: fixture.server.baseUrl, token: guest.auth.token, sessionId });
    expect(claimed.data.pending).toEqual([expect.objectContaining({ status: 'queued', deliveryState: 'delivering' })]);
    const [claimedInput] = claimed.data.pending ?? [];
    if (!claimedInput) throw new Error('The input has no delivery claim');
    process.kill(await runnerPid(), 'SIGKILL');
    const afterTaken = `guest-after-taken-${randomUUID()}`;
    await send(afterTaken);
    let delivery: unknown;
    await waitFor(async () => {
      const { data } = await listPendingQueueV2({ baseUrl: fixture.server.baseUrl, token: guest.auth.token, sessionId });
      const row = data.pending?.find(item => item.localId === claimedInput.localId);
      delivery = row && 'deliveryStatus' in row ? row.deliveryStatus : undefined;
      return delivery !== undefined && typeof delivery === 'object' && delivery !== null
        && 'status' in delivery && delivery.status === 'blocked'
        && 'reason' in delivery && delivery.reason === 'delivery_outcome_uncertain';
    }, { timeoutMs: 90_000, intervalMs: 1_000, context: 'the guest is asked about the message its Agent may have' })
      .catch(cause => { throw new Error(`The guest's Pending delivery status was ${JSON.stringify(delivery)}`, { cause }); });
    expect([await timesHeard(taken), await timesHeard(afterTaken)]).toEqual([1, 0]);
    await writeFile(releaseProviderReceipt, '');
    await act('session.pending.sendAsNew', { sessionId, localId: claimedInput.localId });
    await answeredOnce(afterTaken);
    expect(await timesHeard(taken)).toBe(2);

    // The computer goes down with it, the guest writes meanwhile, and the setup steps are others now.
    const away = `guest-away-${randomUUID()}`;
    await machine.restart(async () => {
      process.kill(await runnerPid(), 'SIGKILL');
      await setUp('printf second > setup-ran-2.txt');
      await send(away);
    });
    await answeredOnce(away);
    // The steps are others now, and nobody could be asked: the Session says that they were left out.
    const later = await openSession(sessionId);
    await waitFor(async () => later.text().includes('You can run them in Scripts.'), { timeoutMs: 60_000, intervalMs: 1_000, context: 'the line about the setup steps left out' });
    later.close();
    await say(`guest-last-${randomUUID()}`);
  });
}, 900_000);

it("lets an encrypted guest go on with a background Agent in a Session from before their access was Restricted for a while", async () => {
  const shared = await shareComputer('echo-user-text');
  const { fixture, owner, guest, agent, machine } = shared;
  const setAccess = async (accessClass: 'full' | 'restricted') => expect(await accept(owner, 'machines.access.grant.set', { ...machine.target, level: 'view', accessClass,
    principal: { kind: 'account', accountId: accountIdOf(guest) } })).toMatchObject({ kind: 'saved' });
  const keepsSignIn = async (sessionId: string) => (await readdir(join(machine.homeDir, 'requester-session-credentials'), { recursive: true }).catch(() => []))
    .some(name => name.endsWith(`session-${encodeURIComponent(sessionId)}.json`));
  type Calls = Readonly<{ act: ReturnType<typeof guestCalls>['act']; start: ReturnType<typeof guestCalls>['start'];
    say(sessionId: string): Promise<void>; agentDelegates(sessionId: string, task: string): Promise<unknown> }>;
  // The guest opens their App anew each time, because this process holds one App.
  const asGuest = <T>(work: (calls: Calls) => Promise<T>) => guest.withPersonActionClient(async execute => {
    const { act, start } = guestCalls(execute, shared);
    return await work({ act, start,
      // The Agent itself calls Happier's tool, asked by a message of the guest.
      agentDelegates: async (sessionId, task) => {
        const requestId = randomUUID();
        await act('session.message.send', { sessionId, reply: 'none', message: `SESSION_MCP_ACTION_JSON:${JSON.stringify({ requestId,
          actionId: 'subagents.delegate.start', input: { sessionId, backendTargetKeys: ['agent:claude'], instructions: task } })}` });
        let answer: Awaited<ReturnType<typeof readFakeClaudeLogEvents>>[number] | undefined;
        await waitFor(async () => (answer = (await readFakeClaudeLogEvents(agent.logPath))
          .find(event => event.type === 'session_mcp_action_result' && event.requestId === requestId)) !== undefined,
          { timeoutMs: 120_000, intervalMs: 1_000, context: 'the Agent has the answer to its call' });
        return answer?.result;
      },
      say: async sessionId => {
        const text = `guest-says-${randomUUID()}`;
        await act('session.message.send', { sessionId, message: text, reply: 'none' });
        const answer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(text)));
        await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId })).includes(answer),
          { timeoutMs: 90_000, intervalMs: 1_000, context: `the answer to ${text}` });
      } });
  });
  const isActive = async (sessionId: string) => (await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).active;

  const [running, stopped, untouched] = await asGuest(async ({ act, start, say, agentDelegates }) => {
    // An Agent in a Read only Session may not start others.
    const working = { permissionMode: 'yolo' };
    const sessions = [await start(working), await start(working), await start(working)] as const;
    for (const sessionId of sessions) await say(sessionId);
    const delegated = await agentDelegates(sessions[0], `guest-task-${randomUUID()}`);
    expect(delegated, JSON.stringify(delegated)).toMatchObject({ ok: true });
    for (const sessionId of sessions) expect(await keepsSignIn(sessionId)).toBe(true);
    await act('session.stop', { sessionId: sessions[1] });
    await waitFor(async () => !(await isActive(sessions[1])),
      { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session stopped before the access change' });
    expect(await isActive(sessions[0])).toBe(true);
    return sessions;
  });

  await setAccess('restricted');
  await waitFor(async () => !(await keepsSignIn(running)) && !(await keepsSignIn(stopped)) && !(await keepsSignIn(untouched)),
    { timeoutMs: 90_000, intervalMs: 1_000, context: 'the sign-ins left the computer' });
  await asGuest(async ({ act, say, agentDelegates }) => {
    for (const sessionId of [running, stopped]) {
      await say(sessionId);
      expect(await keepsSignIn(sessionId)).toBe(false);
    }
    expect(await agentDelegates(running, 'Nothing starts.')).toMatchObject(refuseAgentActionWithoutRequesterSignInV1());
    await act('session.stop', { sessionId: stopped });
    await waitFor(async () => !(await isActive(stopped)), { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session stopped' });
    expect(await isActive(running)).toBe(true);
  });

  await setAccess('full');
  await asGuest(async ({ say, agentDelegates }) => {
    for (const sessionId of [stopped, running]) {
      // The one that still runs without the sign-in ends once nothing is at work in it.
      await waitFor(async () => !(await isActive(sessionId)), { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session without its sign-in ended' });
      await say(sessionId);
      const task = `guest-task-${randomUUID()}`;
      const started = await agentDelegates(sessionId, task);
      expect(started, JSON.stringify(started)).toMatchObject({ ok: true });
      await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(task));
      expect(await keepsSignIn(sessionId)).toBe(true);
    }
    // Without a message of the guest nothing comes back.
    expect(await keepsSignIn(untouched)).toBe(false);
  });
}, 900_000);

async function exerciseGuestSecretQuestion(mode: 'plain' | 'e2ee', restoresAccess: boolean, afterFull: 'idle' | 'resume' | 'message' | 'cold' = 'idle') {
  const { ActionApprovalRequestCreatedResultSchema, ActionExecuteResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
  const { ApprovalRequestGetResultV1Schema } = await import('@happier-dev/protocol/approvals/approvalRequestPublicRead');
  const { SessionMessageSendResultV1Schema } = await import('@happier-dev/protocol/sessions/messages/sessionInputAdmission');
  const { SecretRequestPublicInputV1Schema } = await import('@happier-dev/protocol/actions/actionSpecs');
  const { SECRET_REQUEST_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
  const { continueConfidentialActionInputs } = await import('../../../../apps/ui/sources/sync/ops/actions/confidentialSecretContinuation');
  const { getActiveServerAccountScope } = await import('../../../../apps/ui/sources/sync/domains/scope/activeServerAccountScope');
  const { readDaemonDiagnostics } = await import('../../src/testkit/daemon/daemon');
  const shared = await shareComputer('echo-user-text', undefined, restoresAccess ? { mode } : undefined);
  const { fixture, owner, guest, agent, machine, testDir } = shared;
  const { baseUrl } = fixture.server;
  let observedSessionId: string | undefined;
  const grantKinds = (grants: unknown) => Array.isArray(grants)
    ? grants.flatMap(grant => {
      const kind: unknown = grant?.subject?.credential?.kind ?? grant?.credential?.kind;
      return typeof kind === 'string' && ['requesterSignIn', 'connectedService', 'savedSecret', 'startProject'].includes(kind) ? [kind] : [];
    }) : [];
  const readJson = (body: { text: string } | null): Record<string, unknown> => {
    try { return JSON.parse(body?.text ?? '{}') ?? {}; } catch { return {}; }
  };
  const observedGrants = (sessionId: string) => {
    const path = `/v1/sessions/${sessionId}/machine-secret-grants`;
    return (fixture.requestProxy?.entries() ?? []).filter(entry => entry.path === path || entry.path === `${path}/lent`)
      .map(entry => {
        const request = readJson(entry.body);
        const response = readJson(entry.responseBody);
        const lent = response.lent as { subjects?: unknown } | undefined;
        return { method: entry.method, operation: request.operation === 'set' || request.operation === 'read' ? request.operation : undefined,
          status: entry.statusCode, startedAtMs: entry.startedAtMs, endedAtMs: entry.endedAtMs,
          sent: grantKinds(request.grants), returned: grantKinds(response.grants ?? lent?.subjects),
          phase: typeof response.authorizationRefusal === 'string' && /^[a-z_]+$/u.test(response.authorizationRefusal)
            ? response.authorizationRefusal : undefined };
      });
  };
  const observations: unknown[] = [];
  const observePending = async (stage: string) => {
    if (!observedSessionId) return;
    const detail = await fetchSessionV2(baseUrl, guest.auth.token, observedSessionId).catch(() => null);
    const pending = await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId: observedSessionId }).catch(() => null);
    observations.push({ stage, at: Date.now(), active: detail?.active, runtimeActivityState: detail?.runtimeActivityState,
      activation: detail?.pendingActivationAuthorization, failure: detail?.pendingActivationFailureDetails,
      pending: pending?.data.pending?.map(row => ({ localId: row.localId, status: row.status,
        requestedAction: 'requestedAction' in row ? row.requestedAction : undefined,
        deliveryState: 'deliveryState' in row ? row.deliveryState : undefined,
        deliveryBlockedReason: 'deliveryBlockedReason' in row ? row.deliveryBlockedReason : undefined })) });
  };
  const setAccess = async (accessClass: 'full' | 'restricted') => {
    // The guest keeps their App connected. The owner changes the grant from their own sign-in.
    const grant = bindMachineAccessActionHttpRequestV1('machines.access.grant.set', {
      ...machine.target, level: 'view', accessClass, principal: { kind: 'account', accountId: accountIdOf(guest) },
    });
    expect(await fetchJson(new URL(grant.path, baseUrl).href, { method: grant.method,
      headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(grant.body) })).toMatchObject({ status: 200, data: { kind: 'saved' } });
  };
  let completeWaiting: ((execute: Execute) => Promise<void>) | undefined;
  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const { start, act } = guestCalls(execute, shared);
    const sessionId = await start({ permissionMode: restoresAccess ? 'default' : 'yolo' });
    observedSessionId = sessionId;
    if (restoresAccess) {
      const send = async (message: string) => SessionMessageSendResultV1Schema.parse(await act('session.message.send', { sessionId, message, reply: 'none' }));
      const answerTo = async (message: string, guestAct = act) => {
        const received = await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(message), { timeoutMs: 65_000 });
        const reply = fakeClaudeEchoResponseText(received);
        await waitFor(async () => JSON.stringify(await guestAct('session.transcript.get', { sessionId })).includes(reply),
          { timeoutMs: 65_000, context: 'the guest sees the answer' });
      };
      const first = `guest-first-${randomUUID()}`;
      await send(first);
      await answerTo(first);
      const {
        ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, AccountSignInsListOutputSchema, OTHER_COMPUTER_SIGN_IN_METHOD_V1,
      } = await import('@happier-dev/protocol/auth/accountSignIns');
      const readHomeSignIn = async () => {
        const response = await fetchJson(new URL(ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, baseUrl).href, {
          method: 'POST', headers: { Authorization: `Bearer ${guest.auth.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        expect(response.status).toBe(200);
        return AccountSignInsListOutputSchema.parse(response.data).signIns.find(signIn =>
          signIn.method === OTHER_COMPUTER_SIGN_IN_METHOD_V1 && signIn.machineId === machine.target.machineId);
      };
      const hasLocalSignIn = async () => (await readdir(join(machine.homeDir, 'requester-session-credentials'), { recursive: true }).catch(() => []))
        .some(name => name.endsWith(`session-${encodeURIComponent(sessionId)}.json`));
      const originalHomeSignIn = mode === 'e2ee' ? await readHomeSignIn() : undefined;
      if (mode === 'e2ee') {
        expect(await hasLocalSignIn()).toBe(true);
        expect(originalHomeSignIn).toBeDefined();
      }
      await setAccess('restricted');
      await waitFor(async () => !(await fetchSessionV2(baseUrl, guest.auth.token, sessionId)).active,
        { timeoutMs: 65_000, context: 'the original runner ends after its last answer' });
      if (mode === 'e2ee') {
        await waitFor(async () => !(await hasLocalSignIn()),
          { timeoutMs: 90_000, context: 'the original guest credential is gone from the computer' });
        expect((await readHomeSignIn())?.id).toBe(originalHomeSignIn?.id);
        // Keep the computer offline so the messages are still waiting when Full returns.
        await machine.daemon.stop();
      }

      const waiting = [`guest-next-${randomUUID()}`, `guest-last-${randomUUID()}`];
      const receipts = [await send(waiting[0]!), await send(waiting[1]!)];
      expect(receipts.map(receipt => receipt.status)).toEqual(['accepted', 'accepted']);
      const acceptedIds = receipts.map(receipt => {
        if (receipt.status !== 'accepted') throw new Error('Pending guest Send was refused');
        return receipt.localId;
      });
      const pending = await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId });
      expect(pending.data.pending?.map(row => row.localId)).toEqual(acceptedIds);
      const received = async () => (await readFakeClaudeLogEvents(agent.logPath))
        .filter(event => event.type === 'sdk_stdin')
        .flatMap(event => waiting.filter(text => String(event.userText).includes(text)));
      expect(await received()).toEqual([]);
      const renewals = () => observedGrants(sessionId).filter(({ operation, status, sent }) =>
        operation === 'set' && status === 200 && sent.includes('requesterSignIn')).length;
      const renewalsBefore = mode === 'e2ee' ? renewals() : 0;
      if (mode === 'e2ee') await observePending('restricted');
      completeWaiting = async activeExecute => {
        const { act: guestAct } = guestCalls(activeExecute, shared);
        if (mode === 'e2ee') {
          await observePending('restored');
          if (afterFull === 'resume') {
            await guestAct('session.open', { sessionId, intent: 'resume' });
          }
          if (afterFull === 'message') {
            const next = `guest-after-full-${randomUUID()}`;
            waiting.push(next);
            expect(await send(next)).toMatchObject({ status: 'accepted' });
          }
          await waitFor(() => renewals() > renewalsBefore, {
            timeoutMs: 65_000, context: `the guest App renews this Session’s sign-in after Full returns (${afterFull})`,
          });
          await observePending('renewed');
        }
        for (const text of waiting) await answerTo(text, guestAct);
        expect(await received()).toEqual(waiting);
      };
      if (afterFull === 'cold') return;
      await setAccess('full');
      if (mode === 'e2ee') await machine.restart();
      await completeWaiting(execute);
      if (afterFull !== 'idle') return;
      // Bring the guest's Action choices back to the restarted daemon before their Agent asks for a secret.
      if (mode === 'e2ee') await start({ permissionMode: 'default' });
    }

    const request = { purpose: 'Read an authorized test value', delivery: { kind: 'session_commands', variable: 'API_TOKEN' } };
    const requestId = randomUUID();
    const sent = SessionMessageSendResultV1Schema.parse(await act('session.message.send', {
      sessionId, reply: 'none', message: `SESSION_MCP_ACTION_JSON:${JSON.stringify({
        requestId, actionId: SECRET_REQUEST_ACTION_ID_V1, input: request,
      })}`,
    }));
    expect(['accepted', 'alreadyAccepted'], JSON.stringify(sent)).toContain(sent.status);
    let outcome: unknown;
    await waitFor(async () => {
      const answer = (await readFakeClaudeLogEvents(agent.logPath)).find(event =>
        event.type === 'session_mcp_action_result' && event.requestId === requestId);
      outcome = answer?.result;
      return answer !== undefined;
    }, { timeoutMs: 120_000, intervalMs: 1_000, context: 'the Agent received the answer to its secret request' });
    const opened = ActionExecuteResultSchema.parse(outcome);
    if (!opened.ok) throw new Error(`The guest's Agent could not publish its question: ${JSON.stringify(opened)}`);
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(opened.result);
    const readApproval = async () => {
      const { request: approval } = ApprovalRequestGetResultV1Schema.parse(await act('approval.request.get', { artifactId }));
      if (approval?.v !== 2) throw new Error('The guest App did not receive the Agent’s approval');
      return approval;
    };
    const approval = await readApproval();
    const origin = approval.executionOriginV1;
    const scope = getActiveServerAccountScope();
    if (!scope || !origin.serverId) throw new Error('The request did not reach the guest’s signed-in Home');
    expect(approval).toMatchObject({ actionId: SECRET_REQUEST_ACTION_ID_V1, actionArgs: request, status: 'open' });
    expect(origin).toMatchObject({ sessionId, machineId: machine.target.machineId });

    const canary = `guest-secret-${randomUUID()}`;
    const answer = await continueConfidentialActionInputs({ scope, isCurrent: () => true,
      expectedServerIdentityId: machine.target.serverId, continuation: { v: 1, kind: 'action_inputs',
        actionId: SECRET_REQUEST_ACTION_ID_V1, artifactId, requestId: origin.requestId,
        request: SecretRequestPublicInputV1Schema.parse(approval.actionArgs),
        serverId: origin.serverId, machineId: machine.target.machineId, accountEncryptionMode: mode,
        choices: [{ path: 'value', choice: { kind: 'once', value: canary } }],
      },
    });
    const execution = answer.execution;
    expect(execution).toMatchObject({ ok: true, result: { kind: 'delivered', variable: 'API_TOKEN' } });
    if (!execution.ok || !execution.result || typeof execution.result !== 'object'
      || !('locator' in execution.result) || typeof execution.result.locator !== 'string') {
      throw new Error('The shared computer sent no delivery locator');
    }
    const { locator } = execution.result;
    expect(createHash('sha256').update(await readFile(locator)).digest('hex')).toBe(createHash('sha256').update(canary).digest('hex'));
    const settled = await readApproval();
    expect(settled.status).toBe('executed');
    const page = await openSession(sessionId);
    try {
      await waitFor(() => page.text().includes(locator), { timeoutMs: 90_000, intervalMs: 1_000, context: 'the guest Agent’s Session received the delivery locator' });
      expect(page.text().includes(canary)).toBe(false);
    } finally { page.close(); }
    expect(JSON.stringify([approval, settled, answer, await readDaemonDiagnostics(machine.daemon)]).includes(canary)).toBe(false);
    expect((await readFile(agent.logPath, 'utf8')).includes(canary)).toBe(false);
  }).then(async () => {
    if (afterFull === 'cold' && completeWaiting) {
      await setAccess('full');
      await machine.restart();
      await guest.withPersonActionClient(completeWaiting);
    }
  }).catch(async cause => {
    if (!restoresAccess) throw cause;
    await observePending('failure');
    const readLog = (path: string) => readFile(path, 'utf8').catch(() => '');
    const logs = await Promise.all(['stdout', 'stderr'].map(stream => readLog(join(testDir, 'server', `server.${stream}.log`))));
    const homeEvents = logs.flatMap(log => log.split('\n').flatMap((line, index) => {
      const event = line.match(/external-action-authorization-refusal|Requester Session access-loss cleanup (?:settled|incomplete)/)?.[0];
      if (!event) return [];
      const fields = Object.fromEntries([...line.matchAll(/"(phase|route|method|reason|rootActionId|effectActionId)"\s*:\s*"([a-z0-9._:/-]+)"/gi)]
        .map(match => [match[1], match[2]]));
      return [{ line: index + 1, event, ...fields }];
    }));
    const logDir = join(machine.homeDir, 'logs');
    const daemonLogs = await Promise.all([
      machine.daemon.proc.stdoutPath, machine.daemon.proc.stderrPath,
      ...(await readdir(logDir).catch(() => [])).filter(name => name.endsWith('-daemon.log')).map(name => join(logDir, name)),
    ].map(readLog));
    const daemonEvents = daemonLogs.flatMap(log => log.split('\n').flatMap((line, index) => {
      const event = line.match(/Access-loss Session end [a-z ]+|Scoped Session could not be reopened|A Session.s sign-in could not be renewed|Another person.s Session runs without their sign-in|Resume target is already running|Resumed an existing Session|A waiting message started nothing|Exact inactive Pending activation was rejected|home_signed_authorization_rejected:[a-z_]+/i)?.[0];
      if (!event) return [];
      const reason = line.match(/["']?reason["']?\s*:\s*["']([a-z0-9_-]+)["']/i)?.[1];
      return [{ line: index + 1, event, ...(reason ? { reason } : {}) }];
    }));
    const grants = observedSessionId ? observedGrants(observedSessionId) : [];
    console.info('Guest restoration diagnostics', JSON.stringify({ mode, afterFull, homeEvents, daemonEvents, grants, observations }, null, 2));
    throw cause;
  });
}

describe('Guest sign-in and secret restoration', () => {
  it.runIf(process.platform === 'linux').each([
    { mode: 'plain', end: 'Stop' }, { mode: 'plain', end: 'process exit' },
    { mode: 'e2ee', end: 'Stop' }, { mode: 'e2ee', end: 'process exit' },
  ] as const)('gives a waiting $mode guest message its start refusal after $end without a kept sign-in', async ({ mode, end }) => {
    const shared = await shareComputer('echo-user-text', undefined, { mode });
    const { fixture, guest, agent, machine } = shared;
    const { baseUrl } = fixture.server;
    const sessionId = await guest.withPersonActionClient(async (execute, compose) => {
      const { act, start } = guestCalls(execute, shared);
      const sessionId = await start({ permissionMode: 'default' });
      const readSession = () => fetchSessionV2(baseUrl, guest.auth.token, sessionId);
      const firstText = `first-${randomUUID()}`;
      expect(await compose(sessionId, firstText)).toMatchObject({ type: 'success' });
      const firstAnswer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath,
        text => text.includes(firstText)));
      const seesAnswer = async (answer: string) => JSON.stringify(await act('session.transcript.get', { sessionId })).includes(answer);
      await waitFor(() => seesAnswer(firstAnswer), { timeoutMs: 65_000, context: 'the first answer reaches the guest' });

      if (end === 'Stop') {
        await act('session.stop', { sessionId });
      } else {
        const runner = await readRunner(machine.homeDir, sessionId);
        if (!runner) throw new Error('The guest Session has no process to end');
        process.kill(runner.pid, 'SIGKILL');
      }
      await waitFor(async () => !(await readSession()).active && !(await readRunner(machine.homeDir, sessionId)),
        { timeoutMs: 90_000, context: 'the Session and its process have ended' });

      return sessionId;
    });

    // Lose the computer's kept start and sign-in for this fixture Session. Its Home, share and App sign-in stay in place.
    const custody = join(machine.homeDir, 'requester-session-credentials');
    const readSignIns = async () => (await readdir(custody, { recursive: true }))
      .filter(path => path.endsWith(`/session-${encodeURIComponent(sessionId)}.json`));
    const signIns = await readSignIns();
    expect(signIns).toHaveLength(1);
    await unlink(join(custody, signIns[0]!));
    const runtimeDir = join(machine.homeDir, 'tmp');
    const stoppedFile = `${createHash('sha256').update(sessionId).digest('hex')}.json`;
    for (const path of await readdir(runtimeDir, { recursive: true })) {
      if (path.startsWith('daemon-scoped-sessions') && path.endsWith(`/${stoppedFile}`)) await unlink(join(runtimeDir, path));
    }

    await guest.withPersonActionClient(async (_execute, compose, openSession) => {
      const page = await openSession(sessionId);
      try {
        expect(await compose(sessionId, `after-end-${randomUUID()}`)).toMatchObject({ type: 'success' });
        const readSession = () => fetchSessionV2(baseUrl, guest.auth.token, sessionId);
        const readActivation = (session: Awaited<ReturnType<typeof readSession>>) =>
          z.object({ status: z.string(), requestId: z.string() }).safeParse(session.pendingActivationAuthorization).data;
        await waitFor(async () => readActivation(await readSession())?.status === 'failed',
          { timeoutMs: 65_000, context: 'the computer’s refusal reaches the waiting message at Home' });
        const session = await readSession();
        expect(session).toMatchObject({ active: false, pendingActivationFailureDetails: { reason: 'identity-unavailable' } });
        const queue = await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId });
        expect(queue.data.pending).toEqual([expect.objectContaining({
          localId: readActivation(session)?.requestId,
          status: 'queued',
          deliveryStatus: expect.objectContaining({ status: 'blocked', reason: 'session_input_target_unavailable' }),
        })]);
        expect(await readSignIns()).toEqual([]);
      } finally {
        page.close();
      }
    });
  }, 900_000);
  it("returns a sealed answer to an encrypted guest's Agent on somebody else's computer",
    () => exerciseGuestSecretQuestion('e2ee', false), 900_000);
  it.each(['plain', 'e2ee'] as const)("delivers a %s guest's waiting messages and secret question when Full returns",
    mode => exerciseGuestSecretQuestion(mode, true), 900_000);
  it('restores encrypted waiting input when the guest App opens after Full returns',
    () => exerciseGuestSecretQuestion('e2ee', true, 'cold'), 900_000);
  it.each(['resume', 'message'] as const)('restores encrypted waiting input after the guest uses %s',
    afterFull => exerciseGuestSecretQuestion('e2ee', true, afterFull), 900_000);
});

it.each(['own', 'restricted'] as const)('uses the one-start Collect interval on a %s computer', async computer => {
  const shared = await shareComputer('echo-user-text', undefined, computer === 'own' ? { ownComputer: true } : undefined);
  const { owner, guest, machine } = shared;
  if (computer === 'restricted') expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
  await guest.withPersonActionClient(async execute => {
    const { start } = guestCalls(execute, shared);
    const value = { afterMinutes: 5 };
    const sessionId = await start({ startSettings: { sessionMessageCollect: value } });
    const birth = await guest.readSessionCrypto(sessionId);
    expect(birth.sessionBefore.encryptionMode).toBe('e2ee');
    expect(birth.metadata).toMatchObject({
      sessionMessageCollect: value,
      work: { sessionStartSettingsV1: { sessionMessageCollect: { value, source: 'request' } } },
    });
  });
}, 900_000);

it.runIf(process.platform === 'linux').each(['plain', 'e2ee'] as const)(
  'enforces the receiver quiet interval and refuses a conflicting choice in a %s guest birth', async mode => {
    const shared = await shareComputer('session-mcp-tool', undefined, { mode, receiverQuietPolicy: true });
    const { fixture, owner, guest, machine, agent } = shared;
    const { policy } = HomeGovernanceProjectionV1Schema.parse(await accept(owner, 'home.governance.get', {}));
    await accept(owner, 'home.policy.set', { expectedRevision: policy.revision,
      sessionDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 3 } } } });
    expect(await accept(owner, 'policy.show', { machineId: machine.target.machineId })).toMatchObject({
      status: 'loaded', policy: { organization: 'Receiver policy', sessionDefaults: { locked: true } },
    });

    // Encrypted fresh Session starts on a shared computer use the signed road
    // from another computer. Work placed beside the encrypted lead uses Runs.
    const leadMachine = mode === 'e2ee' ? await fixture.enrollDaemon(guest, {
      env: { HAPPIER_CLAUDE_PATH: agent.executablePath },
    }) : machine;
    await guest.withPersonActionClient(async execute => {
      const { act, start } = guestCalls(execute, { ...shared, machine: leadMachine });
      const crew = CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(
        await act(CREW_CREATE_ACTION_ID_V1, { crew: {
          name: 'Quiet interval Crew',
          lead: { rowId: 'lead', as: 'session', roleId: 'builder', label: 'Lead', job: 'Coordinate the checks.',
            setup: { kind: 'custom', setup: { preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget) } } },
          members: [{ rowId: 'helper', as: 'session', roleId: 'assistant', job: 'Run the check.',
            setup: { kind: 'custom', setup: { preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget) } } }],
        } }),
      );
      const leadId = await start({ crewId: crew.crewId, permissionMode: 'yolo' });
      const readLead = () => fetchSessionV2(fixture.server.baseUrl, guest.auth.token, leadId);
      const warmup = await execute('session.message.send', { sessionId: leadId, message: 'Confirm the lead is ready.', reply: 'none' });
      expect(warmup).toMatchObject({ ok: true, result: { status: 'accepted' } });
      await waitFor(async () => (await readLead()).latestTurnStatus === 'completed',
        { context: 'the lead finishes its first turn' });
      const submit = async (input: Record<string, unknown> = {}) => {
        const previous = await readLead();
        const requestId = randomUUID();
        const sent = SessionMessageSendResultV1Schema.parse(await act('session.message.send', {
          sessionId: leadId, reply: 'none', message: `SESSION_MCP_ACTION_JSON:${JSON.stringify({
            requestId, actionId: 'session.spawn_new', input: {
              crewRowId: 'helper', ...input,
              ...(mode === 'e2ee' ? { manager: { sessionId: leadId }, executionTarget: machine.target,
                directory: { kind: 'path', path: machine.workspaceDir },
                connectedServices: shared.connectedServices } : {}),
            },
          })}`,
        }));
        expect(['accepted', 'alreadyAccepted'], JSON.stringify(sent)).toContain(sent.status);
        let outcome: unknown;
        await waitFor(async () => {
          const answer = (await readFakeClaudeLogEvents(agent.logPath)).find(event =>
            event.type === 'session_mcp_action_result' && event.requestId === requestId);
          outcome = answer?.result;
          return answer !== undefined;
        }, { timeoutMs: 120_000, intervalMs: 1_000, context: 'the lead receives its helper-start result' });
        const result = ActionExecuteResultSchema.parse(outcome);
        const joined = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, result);
        await waitFor(async () => {
          const current = await readLead();
          return current.latestTurnId !== previous.latestTurnId && current.latestTurnStatus === 'completed';
        }, { context: 'the lead finishes the helper-start turn' });
        return joined;
      };
      const startHelper = async (input?: Record<string, unknown>) => {
        const result = await submit(input);
        if (!result.ok) throw new Error(`Helper start: ${JSON.stringify(result)}`);
        const created = SessionSpawnNewActionResultV1Schema.parse(result.result);
        if (created.type !== 'success') throw new Error(`Helper did not start: ${created.type}`);
        return created.sessionId;
      };
      const listIds = async () => (await fetchSessionsV2(fixture.server.baseUrl, guest.auth.token)).sessions.map(session => session.id).sort();
      const before = await listIds();
      expect(await submit({ startSettings: { coordinationHelperQuietReport: { afterMinutes: 3 } } })).toMatchObject({
        ok: false, errorCode: 'organization_policy_locked', effectAttempted: false,
      });
      expect(await submit({ startSettings: { sessionMessageCollect: { afterMinutes: 5 } } })).toMatchObject({
        ok: false, errorCode: 'organization_policy_locked', effectAttempted: false,
        error: expect.stringContaining('sessionDefaults.settings.sessionMessageCollect'),
      });
      expect(await listIds()).toEqual(before);

      const assertInterval = async (sessionId: string) => {
        const birth = await guest.readSessionCrypto(sessionId);
        expect(birth.sessionBefore.encryptionMode).toBe(mode);
        if (mode === 'e2ee') {
          await waitFor(async () => (await readRunner(machine.homeDir, sessionId))?.quietInterval === 480_000,
            { context: 'the receiving daemon persists the effective quiet interval for the encrypted Session' }).catch(async error => {
            const runner = await readRunner(machine.homeDir, sessionId);
            throw new Error(`The guest birth ran: ${runner !== null}. Effective quiet interval: ${runner?.quietInterval}.`, { cause: error });
          });
        } else {
          expect(birth.metadata.tellLeadWhenQuietAfterMs).toBe(480_000);
        }
        return birth.metadata;
      };
      const inherited = await assertInterval(await startHelper());
      if (mode === 'plain') {
        expect(inherited.work).toMatchObject({
          sessionStartSettingsV1: { coordinationHelperQuietReport: { value: { afterMinutes: 8 }, source: 'policy', fixed: true } },
        });
      } else {
        expect(inherited).not.toHaveProperty('work.sessionStartSettingsV1.coordinationHelperQuietReport');
      }
      const value = { afterMinutes: 8 };
      const chosen = await assertInterval(await startHelper({ startSettings: { coordinationHelperQuietReport: value } }));
      expect(chosen.work).toMatchObject({ sessionStartSettingsV1: { coordinationHelperQuietReport: { value } } });
    });
  }, 900_000);

it("copies an encrypted guest's Session on somebody else's computer, and the new Agent knows what was said", async () => {
  const shared = await shareComputer('echo-user-text');
  const heard = (...texts: string[]) => waitForFakeClaudeUserText(shared.agent.logPath, seen => texts.every(text => seen.includes(text)));

  await shared.guest.withPersonActionClient(async (execute, _submit, openSession) => {
    const { act, start } = guestCalls(execute, shared);
    const say = async (sessionId: string, message: string, ...alsoHeard: string[]) => {
      await act('session.message.send', { sessionId, message, reply: 'none' });
      const providerInput = await heard(message, ...alsoHeard);
      const answer = fakeClaudeEchoResponseText(providerInput);
      await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId })).includes(answer),
        { timeoutMs: 90_000, context: `the answer to ${message}` });
      return providerInput;
    };
    const first = `guest-before-the-copy-${randomUUID()}`;
    const choice = { afterMinutes: 3 };
    const sessionId = await start({ startSettings: { coordinationHelperQuietReport: choice } });
    await say(sessionId, first);
    const source = await shared.guest.readSessionCrypto(sessionId);
    expect(source.sessionBefore.ownerMetadata).toMatchObject({ t: 'encrypted' });
    expect(source.metadata).toMatchObject({
      work: { sessionStartSettingsV1: { coordinationHelperQuietReport: { value: choice, source: 'request' } } },
    });

    // The person presses Fork on the Session's own page.
    const page = await openSession(sessionId);
    const copied = await act('session.fork', { sessionId, forkPoint: { type: 'latest' }, strategy: 'replay', requestId: randomUUID() });
    page.close();
    const { childSessionId } = SessionForkRpcSuccessSchema.parse(copied);
    expect(childSessionId).not.toBe(sessionId);
    const child = await shared.guest.readSessionCrypto(childSessionId);
    expect(child.sessionBefore.ownerMetadata).toMatchObject({ t: 'encrypted' });
    expect(child.metadata).toMatchObject({ forkV1: { parentSessionId: sessionId, strategy: 'replay' } });
    expect(child.metadata).not.toHaveProperty('work.sessionStartSettingsV1');
    const copiedInput = await say(childSessionId, `guest-in-the-copy-${randomUUID()}`, first);
    expect(copiedInput).not.toContain('- Earlier messages:');

    // The first Session still runs.
    await say(sessionId, `guest-after-the-copy-${randomUUID()}`);
  });
}, 900_000);

it("starts an encrypted guest's own Agent with its key in their Session on somebody else's computer, not the owner's Agent of the same name", async () => {
  const shared = await shareComputer('echo-user-text');
  const { owner, guest, machine } = shared;
  const directory = createRunDirs({ runLabel: 'core' }).testDir(`encrypted-guest-own-agent-${randomUUID()}`);
  await mkdir(directory, { recursive: true });
  const [script, startedAs] = [join(directory, 'own-agent.mjs'), join(directory, 'started-as')];
  // Notes whose Agent it is and with which key it started, and tells that key in its answer.
  await writeFile(script, `import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const [, , whose] = process.argv;
appendFileSync(${JSON.stringify(startedAs)}, whose + ' ' + process.env.OWN_AGENT_API_KEY + '\\n');
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method } = JSON.parse(line);
  if (id === undefined) continue;
  if (method === 'session/prompt') send({ method: 'session/update', params: { sessionId: 'own', update: { sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: JSON.stringify({ summary: 'Done by ' + whose + ' with ' + process.env.OWN_AGENT_API_KEY, deliverables: [{ id: 'one', title: 'One' }] }) } } } });
  send({ id, result: method === 'initialize' ? { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } }
    : method === 'session/new' ? { sessionId: 'own' } : method === 'session/prompt' ? { stopReason: 'end_turn' } : {} });
}
`);
  const backend = (whose: string, key: string) => ({ backend: { id: 'mine', name: 'mine', title: 'Mine', createdAt: 1, updatedAt: 1,
    launch: { kind: 'command', command: process.execPath, args: [script, whose] }, env: { OWN_AGENT_API_KEY: { t: 'literal', v: key } } } });
  await accept(owner, 'agents.acp.backends.upsert', backend('owner', `owner-key-${randomUUID()}`));

  const key = `guest-key-${randomUUID()}`;
  await guest.withPersonActionClient(async execute => {
    const { act, start } = guestCalls(execute, shared);
    await act('agents.acp.backends.upsert', backend('guest', key));
    const sessionId = await start();
    // The Session runs Claude, whose model this Agent can't use, so the guest picks the Agent's own default.
    const started = await act('subagents.delegate.start', { sessionId, instructions: 'Do one thing.', childSelection: 'agentDefault',
      backendTargetKeys: [buildBackendTargetKeyV2({ kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'mine' })] });
    const runId = JSON.stringify(started).match(/"runId":"([^"]+)"/u)?.[1];
    if (!runId) throw new Error(`The Run didn't start: ${JSON.stringify(started)}`);
    await act('execution.run.wait', { sessionId, runId, condition: 'terminal', timeoutSeconds: 120 });
    const run = await act('execution.run.get', { sessionId, runId, includeStructured: true });
    expect(run, JSON.stringify(run)).toMatchObject({ run: { status: 'succeeded' } });
    expect(await readFile(startedAs, 'utf8')).toBe(`guest ${key}\n`);
    // The Agent said its key; nobody reads it in the Run or the conversation.
    const read = JSON.stringify([run, await act('session.transcript.get', { sessionId })]);
    expect(read).toContain('Done by guest with [redacted]');
    expect(read).not.toContain(key);
  });
  // The computer kept it in memory only.
  expect(await filesContaining(machine.homeDir, [key])).toEqual([]);
}, 900_000);

it.each([
  { mode: 'e2ee', guestMode: 'encrypted' },
  { mode: 'plain', guestMode: 'plain' },
] as const)('observes the settled $guestMode guest input after a Workflow wakes a stopped Session', async ({ mode }) => {
  const shared = await shareComputer('echo-user-text', undefined, { mode });
  const { fixture, owner, guest, agent, machine } = shared;
  const { baseUrl } = fixture.server;

  const message = `Summarize the changes ${randomUUID()}.`;
  const grant = { ...machine.target, level: 'view', principal: { kind: 'account', accountId: accountIdOf(guest) } };
  const hasSignIn = async (sessionId: string) => (await readdir(join(machine.homeDir, 'requester-session-credentials'),
    { recursive: true }).catch(() => [])).some(name => name.endsWith(`session-${encodeURIComponent(sessionId)}.json`));
  const setAccess = async (accessClass: 'full' | 'restricted') => {
    const request = bindMachineAccessActionHttpRequestV1('machines.access.grant.set', { ...grant, accessClass });
    expect(await fetchJson(new URL(request.path, baseUrl).href, { method: request.method,
      headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body) })).toMatchObject({ status: 200, data: { kind: 'saved' } });
  };
  const sessionId = await guest.withPersonActionClient(async execute => {
    const { start, act } = guestCalls(execute, shared);
    const id = await start({ permissionMode: 'default' });
    const text = `Read this note ${randomUUID()}`;
    expect(await act('session.message.send', { sessionId: id, message: text, reply: 'none' }))
      .toMatchObject({ status: 'accepted' });
    const answer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, value => value.includes(text)));
    await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId: id })).includes(answer),
      { timeoutMs: 65_000, context: 'the guest sees the original Session answer' });
    if (mode === 'e2ee') expect(await hasSignIn(id)).toBe(true);
    await setAccess('restricted');
    await waitFor(async () => !(await fetchSessionV2(baseUrl, guest.auth.token, id)).active,
      { timeoutMs: 65_000, context: 'the original Session ends after access changes' });
    await waitFor(async () => !await hasSignIn(id),
      { timeoutMs: 65_000, context: 'the old guest sign-in leaves the computer' });
    return id;
  });
  await setAccess('full');
  expect(await hasSignIn(sessionId)).toBe(false);

  const db = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
  try {
    await guest.withPersonActionClient(async execute => {
      const act = async (id: ActionId, input: unknown) => {
        const result = await execute(id, input, {
          executionRunTargetMachineId: machine.target.machineId,
          externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
            project: { machineId: machine.target.machineId, directory: machine.workspaceDir } },
        });
        if (!result.ok) throw new Error(`${id} refused: ${JSON.stringify(result)}`);
        return result.result;
      };
      const { run } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
        runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: {
          version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'send-message',
            actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: {
              sessionId: { kind: 'literal', value: sessionId },
              message: { kind: 'literal', value: message },
              reply: { kind: 'literal', value: 'none' },
            } }],
        } },
      }));
      const finished = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
        runId: run.id, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
      }));
      const queued = db.prepare(`SELECT localId FROM SessionPendingMessage
        WHERE sessionId = ? AND localId GLOB 'workflow-input-v2:*'`).get(sessionId);
      const localId = queued?.localId;
      if (typeof localId !== 'string') throw new Error('Home did not queue the Workflow message');
      const listed = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
        runId: run.id, includeContent: true,
      }));
      expect(listed.invocationDetails).toContainEqual(expect.objectContaining({
        progress: expect.objectContaining({ result: expect.objectContaining({
          status: 'failed', localId, errorDetail: expect.objectContaining({ kind: expect.any(String) }),
        }) }),
      }));
      if (mode === 'e2ee') {
        const session = await fetchSessionV2(baseUrl, guest.auth.token, sessionId);
        expect(session.pendingActivationAuthorization).toMatchObject({ status: 'failed', requestId: localId });
        expect(session.pendingActivationFailureDetails).toMatchObject({ reason: 'identity-unavailable' });
        const queue = await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId });
        expect(queue.data.pending?.find(row => row.localId === localId)?.deliveryStatus)
          .toMatchObject({ status: 'blocked', reason: 'session_input_target_unavailable' });
      }
      const transcript = db.prepare('SELECT 1 FROM SessionMessage WHERE sessionId = ? AND localId = ?').get(sessionId, localId);
      expect(transcript).toBeUndefined();
      expect(finished.run.state).toBe('interrupted');
      if (mode === 'plain') {
        const failed = listed.invocationDetails?.find(detail => detail.progress.invocationPath.blockId === 'send-message');
        if (!failed) throw new Error('Missing failed message step');
        const { invocation } = WorkflowInvocationGetResultV1Schema.parse(await act('workflow.run.invocations.get', { runId: run.id, invocationId: failed.index.id }));
        const availability = invocation.recoveryAvailability?.retry;
        if (availability?.kind !== 'available') throw new Error('The failed message step cannot be retried');
        expect(invocation.progress.result).toMatchObject({ status: 'failed', localId });
        const retried = await act('workflow.run.invocations.retry', {
          runId: run.id, expectedRevision: invocation.parentRevision, invocation: { recordId: failed.index.id },
          causalInvocationIds: availability.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' },
        });
        expect(retried).toMatchObject({ disposition: 'accepted' });
        const rerun = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
          runId: run.id, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
        }));
        expect(db.prepare(`SELECT DISTINCT localId FROM (
          SELECT localId FROM SessionMessage WHERE sessionId = ?
          UNION ALL SELECT localId FROM SessionPendingMessage WHERE sessionId = ?
        ) WHERE localId GLOB 'workflow-input-v2:*'`).all(sessionId, sessionId), 'Retry keeps the original input').toEqual([{ localId }]);
        expect(rerun.run.state).toBe('succeeded');
        await waitForFakeClaudeUserText(agent.logPath, value => value.includes(message));
        expect(db.prepare('SELECT localId FROM SessionMessage WHERE sessionId = ? AND localId = ?').all(sessionId, localId))
          .toEqual([{ localId }]);
        await waitFor(async () => {
          const queue = await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId, includeDiscarded: true });
          return queue.status === 200 && !queue.data.pending?.some(row => row.localId.startsWith('workflow-input-v2:'));
        }, { context: 'the original Workflow message clears the Pending queue after delivery' });
        expect((await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'sdk_stdin'
          && String(event.userText).includes(message))).toHaveLength(1);
      }
    });
  } finally {
    db.close();
  }
}, 900_000);

it.each([
  { mode: 'e2ee', requester: 'encrypted guest', ownComputer: undefined },
  { mode: 'plain', requester: 'plain guest', ownComputer: undefined },
  { mode: 'e2ee', requester: 'owner', ownComputer: true },
] as const)('retried Workflow input follows a slow Session start for the $requester', async ({ mode, ownComputer }) => {
  const shared = await shareComputer('echo-user-text', undefined, { mode, ownComputer, holdSessionStart: true });
  const { fixture, guest, agent, machine, testDir } = shared;
  const { baseUrl } = fixture.server;
  const initial = `Before Retry ${randomUUID()}`;
  const message = `After Retry ${randomUUID()}`;
  const sessionId = await guest.withPersonActionClient(async execute => {
    const { start, act } = guestCalls(execute, shared);
    const id = await start({ permissionMode: 'default' });
    expect(await act('session.message.send', { sessionId: id, message: initial, reply: 'none' }))
      .toMatchObject({ status: 'accepted' });
    const answer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, value => value.includes(initial)));
    await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId: id })).includes(answer),
      { timeoutMs: 65_000, context: 'the original Agent answer was saved' });
    return id;
  });
  const missingProgram = `${agent.executablePath}.missing`;
  await machine.restart();
  await waitFor(async () => !(await fetchSessionV2(baseUrl, guest.auth.token, sessionId)).active,
    { timeoutMs: 65_000, context: 'the previous Session runtime ended with the computer restart' });
  await rename(agent.executablePath, missingProgram);
  const gate = join(testDir, 'hold-session-start');
  await guest.withPersonActionClient(async execute => {
    const act = (id: ActionId, input: unknown) => execute(id, input, {
      executionRunTargetMachineId: machine.target.machineId,
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
        project: { machineId: machine.target.machineId, directory: machine.workspaceDir } },
    });
    const result = async (id: ActionId, input: unknown) => {
      const answer = await act(id, input);
      if (!answer.ok) throw new Error(`${id} refused: ${JSON.stringify(answer)}`);
      return answer.result;
    };
    const { run } = WorkflowRunStartResultV1Schema.parse(await result('workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: {
        version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'send-message',
          actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, input: {
            sessionId: { kind: 'literal', value: sessionId },
            message: { kind: 'literal', value: message },
            reply: { kind: 'literal', value: 'none' },
          } }],
      } },
    }));
    const wait = async () => WorkflowRunWaitResultV1Schema.parse(await result('workflow.run.wait', {
      runId: run.id, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
    }));
    const readInvocations = async () => WorkflowInvocationListResultV1Schema.parse(await result('workflow.run.invocations.list', {
      runId: run.id, includeContent: true,
    }));
    const readStep = async () => {
      const listed = await readInvocations();
      const failed = listed.invocationDetails?.find(detail => detail.progress.invocationPath.blockId === 'send-message'
        && detail.index.lifecycle === 'failed');
      if (!failed) throw new Error('Missing failed Session message attempt');
      return WorkflowInvocationGetResultV1Schema.parse(await result('workflow.run.invocations.get', {
        runId: run.id, invocationId: failed.index.id,
      })).invocation;
    };
    const readRetry = async () => {
      const step = await readStep();
      const retry = step.recoveryAvailability?.retry;
      if (retry?.kind !== 'available') throw new Error('The failed message step cannot be retried');
      return { runId: run.id, expectedRevision: step.parentRevision, invocation: { recordId: step.index.id },
        causalInvocationIds: retry.causalInvocationIds, conversation: 'fresh_agent', input: { kind: 'original' } };
    };
    const initialFailure = await wait();
    const first = await readStep();
    expect(initialFailure.run.state).toBe('interrupted');
    const refused = SessionMessageSendResultV1Schema.parse(first.progress.result);
    expect(refused).toMatchObject({
      status: 'failed', localId: expect.stringMatching(/^workflow-input-v2:/u),
      code: 'resume_failed', errorDetail: { kind: 'launch_error', code: 'spawn-rejected' },
    });
    if (refused.status !== 'failed' || refused.code !== 'resume_failed') throw new Error('Missing retained start refusal');
    const broken = await execute('workflow.run.invocations.retry', await readRetry());
    expect.soft(broken).toMatchObject({ ok: false, errorCode: 'resume_failed', details: { reason: 'spawn-rejected' } });
    if (mode === 'plain' || ownComputer) {
      expect.soft(broken).toMatchObject({ details: { spawnErrorCode: 'agent_cli_missing' } });
    }
    expect((await readStep()).index.id).toBe(first.index.id);
    const readPendingInput = async () => {
      const { status, data } = await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId, includeDiscarded: true });
      expect(status).toBe(200);
      return data.pending?.find(row => row.localId === refused.localId);
    };
    const pendingBeforeRetry = await readPendingInput();
    expect(pendingBeforeRetry).toBeDefined();

    await writeFile(gate, '');
    await rename(missingProgram, agent.executablePath);
    const retryInput = await readRetry();
    const actionRequestId = randomUUID();
    const retry = execute('workflow.run.invocations.retry', retryInput, { actionRequestId });
    let settled = false;
    void retry.then(() => { settled = true; }, () => { settled = true; });
    try {
      await waitFor(async () => Boolean(await readFile(join(testDir, 'session-start-held')).catch(() => undefined)),
        { timeoutMs: 90_000, context: 'the real daemon received the new Session readiness report' });
      // Keep readiness behind the gate beyond the 24-second live start.
      const window = AbortSignal.timeout(35_000);
      await Promise.race([retry, new Promise<void>(resolve => window.addEventListener('abort', () => resolve(), { once: true }))]);
      expect.soft(settled, 'the Retry must still be waiting for its Session').toBe(false);
      expect.soft((await fetchSessionV2(baseUrl, guest.auth.token, sessionId)).active).toBe(false);
      const pendingDuringStart = await readPendingInput();
      expect.soft(pendingDuringStart?.status).toBe(pendingBeforeRetry?.status);
      expect.soft(pendingDuringStart?.discardedAt).toBe(pendingBeforeRetry?.discardedAt);
      expect.soft((await readStep()).index.id).toBe(first.index.id);
    } finally {
      await unlink(gate);
    }
    const retried = await retry;
    await waitFor(async () => (await fetchSessionV2(baseUrl, guest.auth.token, sessionId)).active,
      { timeoutMs: 65_000, context: 'the gated Session started' });
    const completed = await wait();
    expect(retried).toMatchObject({ ok: true, result: { disposition: 'accepted' } });
    expect(completed.run.state).toBe('succeeded');
    await waitForFakeClaudeUserText(agent.logPath, value => value.includes(message));
    expect((await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'sdk_stdin'
      && String(event.userText).includes(message))).toHaveLength(1);
    await waitFor(async () => !(await readPendingInput()),
      { timeoutMs: 65_000, context: 'the original Pending input finishes delivery' });
    const beforeReplay = (await readInvocations()).invocationDetails?.filter(
      detail => detail.progress.invocationPath.blockId === 'send-message',
    ).map(detail => detail.index.id).sort();
    expect(beforeReplay).toHaveLength(2);
    await execute('workflow.run.invocations.retry', retryInput, { actionRequestId });
    const afterReplay = (await readInvocations()).invocationDetails?.filter(
      detail => detail.progress.invocationPath.blockId === 'send-message',
    ).map(detail => detail.index.id).sort();
    expect(afterReplay).toEqual(beforeReplay);
    expect((await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'sdk_stdin'
      && String(event.userText).includes(message))).toHaveLength(1);
  });
}, 900_000);

it('starts a Session under the lead a plain guest names on a Full computer', async () => {
  const shared = await shareComputer('echo-user-text', undefined, { mode: 'plain' });
  const { fixture, guest } = shared;
  await guest.withPersonActionClient(async execute => {
    const { start } = guestCalls(execute, shared);
    const leadId = await start();
    const childId = await start({ manager: { sessionId: leadId } });
    expect(await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, childId))
      .toMatchObject({ encryptionMode: 'plain', manager: { sessionId: leadId } });
  });
}, 300_000);

it('starts an encrypted Crew member under the lead the guest chose in the App', async () => {
  const shared = await shareComputer('echo-user-text', undefined, { mode: 'e2ee' });
  const { fixture, guest, machine, connectedServices } = shared;
  const accountId = connectedServices.bindingsByServiceId[buildQualifiedPluginContributionKey(SERVICE)]?.profileId;
  if (!accountId) throw new Error('The guest has no personal sign-in');
  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const { act, start } = guestCalls(execute, shared);
    const { crewId } = CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(await act(CREW_CREATE_ACTION_ID_V1, {
      crew: {
        name: 'Check the release',
        lead: { rowId: 'lead', as: 'session', roleId: 'builder', label: 'Lead', job: 'Coordinate the checks.',
          setup: { kind: 'custom', setup: { preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget) } } },
        members: [{ rowId: 'helper', as: 'session', roleId: 'assistant', job: 'Run the check.',
          setup: { kind: 'custom', setup: {
            preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget),
            connectedAccounts: [{ purpose: { consumer: agentTarget.identity, purpose: 'model_upstream_api_key' },
              choice: { account: 'personal', target: { kind: 'account', account: { service: SERVICE, accountId } } } }],
          } } }],
      },
    }));
    const leadId = await start({ crewId });
    await openSession(leadId);
    const creationKey = randomUUID();
    const result = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId,
      await execute('session.spawn_new', { creationKey, crewRowId: 'helper', manager: { sessionId: leadId } },
        { actionRequestId: creationKey }));
    if (!result.ok) throw new Error(`Start Crew member: ${JSON.stringify(result)}`);
    const created = SessionSpawnNewActionResultV1Schema.parse(result.result);
    if (created.type !== 'success') throw new Error(`Start Crew member: ${JSON.stringify(created)}`);
    expect(await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, created.sessionId))
      .toMatchObject({ encryptionMode: 'e2ee', manager: { sessionId: leadId } });
  });
}, 300_000);

it('starts an encrypted guest member on a Restricted computer and reports back to the lead on the guest’s computer', async () => {
  const { selectHomeQualifiedSession } = await import('../../../../apps/ui/sources/sync/domains/session/selectHomeQualifiedSession');
  const { storage } = await import('../../../../apps/ui/sources/sync/domains/state/storage');
  const shared = await shareComputer('echo-user-text', undefined, { mode: 'e2ee' });
  const { fixture, owner, guest, agent, machine, testDir } = shared;
  const { baseUrl } = fixture.server;
  const { serverId } = machine.target;
  const leadAgent = await createIsolatedFakeClaudeControlShim({
    testDir: join(testDir, 'lead'), scenario: 'echo-user-text', captureEnvironmentKeys: [], logFullStdin: true,
  });
  const leadMachine = await fixture.enrollDaemon(guest, { env: { HAPPIER_CLAUDE_PATH: leadAgent.executablePath } });
  expect(leadMachine.target.machineId).not.toBe(machine.target.machineId);
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted', principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });

  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const { start: startLead } = guestCalls(execute, { ...shared, machine: leadMachine });
    const { start, act } = guestCalls(execute, shared);
    const read = (sessionId: string) => fetchSessionV2(baseUrl, guest.auth.token, sessionId);
    const leadId = await startLead();
    const ready = 'Confirm the lead is ready.';
    await act('session.message.send', { sessionId: leadId, message: ready, reply: 'none' });
    await waitForFakeClaudeUserText(leadAgent.logPath, text => text.includes(ready));
    await waitForApi(async () => (await read(leadId)).latestTurnStatus === 'completed',
      { context: 'the lead finishes its first turn', timeoutMs: 65_000 });
    const lead = await read(leadId);
    expect(lead.workDepth).toBe(0);
    const leadPage = await openSession(leadId);
    try {
      const memberId = await start({ manager: { sessionId: leadId, policy: { preset: 'everything' } } });
      expect(await read(memberId)).toMatchObject({
        encryptionMode: 'e2ee', manager: { sessionId: leadId }, workDepth: lead.workDepth,
      });
      const memberPage = await openSession(memberId);
      try {
        expect(selectHomeQualifiedSession(storage.getState(), memberId, serverId, serverId)?.manager?.sessionId).toBe(leadId);
        const task = 'Report this member result ' + randomUUID();
        await act('session.message.send', { sessionId: memberId, message: task, reply: 'none' });
        const memberInput = await waitForFakeClaudeUserText(agent.logPath, text => text.includes(task));
        const answer = fakeClaudeEchoResponseText(memberInput);
        await waitForFakeClaudeUserText(leadAgent.logPath, text => text.includes(answer), { timeoutMs: 90_000 });
      } finally {
        memberPage.close();
      }
    } finally {
      leadPage.close();
    }
  });
}, 300_000);

it('replays an encrypted guest Agent’s approved Session start after the receiver restarts', async () => {
  let checkpoint = 'share the receiver with the encrypted guest';
  onTestFailed(() => { console.error(`Encrypted guest approved start stopped at: ${checkpoint}`); });
  const shared = await shareComputer('session-mcp-tool', undefined, { mode: 'e2ee' });
  const { fixture, owner, guest, machine, agent } = shared;
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
  checkpoint = 'enroll the lead on the guest’s own computer';
  const leadAgent = await createIsolatedFakeClaudeControlShim({ testDir: join(shared.testDir, 'approved-lead'),
    captureEnvironmentKeys: [], scenario: 'session-mcp-tool', logFullStdin: true });
  const leadMachine = await fixture.enrollDaemon(guest, { env: { HAPPIER_CLAUDE_PATH: leadAgent.executablePath } });
  await guest.withPersonActionClient(async execute => {
    const { start, act } = guestCalls(execute, { ...shared, machine: leadMachine });
    await act('actions.policy.set', { actionId: 'session.spawn_new', audience: 'agent', mode: 'ask_first' });
    checkpoint = 'start the asking Session on the guest’s own computer';
    const leadId = await start({ permissionMode: 'default' });
    checkpoint = 'read the Agent’s Ask for the Restricted computer';
    const requestId = randomUUID();
    const send = await act('session.message.send', { sessionId: leadId, reply: 'none',
      message: `SESSION_MCP_ACTION_JSON:${JSON.stringify({ requestId, native: true, actionId: 'session.spawn_new', input: {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget, connectedServices: shared.connectedServices, permissionMode: 'default',
      } })}` });
    expect(send).toMatchObject({ status: 'accepted' });
    let received: unknown;
    await waitFor(async () => {
      const answer = (await readFakeClaudeLogEvents(leadAgent.logPath)).find(event =>
        event.type === 'session_mcp_action_result' && event.requestId === requestId);
      received = answer?.result;
      return answer !== undefined;
    }, { timeoutMs: 120_000, context: 'the Agent receives the approval request' });
    const asked = ActionExecuteResultSchema.parse(received);
    if (!asked.ok) throw new Error(`The encrypted guest's Agent could not ask: ${JSON.stringify(asked)}`);
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(asked.result);
    const approval = ApprovalRequestGetResultV1Schema.parse(await act('approval.request.get', { artifactId })).request;
    expect(approval).toMatchObject({ status: 'open', executionOriginV1: {
      caller: { kind: 'session', sessionId: leadId }, agentStartWorkDepth: 1,
    } });
    checkpoint = 'restart the receiving computer before approving';
    await machine.restart('graceful');
    const decision = { artifactId, decision: 'approve' } as const;
    const listSessionIds = async () => (await fetchSessionsV2(fixture.server.baseUrl, guest.auth.token))
      .sessions.map(session => session.id).sort();
    const beforeApproval = await listSessionIds();
    checkpoint = 'approve the retained Ask from the App';
    const settled = await execute('approval.request.decide', decision, { defaultSessionId: leadId });
    expect(settled).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    checkpoint = 'read the encrypted child birth and repeat the decision';
    const receipt = ApprovalRequestGetResultV1Schema.parse(await act('approval.request.get', { artifactId })).request;
    if (!receipt.execution?.ok) throw new Error('The approval receipt did not record an accepted start');
    const accepted = receipt.execution.result;
    const joined = await joinSessionStart({ executeAsPerson: execute }, machine.target.serverId, { ok: true, result: accepted });
    if (!joined.ok) throw new Error(`The approved start was refused: ${JSON.stringify(joined)}`);
    const child = SessionSpawnNewActionResultV1Schema.parse(joined.result);
    if (child.type !== 'success') throw new Error(`The approved start did not publish a child: ${JSON.stringify(child)}`);
    expect(await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, child.sessionId))
      .toMatchObject({ encryptionMode: 'e2ee', manager: { sessionId: leadId }, workDepth: 1 });
    expect(await execute('approval.request.decide', decision, { defaultSessionId: leadId })).toMatchObject({
      ok: true, result: { status: 'executed', execution: { ok: true, result: accepted } },
    });
    expect(await listSessionIds()).toEqual([...beforeApproval, child.sessionId].sort());
    checkpoint = 'post the child’s report and receive it at the lead';
    const reportId = randomUUID();
    const summary = `Approved encrypted guest report ${randomUUID()}`;
    expect(await act('session.message.send', { sessionId: child.sessionId, reply: 'none',
      message: `SESSION_MCP_ACTION_JSON:${JSON.stringify({ requestId: reportId, native: true,
        actionId: 'session.update.post', input: { summary } })}`,
    })).toMatchObject({ status: 'accepted' });
    let reportOutcome: unknown;
    await waitFor(async () => {
      const posted = (await readFakeClaudeLogEvents(agent.logPath)).find(event =>
        event.type === 'session_mcp_action_result' && event.requestId === reportId);
      reportOutcome = posted?.result;
      return posted !== undefined;
    }, { timeoutMs: 120_000, context: 'the encrypted child posts its report' });
    const reportResult = ActionExecuteResultSchema.parse(reportOutcome);
    if (!reportResult.ok) throw new Error(`The encrypted child could not post its report: ${reportResult.errorCode ?? reportResult.error}`);
    await waitForFakeClaudeUserText(leadAgent.logPath, text => text.includes(summary) && text.includes(child.sessionId),
      { timeoutMs: 120_000 });
  }, { surface: 'coreAction' });
}, 900_000);

it('shows a plain guest the exact ordinary Send refusal after Full returns', async () => {
  const shared = await shareComputer('echo-user-text', undefined, { mode: 'plain' });
  const { fixture, owner, guest, agent, machine } = shared;
  const { baseUrl } = fixture.server;
  const grant = { ...machine.target, level: 'view', principal: { kind: 'account', accountId: accountIdOf(guest) } };
  const setAccess = async (enable: boolean) => {
    const request = enable
      ? bindMachineAccessActionHttpRequestV1('machines.access.grant.set', { ...grant, accessClass: 'full' })
      : bindMachineAccessActionHttpRequestV1('machines.access.grant.remove',
        { ...machine.target, principal: grant.principal });
    expect(await fetchJson(new URL(request.path, baseUrl).href, { method: request.method,
      headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body) })).toMatchObject({ status: 200, data: { kind: enable ? 'saved' : 'removed' } });
  };
  const message = `Retain this exact message ${randomUUID()}`;
  await guest.withPersonActionClient(async (execute, compose) => {
    const { start, act } = guestCalls(execute, shared);
    const { crewId } = CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(await act(CREW_CREATE_ACTION_ID_V1, {
      crew: {
        name: 'Check the release',
        lead: { rowId: 'lead', as: 'session', roleId: 'builder', label: 'Lead', job: 'Coordinate the checks.' },
        members: [{ rowId: 'helper', as: 'session', roleId: 'assistant', job: 'Run the check.' }],
      },
    }));
    const sessionId = await start({ crewId, permissionMode: 'default' });
    const text = `Before access withdrawal ${randomUUID()}`;
    expect(await act('session.message.send', { sessionId, message: text, reply: 'none' }))
      .toMatchObject({ status: 'accepted' });
    const answer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, value => value.includes(text)));
    await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId })).includes(answer),
      { timeoutMs: 65_000, context: 'the original turn finishes before withdrawal' });
    const readSession = () => fetchSessionV2(baseUrl, guest.auth.token, sessionId);
    await act('session.stop', { sessionId });
    await waitFor(async () => !(await readSession()).active,
      { timeoutMs: 65_000, context: 'the person stopped the original Session before withdrawal' });
    await setAccess(false);
    await setAccess(true);
    const submitted = await compose(sessionId, message);
    expect(submitted).toMatchObject({ type: 'success', localId: expect.any(String) });
    const { localId } = submitted;
    if (!localId) throw new Error('The App did not return the identity of the submitted message');
    await waitFor(async () => {
      const session = await readSession();
      return session.pendingActivationAuthorization?.requestId === localId
        && session.pendingActivationFailureDetails?.reason === 'identity-unavailable';
    }, { timeoutMs: 65_000, context: 'the Home explains the refused start for the exact App input' });
    const { pending } = (await listPendingQueueV2({ baseUrl, token: guest.auth.token, sessionId })).data;
    expect(pending?.find(row => row.localId === localId)?.deliveryStatus)
      .toMatchObject({ status: 'blocked', reason: 'session_input_target_unavailable' });
  });
}, 300_000);

it('settles the exact e2ee guest ordinary Send after Full returns', async () => {
  const shared = await shareComputer('echo-user-text', undefined, { mode: 'e2ee' });
  const { fixture, owner, guest, agent, machine } = shared;
  const { baseUrl } = fixture.server;
  const grant = { ...machine.target, level: 'view', principal: { kind: 'account', accountId: accountIdOf(guest) } };
  const setAccess = async (enable: boolean) => {
    const request = enable
      ? bindMachineAccessActionHttpRequestV1('machines.access.grant.set', { ...grant, accessClass: 'full' })
      : bindMachineAccessActionHttpRequestV1('machines.access.grant.remove',
        { ...machine.target, principal: grant.principal });
    expect(await fetchJson(new URL(request.path, baseUrl).href, { method: request.method,
      headers: { Authorization: `Bearer ${owner.auth.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(request.body) })).toMatchObject({ status: 200, data: { kind: enable ? 'saved' : 'removed' } });
  };
  const message = `Retain this exact message ${randomUUID()}`;
  await guest.withPersonActionClient(async (execute, compose, openSession) => {
    const { start, act } = guestCalls(execute, shared);
    const { crewId } = CrewActionOutputSchemasV1[CREW_CREATE_ACTION_ID_V1].parse(await act(CREW_CREATE_ACTION_ID_V1, {
      crew: {
        name: 'Check the release',
        lead: { rowId: 'lead', as: 'session', roleId: 'builder', label: 'Lead', job: 'Coordinate the checks.' },
        members: [{ rowId: 'helper', as: 'session', roleId: 'assistant', job: 'Run the check.' }],
      },
    }));
    const sessionId = await start({ crewId, permissionMode: 'default' });
    const text = `Before access withdrawal ${randomUUID()}`;
    const page = await openSession(sessionId);
    try {
      expect(await compose(sessionId, text)).toMatchObject({ type: 'success' });
      const answer = fakeClaudeEchoResponseText(await waitForFakeClaudeUserText(agent.logPath, value => value.includes(text)));
      await waitFor(async () => page.text().includes(answer),
        { timeoutMs: 65_000, context: 'the original turn finishes before withdrawal' });
      const readSession = () => fetchSessionV2(baseUrl, guest.auth.token, sessionId);
      const hasSignIn = async () => (await readdir(join(machine.homeDir, 'requester-session-credentials'),
        { recursive: true }).catch(() => [])).some(name => name.endsWith(`session-${encodeURIComponent(sessionId)}.json`));
      expect(await hasSignIn()).toBe(true);
      await act('session.stop', { sessionId });
      await waitFor(async () => !(await readSession()).active,
        { timeoutMs: 65_000, context: 'the person stopped the original Session before withdrawal' });
      await setAccess(false);
      await waitFor(async () => !await hasSignIn(),
        { timeoutMs: 65_000, context: 'withdrawal removes the original guest sign-in' });
      await setAccess(true);
      const submitted = await compose(sessionId, message);
      expect(submitted).toMatchObject({ type: 'success', localId: expect.any(String) });
      const { localId } = submitted;
      if (!localId) throw new Error('The App did not return the identity of the submitted message');
      const db = new DatabaseSync(join(fixture.server.dataDir, 'happier-server-light.sqlite'), { readOnly: true });
      const delivered = () => db.prepare('SELECT localId FROM SessionMessage WHERE sessionId = ? AND localId = ?')
        .get(sessionId, localId);
      try {
        const heard = await waitForFakeClaudeUserText(agent.logPath, value => value.includes(message));
        await waitFor(async () => page.text().includes(fakeClaudeEchoResponseText(heard)),
          { timeoutMs: 65_000, context: 'the guest sees the answer to the new App input' });
        expect(delivered()).toMatchObject({ localId });
        const logged = (await readFakeClaudeLogEvents(agent.logPath))
          .filter(event => event.type === 'sdk_stdin' && String(event.userText ?? event.userTextPreview ?? '').includes(message));
        expect(logged).toHaveLength(1);
      } finally { db.close(); }
    } finally { page.close(); }
  });
}, 900_000);

it("starts a guest Session with a saved secret in a Workflow Preset on a shared computer", async () => {
  const { fixture, guest, agent, machine, connectedServices } = await shareComputer('echo-user-text');
  const value = `guest-preset-${randomUUID()}`;
  const name = 'SHOP_TOKEN';
  const prompt = `Use the selected Preset ${randomUUID()}`;
  await guest.withPersonActionClient(async execute => {
    const act = async (id: ActionId, input: unknown, onMachine = false) => {
      const result = await execute(id, input, onMachine ? {
        executionRunTargetMachineId: machine.target.machineId,
        externalActionTarget: { kind: 'machine', machineId: machine.target.machineId,
          project: { machineId: machine.target.machineId, directory: machine.workspaceDir } },
      } : undefined);
      if (!result.ok) throw new Error(`${id} refused: ${JSON.stringify(result).replaceAll(value, '[redacted]')}`);
      return result.result;
    };
    const resourceId = randomUUID();
    await act('secrets.shared.create', await prepareSavedSecretResourceCreateForOperation({
      credentials: guest.credentials, accountId: accountIdOf(guest), accountMode: 'e2ee',
      resourceId, displayName: 'Workflow token', kind: 'token', value, serverHttpBaseUrl: fixture.server.baseUrl,
    }));
    const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'Workflow Preset',
      preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget), createdAt: Date.now(), updatedAt: Date.now(),
      envVarRequirements: [{ name, kind: 'secret', required: true }] });
    const created = await act('launch_profiles.create', { profile, expectedRevision: 'absent' });
    if (!created || typeof created !== 'object' || !('revision' in created) || typeof created.revision !== 'number') {
      throw new Error('Preset creation omitted its revision');
    }
    await act('launch_profiles.save', { id: profile.id, expectedRevision: created.revision, profile,
      secretBindings: { [name]: formatSharedSavedSecretRefV1(resourceId) } });
    const { run } = WorkflowRunStartResultV1Schema.parse(await act('workflow.run.start', {
      runId: randomUUID(), executionTarget: { kind: 'session' }, source: { kind: 'inline', definition: {
        version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'step', id: 'guest-work',
          document: { text: prompt, references: [], attachments: [] }, input: [], result: { kind: 'text' },
          execution: { conversation: { kind: 'fresh' }, profileId: profile.id, connectedServices, permissionMode: 'read-only' } }],
      } },
    }, true));
    const waited = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
      runId: run.id, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
    }, true));
    expect(waited.observation).toBe('terminal');
    expect(waited.run.state).toBe('succeeded');
    const events = await readFakeClaudeLogEvents(agent.logPath);
    const asked = events.find(event => event.type === 'sdk_stdin' && String(event.userText).includes(prompt));
    expect(asked).toBeDefined();
    const launch = events.find(event => event.type === 'invocation' && event.invocationId === asked?.invocationId);
    const attestation = launch?.environmentAttestation;
    if (!attestation || typeof attestation !== 'object' || !(name in attestation)) throw new Error('Agent launch omitted the saved secret attestation');
    expect(attestation[name]).toEqual({
      present: true, byteLength: Buffer.byteLength(value), sha256: createHash('sha256').update(value).digest('hex'),
    });
    const listed = await act('workflow.run.invocations.list', { runId: run.id, includeContent: true }, true);
    expect(JSON.stringify([run, waited, listed]).includes(value)).toBe(false);
  });
  expect((await readFile(agent.logPath, 'utf8')).includes(value)).toBe(false);
  expect(await filesContaining(machine.homeDir, [value])).toEqual([]);
  expect(await filesContaining(fixture.server.dataDir, [value])).toEqual([]);
  expect(await filesContaining(dirname(fixture.server.proc.stdoutPath), [value])).toEqual([]);
}, 900_000);

it('lists and reopens the encrypted guest’s attached Run and Review Run through the CLI after a restart', async () => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`retained-attached-runs-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');

  const shared = await shareComputer('review-json', workspaceDir, { approveInstallationWithRecoveryKey: true });
  const { fixture, guest, machine, testDir, connectedServices } = shared;
  const cliHomeDir = join(testDir, 'attached-run-cli');
  const cli = await enrollProjectDaemonHome({
    account: guest, homeDir: cliHomeDir, testDir: join(testDir, 'attached-run-login'),
    serverUrl: fixture.actionServerApiUrl, serverId: fixture.serverId, sourceOptions: fixture.sourceOptions,
  });
  const command = (label: string, args: string[]) => runCliJson({
    testDir, cliHomeDir, serverUrl: fixture.actionServerApiUrl, webappUrl: fixture.server.baseUrl,
    env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions }, label, acceptedExitCodes: [1],
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    args: [...args, '--json'],
  });
  const { sessionId, ordinaryRunId, appRunId, reviewRunId } = await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const { start, act } = guestCalls(execute, shared);
    const sessionId = await start();
    const ordinary = await command('start-attached-run', ['actions', 'invoke', 'execution.run.start',
      '--server-id', cli.serverId, '--input-json', JSON.stringify({
        sessionId, intent: 'delegate', backendTarget: agentTarget, instructions: 'Describe the change.',
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
        launchOrigin: { kind: 'session', sessionId, draftCorrelationId: randomUUID() },
      }), '--yes']);
    expect(ordinary).toMatchObject({ ok: true });
    const { ExecutionRunStartResponseSchema } = await import('@happier-dev/protocol/execution/runs/index');
    const ordinaryRunId = ExecutionRunStartResponseSchema.parse(ordinary.ok ? ordinary.data : null).runId;
    await openSession(sessionId);
    const appRun = await act('execution.run.start', {
      sessionId, intent: 'delegate', backendTarget: agentTarget, instructions: 'Describe the change from the App.',
      permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
      launchOrigin: { kind: 'session', sessionId, draftCorrelationId: randomUUID() },
    });
    const appRunId = ExecutionRunStartResponseSchema.parse(appRun).runId;
    const reviewers = [{ kind: 'engine' as const, engineId: 'claude', connectedServices }];
    const review = readReviewStartActionResultV1(await act('review.start', { sessionId, reviewers,
      instructions: 'Review the changed line.', changeType: 'uncommitted', reviewCommentAuthorIntent: 'open' }), { reviewers });
    if (review.kind !== 'native' || review.runs.length !== 1) throw new Error('Review did not start a Run');
    const reviewRunId = review.runs[0]!.runId;
    await act('session.stop', { sessionId });
    return { sessionId, ordinaryRunId, appRunId, reviewRunId };
  });
  await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).active,
    { context: 'the guest’s Session stopped' });

  const runs = [['ordinary', ordinaryRunId], ['App', appRunId], ['review', reviewRunId]] as const;
  const assertReadable = async (label: string) => {
    const listed = await command(`${label}-list`, ['session', 'run', 'list', sessionId]);
    for (const [kind, runId] of runs) {
      expect.soft(listed, `${label}: List includes the ${kind} Run`)
        .toMatchObject({ ok: true, data: { runs: expect.arrayContaining([expect.objectContaining({ runId })]) } });
    }
    for (const [kind, runId] of runs) {
      const got = await command(`${label}-get-${kind}`, ['session', 'run', 'get', sessionId, runId]);
      expect.soft(got, `${label}: Get reads the ${kind} Run`).toMatchObject({ ok: true, data: { run: { runId } } });
      const waited = await command(`${label}-wait-${kind}`, ['session', 'run', 'wait', sessionId, runId]);
      expect.soft(waited, `${label}: Wait reads the ${kind} Run`).toMatchObject({ ok: true, data: { sessionId, runId } });
    }
  };
  await assertReadable('before-restart');
  await machine.restart();
  await assertReadable('after-restart');
}, 900_000);

it.each([
  { mode: 'e2ee', signIn: 'account' },
  { mode: 'e2ee', signIn: 'terminal' },
  { mode: 'plain', signIn: 'account' },
  { mode: 'plain', signIn: 'terminal' },
] as const)('continues a Full guest CLI Review with $mode storage and $signIn sign-in', async ({ mode, signIn }) => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`full-guest-cli-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');

  const shared = await shareComputer('review-json', workspaceDir, {
    ...(mode === 'plain' ? { mode } : { approveInstallationWithRecoveryKey: true }),
  });
  const { fixture, guest, testDir } = shared;
  const connectedServices = mode === 'plain'
    ? await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, undefined, mode) : shared.connectedServices;
  const cliHomeDir = join(testDir, 'guest-review-cli');
  const accountCli = await guest.actionsFromAccountCli();
  const command = (label: string, args: string[], stdin?: string) => runCliJson({
    testDir, cliHomeDir, serverUrl: signIn === 'terminal' ? fixture.actionServerApiUrl : fixture.server.baseUrl, webappUrl: fixture.server.baseUrl,
    env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions, HAPPIER_NO_BROWSER_OPEN: '1' },
    label: `${label}-${randomUUID()}`, acceptedExitCodes: [1], stdin,
    launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
    args: [...args, '--json'],
  });
  let serverId: string | undefined;
  if (signIn === 'terminal') {
    ({ serverId } = await enrollProjectDaemonHome({
      account: guest, homeDir: cliHomeDir, testDir: join(testDir, 'guest-review-login'),
      serverUrl: fixture.actionServerApiUrl, serverId: fixture.serverId, sourceOptions: fixture.sourceOptions,
    }));
  } else if (mode === 'e2ee') {
    const { formatRecoveryKey } = await import('@happier-dev/protocol/auth/recoveryKey');
    const login = await command('recovery-login', ['auth', 'recovery-key', 'login', '--server-url', fixture.server.baseUrl, '--persist', '--secrets-json-stdin'],
      JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(guest.auth.accountSigningSeed) } }));
    const saved = login.data as { serverId?: unknown; reason?: string } | undefined;
    const failure = login.error as { code?: string; phase?: string } | undefined;
    if (!login.ok || typeof saved?.serverId !== 'string') {
      throw new Error(`Recovery sign-in refused (${failure?.code ?? saved?.reason ?? 'missing_home'}, ${failure?.phase ?? 'unknown_phase'})`);
    }
    serverId = saved.serverId;
  }
  async function act(action: ActionId, input: unknown) {
    // A plain Account can invoke CLI actions with its Account sign-in without a recovery key.
    if (!serverId) {
      const result = await accountCli.execute(action, input);
      if (!result.ok) throw new Error(`${action} refused: ${result.error}`);
      return result.result;
    }
    const result = await command(action, ['actions', 'invoke', action, '--server-id', serverId,
      '--input-json', JSON.stringify(input), '--yes']);
    const error = result.error as { message?: string } | undefined;
    if (!result.ok) throw new Error(`${action} refused: ${error?.message ?? 'unknown error'}`);
    return result.data;
  }

  const sessionId = await guest.withPersonActionClient(
    execute => guestCalls(execute, { ...shared, connectedServices }).start({ creationKey: randomUUID() }, true),
    { surface: 'coreAction', confirmation: 'direct' });
  const reviewer = { kind: 'engine' as const, engineId: 'claude',
    connectedServices: { v: 2, bindingsByServiceId: {} } };
  const reviewers = [reviewer];
  const started = readReviewStartActionResultV1(await act('review.start', {
    sessionId, reviewers, instructions: 'Review the changed line.', changeType: 'uncommitted', reviewCommentAuthorIntent: 'open',
  }), { reviewers });
  if (started.kind !== 'native' || !started.reviewRound || !started.runs[0]) {
    const error = started.kind === 'native' && (started.startRefusal?.errorCode ?? started.failed[0]?.errorCode);
    throw new Error(`The first Review round did not start (${error || started.kind})`);
  }
  const { reviewId } = started.reviewRound;
  const { runId } = started.runs[0];
  const finish = async (id: string) => {
    await act('execution.run.wait', { sessionId, runId: id, condition: 'terminal', timeoutSeconds: 120 });
    const { run, reviewFindings } = ExecutionRunGetResponseSchema.parse(await act('execution.run.get', { sessionId, runId: id, includeStructured: true }));
    const materializationFailures = reviewFindings?.materializationFailures;
    const failures = Array.isArray(materializationFailures) ? materializationFailures.map((failure: unknown) =>
      failure && typeof failure === 'object' && 'errorCode' in failure ? failure.errorCode : 'unknown').join(', ') : undefined;
    expect(run.status, `Review Run ended with ${run.error?.code ?? run.status}${failures ? ` (${failures})` : ''}`).toBe('succeeded');
  };
  const comments = async () => ReviewCommentListResponseV1Schema.parse(await act('reviews.comments.list', { reviewId })).items;
  await finish(runId);
  expect(await comments()).toEqual(expect.arrayContaining([expect.objectContaining({ runId })]));
  const next = ReviewNativeNewRoundResultV1Schema.parse(await act('review.new_round', {
    sessionId, runId, continuedReviewId: reviewId, reviewer: { ...reviewer, modelId: 'claude-sonnet-4-5' },
  }));
  expect(next.reviewRound).toEqual({ reviewId, roundOrdinal: 2 });
  expect(next.runId).not.toBe(runId);
  await finish(next.runId);

  await guest.withPersonActionClient(async (_execute, _compose, openSession) => { await openSession(sessionId); });
  expect((await comments()).flatMap(item => item.appearances ?? [])).toEqual(expect.arrayContaining([
    expect.objectContaining({ roundOrdinal: 1, runId }),
    expect.objectContaining({ roundOrdinal: 2, runId: next.runId }),
  ]));
}, 900_000);

it("saves an encrypted guest's Review from somebody else's computer where the guest can read it, and a new round of it", async () => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`encrypted-guest-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');
  const shared = await shareComputer('review-json', workspaceDir);
  const { owner, guest, machine, connectedServices } = shared;

  const reviewId = await guest.withPersonActionClient(async execute => {
    const { act, start } = guestCalls(execute, shared);
    const finish = async (sessionId: string, runId: string) => {
      await act('execution.run.wait', { sessionId, runId, condition: 'terminal', timeoutSeconds: 120 });
      const got = ExecutionRunGetResponseSchema.parse(await act('execution.run.get', { sessionId, runId, includeStructured: true }));
      expect(got, JSON.stringify(got)).toMatchObject({ run: { status: 'succeeded' } });
    };
    const comments = async (reviewId: string) =>
      ReviewCommentListResponseV1Schema.parse(await act('reviews.comments.list', { reviewId })).items;

    const sessionId = await start();
    const reviewers = [{ kind: 'engine' as const, engineId: 'claude', connectedServices }];
    const started = readReviewStartActionResultV1(await act('review.start', { sessionId, reviewers,
      instructions: 'Review the changed line.', changeType: 'uncommitted', reviewCommentAuthorIntent: 'open' }), { reviewers });
    if (started.kind !== 'native' || started.runs.length !== 1 || !started.reviewRound) throw new Error(`Review start: ${JSON.stringify(started)}`);
    const { reviewId } = started.reviewRound;
    const { runId } = started.runs[0]!;
    await finish(sessionId, runId);
    const [first, ...others] = await comments(reviewId);
    expect(others).toEqual([]);
    expect(first).toMatchObject({ author: { kind: 'agent', sessionId }, runId });

    const next = ReviewNativeNewRoundResultV1Schema.parse(await act('review.new_round', { runId, sessionId, continuedReviewId: reviewId }));
    expect(next.reviewRound).toEqual({ reviewId, roundOrdinal: 2 });
    await finish(sessionId, next.runId);
    expect((await comments(reviewId)).flatMap(comment => comment.appearances ?? []))
      .toEqual(expect.arrayContaining([expect.objectContaining({ roundOrdinal: 2, runId: next.runId })]));

    // In a stopped Session a new round says what to do. The guest's next message opens the Session, and the round starts.
    await act('session.stop', { sessionId });
    await waitFor(async () => !(await fetchSessionV2(shared.fixture.server.baseUrl, guest.auth.token, sessionId)).active,
      { timeoutMs: 90_000, intervalMs: 1_000, context: 'the Session stopped' });
    const another = async () => await execute('review.new_round', { runId: next.runId, sessionId, continuedReviewId: reviewId });
    const refused = await another();
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'requester_session_custody_unavailable',
      failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } });
    await act('session.message.send', { sessionId, message: 'Go on.', reply: 'none' });
    let third: Awaited<ReturnType<typeof another>> = refused;
    await waitFor(async () => (third = await another()).ok, { timeoutMs: 90_000, intervalMs: 2_000, context: 'the third round starts' });
    await finish(sessionId, ReviewNativeNewRoundResultV1Schema.parse(third.ok ? third.result : null).runId);
    return reviewId;
  });

  // The computer's owner sees none of it, and nothing that opens the Review stays there after the round.
  expect(await owner.executeAsPerson('reviews.comments.list', { reviewId })).toMatchObject({ ok: false });
  expect((await readdir(machine.homeDir, { recursive: true })).filter(name => name.includes('review-keys') && name.endsWith('.json'))).toEqual([]);
  const secrets = [guest.auth.accountSigningSeed, deriveAccountContentRootV2(guest.auth.accountSigningSeed)]
    .flatMap(secret => (['base64', 'base64url', 'hex'] as const).map(encoding => Buffer.from(secret).toString(encoding)));
  expect(await filesContaining(machine.homeDir, secrets)).toEqual([]);
}, 900_000);

it.each([
  { name: 'plain Restricted guest with a selected sign-in', mode: 'plain', selected: true },
  { name: 'encrypted Restricted guest with a selected sign-in', mode: 'e2ee', selected: true },
  { name: 'plain Restricted guest without a selected sign-in', mode: 'plain', selected: false },
] as const)('starts an attached Review for a $name', async ({ mode, selected }) => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`plain-guest-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');
  const ownerClaudeKey = selected ? undefined : `sk-ant-synthetic-owner-${randomUUID()}`;
  const shared = await shareComputer('review-json', workspaceDir, {
    mode, ownerClaudeKey, ...(mode === 'e2ee' ? { approveInstallationWithRecoveryKey: true } : {}),
  });
  const { fixture, owner, guest, machine, agent } = shared;
  const sessionClaudeKey = `sk-ant-synthetic-session-${randomUUID()}`;
  const connectedServices = mode === 'plain'
    ? await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, sessionClaudeKey, mode)
    : shared.connectedServices;
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
  const reviewers = [{ kind: 'engine' as const, engineId: 'claude',
    connectedServices: selected ? connectedServices : { v: 2 as const, bindingsByServiceId: {} },
  }];
  const machineId = machine.target.machineId;
  const machineContext = { executionRunTargetMachineId: machineId };
  const options = { surface: 'coreAction', confirmation: 'direct' } as const;
  await guest.withPersonActionClient(async execute => {
    const { act, start } = guestCalls(execute, { ...shared, connectedServices });
    const sessionId = await start({ creationKey: randomUUID() }, true);
    const vendorEnvironment = async (prompt: string) => {
      await waitForFakeClaudeUserText(agent.logPath, text => text.includes(prompt));
      const events = await readFakeClaudeLogEvents(agent.logPath);
      const input = events.find(event => event.type === 'sdk_stdin'
        && typeof event.userText === 'string' && event.userText.includes(prompt));
      return events.find(event => event.type === 'invocation' && event.invocationId === input?.invocationId)?.environmentAttestation;
    };
    if (!selected) {
      const sessionPrompt = `Read the changed line in my Session. ${randomUUID()}`;
      await act('session.message.send', { sessionId, message: sessionPrompt, reply: 'none' });
      expect(await vendorEnvironment(sessionPrompt)).toMatchObject({
        ANTHROPIC_API_KEY: { present: true, sha256: createHash('sha256').update(sessionClaudeKey).digest('hex') },
      });
    }
    const instructions = `Review the changed line. ${randomUUID()}`;
    const receipt = await execute('review.start', {
      sessionId, reviewers, instructions, changeType: 'uncommitted', reviewCommentAuthorIntent: 'open',
    });
    if (!selected && !receipt.ok) {
      const cause = receipt.failureCause;
      if (cause && 'nativeErrorReason' in cause && cause.nativeErrorReason === SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1) return;
    }
    if (!receipt.ok) throw new Error('Review Start refused: ' + receipt.errorCode);
    const reviewed = readReviewStartActionResultV1(receipt.result, { reviewers });
    if (reviewed.kind !== 'native' || !reviewed.reviewRound || !reviewed.runs[0]) {
      const refusal = reviewed.kind === 'native' && (reviewed.startRefusal?.errorCode ?? reviewed.failed[0]?.errorCode);
      if (!selected && refusal === 'requester_session_custody_unavailable') return;
      throw new Error('Review Start omitted the reviewer: ' + (refusal || reviewed.kind));
    }
    const { runId } = reviewed.runs[0];
    const { reviewId } = reviewed.reviewRound;
    const completed = await execute('execution.run.wait', { sessionId, runId, condition: 'terminal', timeoutSeconds: 120 }, machineContext);
    expect(completed).toMatchObject({ ok: true, result: { status: 'succeeded' } });
    if (!selected) {
      expect(await vendorEnvironment(instructions)).toMatchObject({
        ANTHROPIC_API_KEY: { present: false }, CLAUDE_CODE_OAUTH_TOKEN: { present: false },
      });
    }
    const stored = await execute('reviews.comments.list', { reviewId });
    if (!stored.ok) throw new Error('Reading the Review refused: ' + stored.errorCode);
    const finding = ReviewCommentListResponseV1Schema.parse(stored.result).items.find(comment => comment.findingId);
    if (!finding?.findingId) throw new Error('The reviewer did not save its finding');
    const heldSignIns = await readdir(join(machine.homeDir, 'requester-session-credentials'), { recursive: true }).catch(() => []);
    expect(heldSignIns.some(path => path.endsWith('session-' + encodeURIComponent(sessionId) + '.json'))).toBe(false);
  }, options);
}, 480_000);

it.each(['plain', 'e2ee'] as const)('starts and answers an attached Review for a %s Restricted guest', async mode => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`plain-guest-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');
  const shared = await shareComputer('review-json', workspaceDir, { mode, ...(mode === 'e2ee' ? { approveInstallationWithRecoveryKey: true } : {}) });
  const { fixture, owner, guest, machine, agent } = shared;
  const connectedServices = mode === 'e2ee' ? shared.connectedServices
    : await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, undefined, 'plain');
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
  const reviewers = [{ kind: 'engine' as const, engineId: 'claude', connectedServices }];
  const machineId = machine.target.machineId;
  const machineContext = { executionRunTargetMachineId: machineId };
  const options = { surface: 'coreAction', confirmation: 'direct' } as const;
  const { readReviewRunActionPayload } = await import('@happier-dev/protocol/actions/executor/executionRuns');
  await guest.withPersonActionClient(async execute => {
    const { start } = guestCalls(execute, { ...shared, connectedServices });
    const sessionId = await start({ creationKey: randomUUID() }, true);
    const receipt = await execute('review.start', {
      sessionId, reviewers, instructions: 'Review the changed line.', changeType: 'uncommitted', reviewCommentAuthorIntent: 'open',
    });
    if (!receipt.ok) throw new Error('Review Start refused: ' + receipt.errorCode);
    const reviewed = readReviewStartActionResultV1(receipt.result, { reviewers });
    if (reviewed.kind !== 'native' || !reviewed.reviewRound || !reviewed.runs[0]) {
      const refusal = reviewed.kind === 'native' && (reviewed.startRefusal?.errorCode ?? reviewed.failed[0]?.errorCode);
      throw new Error('Review Start omitted the reviewer: ' + (refusal || reviewed.kind));
    }
    const { runId } = reviewed.runs[0];
    const { reviewId } = reviewed.reviewRound;
    const completed = await execute('execution.run.wait', { sessionId, runId, condition: 'terminal', timeoutSeconds: 120 }, machineContext);
    expect(completed).toMatchObject({ ok: true, result: { status: 'succeeded' } });
    const stored = await execute('reviews.comments.list', { reviewId });
    if (!stored.ok) throw new Error('Reading the Review refused: ' + stored.errorCode);
    const finding = ReviewCommentListResponseV1Schema.parse(stored.result).items.find(comment => comment.findingId);
    if (!finding?.findingId) throw new Error('The reviewer did not save its finding');
    const heldSignIns = await readdir(join(machine.homeDir, 'requester-session-credentials'), { recursive: true }).catch(() => []);
    expect(heldSignIns.some(path => path.endsWith('session-' + encodeURIComponent(sessionId) + '.json'))).toBe(false);
    let state: { lifecycle?: string; checkpoint: string | null; error: string | null; runClass: string; retention: string } | undefined;
    await waitFor(async () => {
      const current = await execute('execution.run.get', { sessionId, runId }, machineContext);
      if (!current.ok) throw new Error('Review status refused: ' + current.errorCode);
      const run = ExecutionRunGetResponseSchema.parse(current.result).run;
      state = { lifecycle: run.lifecycle?.state, checkpoint: run.resumeHandle?.kind ?? null,
        error: run.error?.code ?? null, runClass: run.runClass, retention: run.retentionPolicy };
      return state.lifecycle !== 'recovering';
    }, { timeoutMs: 30_000, intervalMs: 250, context: 'the finished reviewer releases its controller' });
    expect.soft(state, 'the finished Review checkpoint').toMatchObject({
      lifecycle: 'recoverable_with_input', checkpoint: 'provider_session.v1',
    });
    const question = 'Question for the guest conversation: Why does this finding matter?';
    const sent = await execute('execution.run.action', {
      sessionId, runId, actionId: 'review.follow_up',
      input: { findingIds: [finding.findingId], continuedReviewId: reviewId, messageMarkdown: question },
    });
    const answer = sent.ok ? readReviewRunActionPayload(sent.result) : sent;
    if (!answer || typeof answer !== 'object' || !('runId' in answer) || typeof answer.runId !== 'string') {
      const code = answer && typeof answer === 'object' && 'errorCode' in answer ? answer.errorCode : 'no answer Run';
      throw new Error('Question refused: ' + String(code));
    }
    await waitForFakeClaudeUserText(agent.logPath, text => text.includes(question));
    const finished = await execute('execution.run.wait', {
      sessionId, runId: answer.runId, condition: 'terminal', timeoutSeconds: 120,
    }, machineContext);
    if (!finished.ok) throw new Error('Waiting for answer refused: ' + finished.errorCode);
    const current = await execute('execution.run.get', { sessionId, runId: answer.runId, includeStructured: true }, machineContext);
    if (!current.ok) throw new Error('Reading the answer refused: ' + current.errorCode);
    expect(ExecutionRunGetResponseSchema.parse(current.result)).toMatchObject({
      run: { status: 'succeeded' },
      structuredMeta: {
        kind: 'review_follow_up.v1',
        payload: {
          parentRunRef: { runId },
          findingIds: [finding.findingId],
          requestMarkdown: question,
          answerMarkdown: 'The finding explains the consequence of the changed line.',
        },
      },
    });
  }, options);
}, 480_000);

it("gives a template Bot of an encrypted guest its memory rule, its Skill and its greeting on somebody else's computer", async () => {
  const shared = await shareComputer('echo-user-text');
  const { guest, agent, machine, connectedServices } = shared;
  const [rule, skillText, firstTask] = ['rule', 'skill', 'task'].map(name => `guest-template-${name}-${randomUUID()}`) as [string, string, string];
  const skill = `---\nname: shop-guide\ndescription: How the shop is checked\n---\n${skillText}\n`;

  await guest.withPersonActionClient(async execute => {
    const { act, start } = guestCalls(execute, shared);
    const draft = BotTemplateDraftResultV1Schema.parse(await act('template.draft', {
      sourceSessionRef: { serverId: machine.target.serverId, sessionId: await start() },
      content: { v: 1, identity: { name: 'Shop helper', description: '' }, firstTask,
        startsAs: {
          preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Shop helper', createdAt: 1, updatedAt: 1 }),
          role: { name: 'Shop helper', instructions: [{ kind: 'inline', id: 'intro', scope: 'session', text: 'Help in the shop.' }],
            runsAs: { kind: 'session' }, workspaceWrites: 'deny', secondOpinion: 'off', enabled: true },
          skills: [{ key: 'guide', title: 'Shop guide', bundleSchemaId: 'skills.skill_md_v1',
            entries: [{ path: 'SKILL.md', contentBase64: Buffer.from(skill).toString('base64'), contentKind: 'utf8' }] }],
        },
        memoryRules: [{ key: 'rule', text: rule }], pausedWorkflows: [{ kind: 'memoryUpkeep', key: 'upkeep' }],
        needs: { software: [], connectedAccounts: [], mcpServers: [] } } }));
    const released = BotTemplateReleaseResultV1Schema.parse(await act('template.release', { draftArtifactId: draft.draftArtifactId,
      expectedRevision: draft.revision, version: '1.0.0', changelog: '' }));

    // What "Make my own Bot" sends.
    const copy = BotTemplateInstantiateResultV1Schema.parse(await act('template.instantiate', {
      source: { kind: 'artifact', serverId: machine.target.serverId, artifactId: released.artifactId },
      expectedVersion: '1.0.0', expectedRevision: released.revision,
      creation: { creationKey: randomUUID(), executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget, connectedServices, terminal: { mode: 'plain' } } }));
    if (copy.type !== 'success') throw new Error(`The Bot didn't start: ${JSON.stringify(copy)}`);

    const greeting = await waitForFakeClaudeUserText(agent.logPath, seen => seen.includes(firstTask));
    const answer = fakeClaudeEchoResponseText(greeting);
    await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId: copy.sessionId })).includes(answer),
      { timeoutMs: 60_000, intervalMs: 1_000, context: 'the guest reads the answer to the greeting' });

    // The Agent that answered had both from its start.
    const events = await readFakeClaudeLogEvents(agent.logPath);
    const received = events.find(event => event.type === 'sdk_stdin' && JSON.stringify(event).includes(firstTask));
    const launch = events.find(event => event.type === 'invocation' && event.invocationId === received?.invocationId);
    const launchedWith = launch?.argv as readonly string[];
    expect(events.filter(event => event.type === 'startup_instructions' && String(event.text).includes(rule))).toHaveLength(1);
    const skillFolders = launchedWith.filter((_, index) => launchedWith[index - 1] === '--plugin-dir');
    expect((await Promise.all(skillFolders.map(folder => filesContaining(folder, [skillText])))).flat()).toHaveLength(1);

    // Its weekly upkeep waits, switched off, until the guest switches it on.
    expect(await act('workflow.trigger.list', { lifetimeSession: { sessionId: copy.sessionId } })).toMatchObject({ sets: [{ triggers: [{ kind: 'schedule', enabled: false }] }] });
  });
}, 900_000);

async function printReviewWorkflowDiagnostics({ machine, agent }: Awaited<ReturnType<typeof shareComputer>>) {
  const events = await readFakeClaudeLogEvents(agent.logPath).catch(() => []);
  console.info('Review fake Agent lifecycle', events.map(event => ({
    type: event.type, invocationId: event.invocationId,
    reviewPrompt: event.type === 'sdk_stdin' && JSON.stringify(event).includes('Review the changed line.'),
  })));
  const directory = join(machine.homeDir, 'logs');
  const files = (await readdir(directory)).filter(name => name.endsWith('.log')).sort();
  for (const [phase, names] of [['daemon', files.filter(name => name.endsWith('-daemon.log'))],
    ['runner', files.filter(name => !name.endsWith('-daemon.log'))]] as const) {
    for (const name of names) {
      const raw = await readFile(join(directory, name), 'utf8');
      const log = redactHarnessLogText(raw).split('\n').filter(line => /workflow|review|spawn|run.*start|run.*exit|error|fail/i.test(line));
      console.info('Review ' + phase + ' log ' + name + ' (matching lines)\n' + log.slice(-180).join('\n'));
    }
  }
  console.info('Review daemon process output', await readDaemonDiagnostics(machine.daemon));
}

it.each(['e2ee', 'plain'] as const)('captures the workspace before Workflow admission for a Restricted guest (%s)', async mode => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');
  const shared = await shareComputer('review-json', workspaceDir, { mode });
  const { owner, guest, machine } = shared;
  const connectedServices = mode === 'plain'
    ? await connectEncryptedClaudeAccount(shared.fixture.server.baseUrl, guest, undefined, mode)
    : shared.connectedServices;
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });

  const sessionId = await guest.withPersonActionClient(execute => guestCalls(execute, { ...shared, connectedServices }).start({ creationKey: randomUUID() }, true));
  const signInDirectory = join(machine.homeDir, 'requester-session-credentials');
  const keepsSessionSignIn = async () => (await readdir(signInDirectory, { recursive: true }).catch(() => []))
    .some(name => name.endsWith(`session-${encodeURIComponent(sessionId)}.json`));
  expect(await keepsSessionSignIn()).toBe(false);
  const reviewer = { kind: 'engine', engineId: 'claude', connectedServices } as const;
  const request = {
    sessionId, reviewers: [reviewer], instructions: 'Review the changed line.',
    changeType: 'uncommitted', reviewCommentAuthorIntent: 'open',
    steps: [
      { kind: 'review', reviewers: [reviewer], instructions: 'Review the changed line.' },
      { kind: 'verify', reviewers: [reviewer], instructions: 'Verify the findings.' },
    ],
  } as const;

  if (mode === 'e2ee') {
    const ownerServices = await connectEncryptedClaudeAccount(shared.fixture.server.baseUrl, owner);
    const ownerSessionId = await owner.withPersonActionClient(async execute => {
      expect(await execute('review.start', request)).toMatchObject({ ok: false, errorCode: 'not_found' });
      return await guestCalls(execute, { ...shared, connectedServices: ownerServices }).start();
    }, { surface: 'coreAction', confirmation: 'direct' });
    await guest.withPersonActionClient(async execute => {
      expect(await execute('review.start', { ...request, sessionId: ownerSessionId })).toMatchObject({
        ok: false, errorCode: 'not_found',
      });
    }, { surface: 'coreAction', confirmation: 'direct' });
  }
  await guest.withPersonActionClient(async execute => {
    const { act } = guestCalls(execute, shared);
    const started = readReviewWorkflowStartActionResultV1(await execute('review.start', request));
    if (!started?.reviewRound) throw new Error('Review start did not return an admitted round');
    const { runId } = started.workflow;
    const { run } = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
    expect(run).toMatchObject({ id: runId, ownerAccountId: accountIdOf(guest), machineId: machine.target.machineId });

    const { contentArtifact } = ReviewGetResponseV1Schema.parse(await act('review.get', {
      ...started.reviewRound, includeContentArtifact: true,
    }));
    const store = createCredentialedAccountArtifactStore(guest.credentials, { serverIdentityId: shared.fixture.serverId });
    const opened = await runWithServerHttpBaseUrl(shared.fixture.server.baseUrl, () => store.openAdmittedContent(contentArtifact));
    if (!opened) throw new Error('Review did not return the guest’s admitted content');
    const round = openReviewArtifactV1(opened).rounds.find(item => item.ordinal === started.reviewRound?.roundOrdinal);
    expect(round).toMatchObject({
      comparisonId: expect.any(String),
      comparisonCapture: {
        target: { kind: 'machine', machineId: machine.target.machineId },
        input: { cwd: workspaceDir, source: { kind: 'workingTree', area: 'both' }, sessionId },
      },
    });
    expect(round?.comparisonCapture?.input.comparisonId).toBe(round?.comparisonId);
  }, { surface: 'coreAction', confirmation: 'direct' });
  expect(await keepsSessionSignIn()).toBe(false);
}, 480_000);

it.each(['e2ee', 'plain'] as const)('settles both of a Restricted guest’s reviewers in the same Review for three rounds (%s)', async mode => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`restricted-guest-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');

  const shared = await shareComputer('review-json', workspaceDir, { mode, captureReviewSignIn: true, ...(mode === 'e2ee' ? { approveInstallationWithRecoveryKey: true } : {}) });
  const { fixture, owner, guest, machine, agent } = shared;
  onTestFailed(async () => {
    await printReviewWorkflowDiagnostics(shared).catch(error => console.warn('Review diagnostics unavailable', String(error)));
    const requests = fixture.requestProxy?.entries().filter(({ path, statusCode }) =>
      /review[.%/]|workflow[.%/]|encryption\/currentness/u.test(path)
      || (statusCode != null && statusCode >= 400 && path.startsWith('/v1/artifacts'))) ?? [];
    const home = await Promise.all([fixture.server.proc.stdoutPath, fixture.server.proc.stderrPath]
      .map(path => readFile(path, 'utf8').catch(() => '')));
    console.info('Review journey Home authorization refusals', home
      .flatMap(log => log.split('\n').filter(line => line.includes('external-action-authorization-refusal'))).slice(-20));
    console.info('Review journey Home responses', requests.map(({ method, path, statusCode }) => ({
      method, path: path.split('?')[0], statusCode,
    })));
  });
  const keys = [`sk-ant-synthetic-${randomUUID()}`, `sk-ant-synthetic-${randomUUID()}`] as const;
  const [first, second] = await Promise.all([
    connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, keys[0], mode),
    connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, keys[1], mode),
  ]);
  await connectEncryptedClaudeAccount(fixture.server.baseUrl, owner, undefined, mode);
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });

  const sessionId = await guest.withPersonActionClient(execute =>
    guestCalls(execute, { ...shared, connectedServices: first }).start({ creationKey: randomUUID() }, true));
  const assertNoGuestSessionSignIn = async () => {
    const files = await readdir(join(machine.homeDir, 'requester-session-credentials'), { recursive: true }).catch(() => []);
    expect(files.some(name => name.endsWith(`session-${encodeURIComponent(sessionId)}.json`))).toBe(false);
  };
  await assertNoGuestSessionSignIn();

  const instructions = 'Review the changed line.';
  // The Review launcher records the inherited selection as the named Reviewer role.
  const reviewers = [
    { kind: 'engine' as const, engineId: 'claude', roleId: 'reviewer' },
    { kind: 'engine' as const, engineId: 'claude', connectedServices: second },
  ];
  const digest = (key: string) => createHash('sha256').update(key).digest('hex');
  const assertRound = async (execute: Execute, reviewId: string, runId: string, roundOrdinal: number) => {
    const { act } = guestCalls(execute, shared);
    const settled = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
      runId, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
    }));
    if (settled.observation !== 'terminal' || settled.run.state !== 'succeeded') {
      const result = await execute('workflow.run.invocations.list', { runId, includeContent: true });
      const outcomes = result.ok
        ? WorkflowInvocationListResultV1Schema.parse(result.result).invocationDetails?.map(({ progress }) => ({
          blockId: progress.invocationPath.blockId, reason: progress.reason,
          actionId: progress.execution?.kind === 'action' ? progress.execution.actionId : undefined,
        }))
        : result.errorCode;
      throw new Error(`Review Workflow ${runId}, round ${roundOrdinal}: ${settled.observation}/${settled.run.state} ${JSON.stringify(outcomes)}`);
    }
    expect(settled).toMatchObject({
      observation: 'terminal', run: { state: 'succeeded', ownerAccountId: accountIdOf(guest) },
    });
    const listed = ReviewListResponseV1Schema.parse(await act('reviews.list', { sourceSessionId: sessionId, reviewIds: [reviewId] }));
    expect(listed.items).toMatchObject([{ reviewId }]);
    const comments = ReviewCommentListResponseV1Schema.parse(await act('reviews.comments.list', { reviewId }));
    const appearances = comments.items.filter(comment => comment.findingId)
      .flatMap(comment => comment.appearances ?? []).filter(appearance => appearance.roundOrdinal === roundOrdinal);
    expect(new Set(appearances.map(appearance => appearance.runId)).size).toBe(2);

    const events = await readFakeClaudeLogEvents(agent.logPath);
    const prompts = events.filter(event => event.type === 'sdk_stdin' && String(event.userText).includes(instructions));
    const launches = new Set(prompts.map(event => event.invocationId));
    const signIns = events.filter(event => event.type === 'invocation' && launches.has(event.invocationId))
      .map(event => event.environmentAttestation?.['ANTHROPIC_API_KEY']?.sha256);
    expect(signIns.sort()).toEqual(Array.from({ length: roundOrdinal }, () => keys.map(digest)).flat().sort());
    await assertNoGuestSessionSignIn();
  };
  const startNext = async (execute: Execute, reviewId: string, previousRunId: string, roundOrdinal: number) => {
    const inventory = await execute('review.engines.list', {
      sessionId: null, machineId: machine.target.machineId, includeDisabled: false, includeExecutionRunProfiles: true, engineIds: ['claude'],
    }, { executionRunTargetMachineId: machine.target.machineId });
    expect(inventory).toMatchObject({ ok: true, result: { items: expect.arrayContaining([
      expect.objectContaining({ engineId: 'claude', enabled: true }),
    ]) } });
    const next = await execute('review.new_round', { runId: previousRunId, continuedReviewId: reviewId }, {
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
    });
    if (!next.ok) throw new Error(`New round refused: ${next.errorCode} ${JSON.stringify(next.failureCause)}`);
    const { run } = WorkflowRunStartResultV1Schema.parse(next.result);
    await assertRound(execute, reviewId, run.id, roundOrdinal);
    return run.id;
  };

  const { reviewId, nextRunId } = await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const page = await openSession(sessionId);
    try {
      const result = await execute('review.start', {
        sessionId, reviewers, instructions, changeType: 'uncommitted', reviewCommentAuthorIntent: 'open',
      });
      if (!result.ok) throw new Error(`Start Review refused: ${result.errorCode} ${JSON.stringify(result.failureCause)} (effect attempted: ${String(result.effectAttempted)})`);
      const started = readReviewWorkflowStartActionResultV1(result);
      if (!started?.reviewRound) throw new Error('The App did not start a Review Workflow');
      const { reviewId } = started.reviewRound;
      await assertRound(execute, reviewId, started.workflow.runId, 1);
      return { reviewId, nextRunId: await startNext(execute, reviewId, started.workflow.runId, 2) };
    } finally { page.close(); }
  }, { surface: 'appShell', confirmation: 'direct' });

  // Reload the App and open the same Session before starting the third round.
  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    const page = await openSession(sessionId);
    try { await startNext(execute, reviewId, nextRunId, 3); }
    finally { page.close(); }
  }, { surface: 'appShell', confirmation: 'direct' });
  expect(await owner.executeAsPerson('review.get', { reviewId }, {}, undefined)).toMatchObject({ ok: false });
}, 480_000);

it.each([
  { scenario: 'Preset', requester: 'encrypted guest' },
  { scenario: 'unchanged Preset with a Saved Secret', requester: 'encrypted guest' },
  { scenario: 'several reviewers', requester: 'encrypted guest' },
  { scenario: 'steps', requester: 'encrypted guest' },
  { scenario: 'Fix in this Session', requester: 'encrypted guest' },
  { scenario: 'Fix in this Session', requester: 'plain guest' },
  { scenario: 'Fix in this Session', requester: 'own computer' },
  { scenario: 'grant removal', requester: 'encrypted guest' },
] as const)('starts a composed Review for $requester: $scenario', async ({ scenario, requester }) => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`encrypted-guest-review-workflow-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');
  const shared = await shareComputer('review-json', workspaceDir,
    requester === 'plain guest' ? { mode: 'plain' } : requester === 'own computer' ? { ownComputer: true } : undefined);
  const { owner, guest, machine, connectedServices, agent } = shared;
  onTestFailed(async () => {
    const observations = shared.fixture.requestProxy?.entries() ?? [];
    const refusals = observations.filter(entry => entry.statusCode === 400 || entry.path.startsWith('/v1/reviews'))
      .flatMap(entry => {
        let body;
        try { body = JSON.parse(entry.responseBody?.text || '{}'); } catch { return []; }
        const items: unknown[] = Array.isArray(body?.items) ? body.items : [body];
        return items.flatMap(item => {
          const failure = item as { error?: unknown; errorCode?: unknown; message?: unknown } | null;
          const detail = failure?.message ?? failure?.error;
          return (failure?.errorCode === 'review_comment_permission_denied' || failure?.error === 'review_comment_permission_denied')
            && typeof detail === 'string' && /^[a-zA-Z _-]+$/u.test(detail)
            ? [{ path: entry.path, status: entry.statusCode, detail }] : [];
        });
      });
    console.info('Review Home refusals', refusals, observations
      .filter(entry => entry.statusCode === 400 || entry.path.startsWith('/v1/reviews'))
      .map(({ method, path, statusCode }) => ({ method, path: path.split('?')[0], statusCode })));
    await printReviewWorkflowDiagnostics(shared).catch(error => console.warn('Review diagnostics unavailable', String(error)));
  });

  const sessionId = await guest.withPersonActionClient(async execute => {
    const { start } = guestCalls(execute, shared);
    return await start({
      creationKey: randomUUID(),
      ...(scenario === 'Fix in this Session' ? { permissionMode: 'default' } : {}),
    }, true);
  });
  const review = await guest.withPersonActionClient(async (execute, compose) => {
    const { act } = guestCalls(execute, shared);
    const engine = { kind: 'engine', engineId: 'claude', connectedServices } as const;
    console.info('Review origin Session', { scenario, sessionId });
    const input = { sessionId, reviewers: [engine], instructions: 'Review the changed line.',
      changeType: 'uncommitted', reviewCommentAuthorIntent: 'open' } as const;

    const secretName = 'SHOP_TOKEN';
    const secretId = randomUUID();
    const [initialSecret, currentSecret] = [randomUUID(), randomUUID()];
    let secretRevision: number | undefined;
    const startReview = async () => {
      if (scenario === 'Preset' || scenario === 'unchanged Preset with a Saved Secret') {
        const accountId = connectedServices.bindingsByServiceId[buildQualifiedPluginContributionKey(SERVICE)]?.profileId;
        if (!accountId) throw new Error('The guest reviewer has no personal sign-in');
        const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name: 'My guest reviewer',
          preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget), createdAt: Date.now(), updatedAt: Date.now(),
          ...(scenario === 'unchanged Preset with a Saved Secret'
            ? { envVarRequirements: [{ name: secretName, kind: 'secret', required: true }] } : {}),
          connectedAccounts: [{ purpose: { consumer: agentTarget.identity, purpose: 'model_upstream_api_key' },
            choice: { account: 'personal', target: { kind: 'account', account: { service: SERVICE, accountId } } } }],
        });
        const created = await act('launch_profiles.create', { profile, expectedRevision: 'absent' });
        expect(created).toMatchObject({ status: 'updated', id: profile.id });
        if (scenario === 'unchanged Preset with a Saved Secret') {
          if (!created || typeof created !== 'object' || !('revision' in created) || typeof created.revision !== 'number') {
            throw new Error('Preset creation omitted its revision');
          }
          const makeSecret = async (resourceId: string, value: string) =>
            await prepareSavedSecretResourceCreateForOperation({
              credentials: guest.credentials, accountId: accountIdOf(guest), accountMode: 'e2ee',
              resourceId, displayName: 'Reviewer token', kind: 'token', value, serverHttpBaseUrl: shared.fixture.server.baseUrl,
            });
          const saved = SharedSavedSecretMutationOutputV1Schema.parse(await act('secrets.shared.create', await makeSecret(secretId, initialSecret)));
          secretRevision = saved.revision;
          await act('launch_profiles.save', { id: profile.id, expectedRevision: created.revision, profile,
            secretBindings: { [secretName]: formatSharedSavedSecretRefV1(secretId) } });
        }
        const placement = { executionTarget: machine.target, directory: { kind: 'path', path: workspaceDir }, terminal: { mode: 'plain' } } as const;
        return { ...input, reviewers: [{ kind: 'agent', choice: { kind: 'preset', presetId: profile.id, presetName: profile.name }, placement }] };
      }
      if (scenario === 'steps') return { ...input, steps: [{ kind: 'review', reviewers: [engine], instructions: 'Review the change.' },
        { kind: 'verify', reviewers: [engine], instructions: 'Verify the findings.' }] };
      if (scenario === 'Fix in this Session') return { ...input, then: 'fix' };
      return { ...input, reviewers: [engine, engine] };
    };

    const request = await startReview();
    const result = await execute('review.start', request);
    if (!result.ok) throw new Error(`review.start refused (${scenario}): ${JSON.stringify(result)}`);
    const started = readReviewWorkflowStartActionResultV1(result);
    if (!started?.reviewRound) throw new Error(`review.start did not start a Review Workflow (${scenario})`);
    if (scenario === 'grant removal') return request;

    const { runId } = started.workflow;
    console.info('Review accepted', { scenario, runId });
    const readComments = async () => ReviewCommentListResponseV1Schema.parse(
      await act('reviews.comments.list', { reviewId: started.reviewRound!.reviewId }),
    ).items;
    const acceptFinding = async (comments: Awaited<ReturnType<typeof readComments>>) => {
      const finding = comments.find(comment => comment.findingId && typeof comment.body === 'string' && comment.body.includes('Fake finding summary'));
      if (!finding) throw new Error('Review did not publish the finding to fix');
      await act('reviews.comments.transition', buildReviewTriageTransitionRequestV1({
        comment: finding, decision: 'accept', clientMutationId: randomUUID(),
      }));
      return finding;
    };
    const waited = WorkflowRunWaitResultV1Schema.parse(
      await act('workflow.run.wait', { runId, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120 }),
    );
    console.info('Review first wait', { scenario, observation: waited.observation, state: waited.run.state, custody: waited.run.workflowCustodyState });
    if (scenario === 'several reviewers' || waited.observation !== 'terminal' || waited.run.state !== 'succeeded') {
      const listed = await execute('workflow.run.invocations.list', { runId, includeContent: true });
      if (!listed.ok) {
        console.info('Review invocation list refused', listed.errorCode, listed.details);
      } else {
        const { invocations, invocationDetails } = WorkflowInvocationListResultV1Schema.parse(listed.result);
        console.info('Review invocation lifecycle', invocations);
        console.info('Review invocation outcomes', invocationDetails?.map(({ progress }) => ({
          blockId: progress.invocationPath.blockId, reason: progress.reason?.code,
          failurePhase: progress.reason?.failureCause?.phase,
          nativeErrorReason: progress.reason?.failureCause && 'nativeErrorReason' in progress.reason.failureCause
            ? progress.reason.failureCause.nativeErrorReason : undefined,
          actionId: progress.execution?.kind === 'action' ? progress.execution.actionId : undefined,
        })));
      }
    }
    expect(waited, `Workflow wait (${scenario}): ${JSON.stringify(waited)}`).toMatchObject({ observation: 'terminal' });
    const output = WorkflowRunGetResultV1Schema.parse(await act('workflow.run.get', { runId }));
    expect(output.run, `Workflow result (${scenario}): ${JSON.stringify(output.run)}`).toMatchObject({
      id: runId, state: 'succeeded', ownerAccountId: accountIdOf(guest), machineId: machine.target.machineId,
    });
    const findings = (await readComments()).filter(comment => comment.findingId);
    expect(findings.map(comment => comment.body)).toContainEqual(expect.stringContaining('Fake finding summary'));
    if (scenario === 'several reviewers') {
      const appearances = findings.flatMap(comment => (comment.appearances ?? []).map(appearance => appearance.runId));
      expect(new Set(appearances).size).toBe(2);
    }
    const fixReviewId = started.reviewRound.reviewId;
    const fixInThisSession = async () => {
      const finding = await acceptFinding(findings);
      const applied = ReviewFindingsApplyResultV1Schema.parse(await act('review.apply', {
        sessionId, reviewId: fixReviewId, commentIds: [finding.id],
      }));
      console.info('Review Fix result', applied.status);
      expect(applied).toMatchObject({ status: 'accepted' });
    };
    if (scenario === 'Fix in this Session') {
      const isFixPrompt = (text: string) => text.includes('Fake finding summary');
      const fixPrompts = async () => (await readFakeClaudeLogEvents(agent.logPath))
        .filter(event => event.type === 'sdk_stdin' && isFixPrompt(String(event.userText)));
      expect(await fixPrompts()).toHaveLength(0);
      await fixInThisSession();
      await waitForFakeClaudeUserText(agent.logPath, isFixPrompt, { timeoutMs: 30_000 });
      if (requester === 'encrypted guest') {
        await waitFor(async () => JSON.stringify(await act('session.transcript.get', { sessionId })).includes('FAKE_REVIEW_SUMMARY_'),
          { timeoutMs: 90_000, intervalMs: 1_000, context: 'the guest sees the answer to the explicit Fix' });
      }
      expect(await fixPrompts()).toHaveLength(1);
    }
    if (scenario === 'unchanged Preset with a Saved Secret') {
      const expectedDigest = (value: string) => createHash('sha256').update(value).digest('hex');
      const startedWithSecret = async () => {
        const events = await readFakeClaudeLogEvents(agent.logPath);
        const prompts = events.filter(event => event.type === 'sdk_stdin' && String(event.userText).includes(input.instructions));
        return prompts.map(prompt => {
          const attestation = events.find(event => event.type === 'invocation' && event.invocationId === prompt.invocationId)
            ?.environmentAttestation;
          if (!attestation || typeof attestation !== 'object' || !(secretName in attestation)) return undefined;
          const secret = attestation[secretName];
          return secret && typeof secret === 'object' && 'sha256' in secret ? secret.sha256 : undefined;
        });
      };
      expect(await startedWithSecret()).toEqual([expectedDigest(initialSecret)]);
      if (secretRevision === undefined) throw new Error('Saved Secret creation omitted its revision');
      const changed = await execute('secrets.update', { secretId, expectedUpdatedAt: secretRevision, value: currentSecret, storage: 'encrypted' });
      expect(changed.ok, 'The requester changed the original Saved Secret').toBe(true);
      const round = await execute('review.new_round', { runId, continuedReviewId: started.reviewRound.reviewId },
        { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } });
      if (!round.ok) throw new Error(`The New round press was refused: ${JSON.stringify(round)}`);
      const { run: next } = WorkflowRunStartResultV1Schema.parse(round.result);
      const settled = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
        runId: next.id, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
      }));
      expect(settled, JSON.stringify(settled)).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
      expect(await startedWithSecret()).toEqual([expectedDigest(initialSecret), expectedDigest(currentSecret)]);
      const transcript = JSON.stringify(await act('session.transcript.get', { sessionId }));
      expect([initialSecret, currentSecret].some(value => transcript.includes(value))).toBe(false);
      expect(await filesContaining(machine.homeDir, [initialSecret, currentSecret])).toEqual([]);
    }
    if (scenario === 'Preset') {
      const round = await execute('review.new_round', {
        runId, continuedReviewId: started.reviewRound.reviewId,
        reviewers: { [reviewReviewerIdForSelectionV1(0)]: engine },
      }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } });
      if (!round.ok) throw new Error(`The New round press was refused: ${JSON.stringify(round)}`);
      const { run: next } = WorkflowRunStartResultV1Schema.parse(round.result);
      expect(next.id).not.toBe(runId);
      console.info('Review New round accepted', { runId: next.id });

      const waitedNext = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
        runId: next.id, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
      }));
      if (waitedNext.observation !== 'terminal' || waitedNext.run.state !== 'succeeded') {
        const listed = await execute('workflow.run.invocations.list', { runId: next.id, includeContent: true });
        if (listed.ok) {
          const { invocationDetails } = WorkflowInvocationListResultV1Schema.parse(listed.result);
          console.info('Review New round invocation outcomes', invocationDetails?.map(({ progress }) => ({
            blockId: progress.invocationPath.blockId, reason: progress.reason?.code,
            failurePhase: progress.reason?.failureCause?.phase,
            actionId: progress.execution?.kind === 'action' ? progress.execution.actionId : undefined,
          })));
        } else {
          console.info('Review New round invocation list refused', listed.errorCode);
        }
      }
      expect(waitedNext).toMatchObject({ observation: 'terminal', run: { state: 'succeeded' } });
      await fixInThisSession();
      await waitForFakeClaudeUserText(agent.logPath, prompt => prompt.includes('Fake finding summary'), { timeoutMs: 30_000 });
      const { ExecutionRunStartResponseSchema } = await import('@happier-dev/protocol/execution/runs/index');
      const launchOrigin = { kind: 'session', sessionId, draftCorrelationId: randomUUID() } as const;
      const conversationStart = await execute('execution.run.start', {
        sessionId, intent: 'delegate', backendTarget: agentTarget, connectedServices,
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
        launchOrigin,
      }, { defaultSessionId: sessionId, executionRunTargetMachineId: machine.target.machineId, executionRunLaunchOrigin: launchOrigin });
      if (!conversationStart.ok) throw new Error(`The conversation Start was refused: ${JSON.stringify(conversationStart)}`);
      const conversation = ExecutionRunStartResponseSchema.parse(conversationStart.result);
      const message = `Question for the guest conversation: ${randomUUID()}`;
      const sent = await compose(sessionId, message, undefined, { kind: 'execution_run', runId: conversation.runId });
      expect(sent, JSON.stringify(sent)).toMatchObject({ type: 'success' });
      const prompt = await waitForFakeClaudeUserText(agent.logPath, text => text.includes(message), { timeoutMs: 30_000 });
      const answer = fakeClaudeEchoResponseText(prompt);
      await waitFor(async () => JSON.stringify(await act('session.transcript.get', {
        sessionId, scope: 'all', roles: ['assistant'],
      })).includes(answer), { timeoutMs: 60_000, context: 'the conversation answers' });
      console.info('Guest conversation answered', { runId: conversation.runId });
    }
    if (scenario === 'steps') {
      await waitForFakeClaudeUserText(agent.logPath, prompt => prompt.includes('Verify the findings.'), { timeoutMs: 30_000 });
    }
    return request;
  }, { confirmation: 'direct' });
  if (scenario === 'several reviewers') {
    await printReviewWorkflowDiagnostics(shared).catch(error => console.warn('Review diagnostics unavailable', String(error)));
  }

  if (scenario === 'grant removal') {
    await accept(owner, 'machines.access.grant.remove', { ...machine.target, principal: { kind: 'account', accountId: accountIdOf(guest) } });
    const refused = await guest.executeAsPerson('review.start', review);
    if (refused.ok) throw new Error('Review started after removal of Full access');
    console.info(`review.start after grant removal: ${JSON.stringify(refused)}`);
  }
}, 480_000);


it.each([
  { review: 'detached', requester: 'e2ee', installation: 'plain' },
  { review: 'of a Session comparison', requester: 'e2ee', installation: 'plain' },
  { review: 'of a Session comparison', requester: 'e2ee', installation: 'e2ee' },
  { review: 'of a Session comparison', requester: 'plain', installation: 'plain' },
] as const)('starts a Review $review with a $requester guest Provider on a $installation Machine', async ({ review, requester, installation }) => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`mixed-mode-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');

  const shared = await shareComputer('review-json', workspaceDir,
    requester === 'plain' ? { mode: 'plain', providers: true }
      : installation === 'plain' ? { plainOwner: true } : { providers: true });
  onTestFailed(() => printReviewWorkflowDiagnostics(shared));
  const { fixture, owner, guest, machine, agent } = shared;
  const guestMode = await fetchJson(`${fixture.server.baseUrl}/v1/account/encryption/currentness`, {
    headers: { Authorization: `Bearer ${guest.credentials.token}` },
  });
  expect(guestMode).toMatchObject({ status: 200, data: { mode: requester } });
  await guest.withPersonActionClient(async execute => {
    const { act, start } = guestCalls(execute, shared);
    const access = MachineAccessGrantsListResponseV1Schema.parse(await act('machines.access.grants.list', {
      ...machine.target, includeAccessClass: true,
    }));
    expect(access.access).toMatchObject({
      custodian: { accountId: accountIdOf(owner) }, resourceMode: installation, accessState: 'ready', effectiveAccessClass: 'full',
    });
    const connectionId = ProviderConnectionIdSchema.parse('pc_mixed_mode_guest_review');
    const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(await act('secrets.create', {
      name: 'Guest Provider key', kind: 'apiKey', value: randomUUID(),
    }));
    const modelId = 'mixed-mode-guest-model';
    expect(await act('providers.connections.create_custom', {
      action: 'createCustom', connectionId, savedSecretId: secretRef, enable: true, manualModels: [{ id: modelId }],
      // The manual catalog and fake Agent issue no request to this address.
      template: normalizeCustomProviderTemplateV1({
        name: 'Guest Provider', protocol: 'anthropic', baseUrl: 'https://1.1.1.1', catalog: 'manual', credentialStyle: 'bearer',
      }),
    })).toMatchObject({ status: 'success' });
    expect(await act('providers.connections.enabled.set', {
      action: 'setEnabled', scope: 'machine', enabled: true, connectionId, machineId: machine.target.machineId,
    })).toMatchObject({ status: 'success' });
    const projection = DaemonProviderModelProjectionResponseV1Schema.parse(await act('providers.models.projection', {
      machineId: machine.target.machineId, agentTargetKey: buildBackendTargetKeyV2(agentTarget), sourceConnectionId: connectionId,
    }));
    if (projection.status !== 'success') throw new Error(`Model picker refused: ${projection.error.code}`);
    const selected = projection.groups.flatMap(group => group.rows).find(({ ref }) =>
      'providerConnectionId' in ref && ref.providerConnectionId === connectionId && ref.modelId === modelId);
    if (!selected) throw new Error('The saved guest model was missing from the picker');
    const modelSelection = { v: 2, updatedAt: Date.now(), ref: {
      source: 'account_provider_connection', agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: connectionId, modelId,
    } } as const;

    const reviewPrompt = 'Review the workspace change with the guest Provider.';
    let origin: { target: { kind: 'detached' }; cwd: string } | { sessionId: string; comparisonId: string };
    if (review === 'detached') {
      origin = { target: { kind: 'detached' }, cwd: workspaceDir };
    } else {
      const sessionId = await start({ modelSelection, creationKey: randomUUID() }, true);
      const captured = ScmComparisonCaptureOutputSchema.parse(await act('scm.diffSummary.capture', {
        sessionId, cwd: workspaceDir, source: { kind: 'workingTree', area: 'both' },
      }));
      if (!captured.success) throw new Error(`The guest's comparison could not be captured: ${captured.errorCode}`);
      origin = { sessionId, comparisonId: captured.comparison.id };
    }
    const reviewStart = await execute('review.start', {
      ...origin, instructions: reviewPrompt, changeType: 'uncommitted',
      reviewCommentAuthorIntent: 'open',
      reviewers: [{ kind: 'model', launch: {
        executionTarget: machine.target, directory: { kind: 'path', path: workspaceDir }, agentTarget, modelSelection,
      } }],
    }, 'sessionId' in origin ? {} : { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } });
    if (!reviewStart.ok) throw new Error(`Start Review refused: ${reviewStart.errorCode} ${JSON.stringify(reviewStart.details)}`);
    const admitted = readReviewWorkflowStartActionResultV1(reviewStart);
    if (!admitted?.reviewRound) throw new Error('The Review did not admit its first round');
    const { runId } = admitted.workflow;
    const waited = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
      runId, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
    }));
    const prompt = 'Open an ordinary Session with the guest Provider.';
    if (review === 'detached') {
      await start({ modelSelection, initialInput: { text: prompt } });
      await waitForFakeClaudeUserText(agent.logPath, text => text.includes(prompt));
    }
    if (waited.run.state !== 'succeeded') {
      const listed = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', { runId, includeContent: true }));
      const reasons = listed.invocationDetails?.map(({ progress }) => progress.reason).filter(Boolean);
      throw new Error(`Fresh Review ${waited.run.state}: ${JSON.stringify(reasons)}`);
    }
    await waitForFakeClaudeUserText(agent.logPath, text => text.includes(reviewPrompt));
    const comments = ReviewCommentListResponseV1Schema.parse(await act('reviews.comments.list', { reviewId: admitted.reviewRound.reviewId }));
    expect(comments.items).toContainEqual(expect.objectContaining({ body: expect.stringContaining('Fake finding summary') }));
    const invocations = (await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'invocation' && event.mode === 'sdk');
    expect(invocations.filter(event => Array.isArray(event.argv) && event.argv.includes(modelId)).length).toBeGreaterThanOrEqual(2);
  }, { confirmation: 'direct' });
}, 480_000);

it.each([
  { outcome: 'reviews', mode: 'e2ee', caller: 'App' }, { outcome: 'reviews', mode: 'plain', caller: 'App' },
  { outcome: 'refuses', mode: 'e2ee', caller: 'Agent' }, { outcome: 'refuses', mode: 'plain', caller: 'Agent' },
] as const)('$outcome the guest’s selected Document edition in $mode from $caller', async ({ mode, caller }) => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-document-review-${randomUUID()}`);
  await mkdir(workspaceDir, { recursive: true });
  const shared = await shareComputer('review-json', workspaceDir, { mode });
  const { owner, guest, machine, agent, fixture } = shared;
  const ownerId = accountIdOf(owner);
  const guestId = accountIdOf(guest);
  expect(guestId).not.toBe(ownerId);
  const principal = { kind: 'account', accountId: guestId } as const;
  await setUsername(fixture.server.baseUrl, owner.auth.token, 'document_review_owner');
  await setUsername(fixture.server.baseUrl, guest.auth.token, 'document_review_guest');
  await addFriend(fixture.server.baseUrl, owner.auth.token, guestId);
  await addFriend(fixture.server.baseUrl, guest.auth.token, ownerId);

  const save = async (author: Person, name: string, selectHead: boolean) => {
    const header = { v: 1, kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: `Release notes from ${name}` };
    const first = `The ${name} edition says the switch is manual.`;
    const second = `The ${name} edition says the switch is automatic.`;
    const body = (markdown: string, updatedAtMs: number) => JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs });
    const { artifactId, revision } = ArtifactActionOutputSchemasV1['artifact.create'].parse(
      await accept(author, 'artifact.create', { header, body: body(first, 1) }),
    );
    const { revision: head } = ArtifactActionOutputSchemasV1['artifact.update'].parse(
      await accept(author, 'artifact.update', { artifactId, header, expectedRevision: revision, body: body(second, 2) }),
    );
    return {
      selected: selectHead ? second : first,
      other: selectHead ? first : second,
      body: selectHead ? body(second, 2) : body(first, 1),
      subject: { kind: 'document', artifactId, bodyVersion: (selectHead ? head : revision).bodyVersion } as const,
    };
  };
  const hostDocument = await save(owner, 'host', false);
  const guestDocument = await save(guest, 'guest', true);
  const { machineId } = machine.target;
  const access = MachineAccessGrantsListResponseV1Schema.parse(await accept(guest, 'machines.access.grants.list', {
    ...machine.target, includeAccessClass: true,
  }));
  expect(access.access).toMatchObject({
    custodian: { accountId: ownerId }, resourceMode: mode, accessState: 'ready', effectiveAccessClass: 'full',
  });
  const modelSelection = mode === 'plain' ? await (async () => {
    const connectionId = ProviderConnectionIdSchema.parse('pc_guest_document_review');
    const { secretRef } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(
      await accept(guest, 'secrets.create', { name: 'Guest Provider key', kind: 'apiKey', value: randomUUID() }),
    );
    const modelId = 'guest-document-review-model';
    expect(await accept(guest, 'providers.connections.create_custom', {
      action: 'createCustom', connectionId, savedSecretId: secretRef, enable: true, manualModels: [{ id: modelId }],
      // The manual catalog and stand-in Agent never call this address.
      template: normalizeCustomProviderTemplateV1({
        name: 'Guest Provider', protocol: 'anthropic', baseUrl: 'https://1.1.1.1', catalog: 'manual', credentialStyle: 'bearer',
      }),
    })).toMatchObject({ status: 'success' });
    expect(await accept(guest, 'providers.connections.enabled.set', {
      action: 'setEnabled', scope: 'machine', enabled: true, connectionId, machineId,
    })).toMatchObject({ status: 'success' });
    return { v: 2, updatedAt: Date.now(), ref: {
      source: 'account_provider_connection', agentTargetKey: buildBackendTargetKeyV2(agentTarget), providerConnectionId: connectionId, modelId,
    } } as const;
  })() : undefined;
  const reviewers = [{ kind: 'engine' as const, engineId: 'claude', runnerAgentTarget: agentTarget,
    ...(modelSelection ? { modelSelection: {
      agentTargetKey: modelSelection.ref.agentTargetKey,
      providerConnectionId: modelSelection.ref.providerConnectionId,
      modelId: modelSelection.ref.modelId,
    } } : { connectedServices: shared.connectedServices }),
  }];
  const options = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspaceDir } } } as const;
  const runAsGuest = <Result>(run: (execute: Execute) => Promise<Result>) =>
    guest.withPersonActionClient(run, { surface: 'coreAction', confirmation: 'direct' });
  // The encrypted requester opens the edition on their own computer and sends the admitted start to the shared one.
  const usesOwnSource = caller === 'Agent' && mode === 'e2ee';
  const sourceAgent = usesOwnSource ? await createIsolatedFakeClaudeControlShim({
    testDir: join(shared.testDir, 'source-agent'), captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text',
  }) : agent;
  const sourceMachine = usesOwnSource
    ? await fixture.enrollDaemon(guest, { workspaceDir, env: { HAPPIER_CLAUDE_PATH: sourceAgent.executablePath } })
    : machine;
  const agentSessionId = caller === 'Agent'
    ? await runAsGuest(execute => guestCalls(execute, { ...shared, machine: sourceMachine }).start({
      creationKey: randomUUID(), permissionMode: 'yolo', ...(modelSelection ? { modelSelection } : {}),
    }, true))
    : undefined;
  onTestFailed(() => {
    console.info('Document Review Home requests', fixture.requestProxy?.entries()
      .filter(({ path }) => /^\/v1\/(artifacts|reviews|actions)(?:\/|$)/u.test(path))
      .map(({ method, path, statusCode }) => ({ method, path: path.split('?')[0], statusCode })).slice(-30));
  });
  const start = async (execute: Execute, subject: typeof hostDocument.subject) => {
    const input = {
      target: { kind: 'detached' }, cwd: workspaceDir, scope: 'document', subject, reviewers,
      instructions: 'Review the clarity of the release notes.', ...(agentSessionId ? { machineId } : {}),
    };
    if (!agentSessionId) return execute('review.start', input, options);
    const requestId = randomUUID();
    const sent = SessionMessageSendResultV1Schema.parse(await guestCalls(execute, shared).act('session.message.send', {
      sessionId: agentSessionId, reply: 'none',
      message: `SESSION_MCP_ACTION_JSON:${JSON.stringify({ requestId, actionId: 'review.start', input })}`,
    }));
    expect(['accepted', 'alreadyAccepted'], JSON.stringify(sent)).toContain(sent.status);
    await waitForFakeClaudeUserText(sourceAgent.logPath, prompt => prompt.includes(requestId), { timeoutMs: 65_000 });
    let outcome: unknown;
    await waitFor(async () => {
      const match = (await readFakeClaudeLogEvents(sourceAgent.logPath)).find(event =>
        event.type === 'session_mcp_action_result' && event.requestId === requestId);
      outcome = match?.result;
      return match !== undefined;
    }, { timeoutMs: 120_000, intervalMs: 1_000, context: 'the guest Agent receives its Review start result' });
    return ActionExecuteResultSchema.parse(outcome);
  };
  const readPrompts = async () => (await readFakeClaudeLogEvents(agent.logPath).catch((error: Error) => {
    if (error.message.includes('ENOENT')) return [];
    throw error;
  })).flatMap(event => event.type === 'sdk_stdin' ? [String(event.userText)] : []);
  const refusesHost = async () => {
    const promptsBefore = (await readPrompts()).filter(prompt => prompt.includes(hostDocument.selected));
    const refused = await runAsGuest(execute => start(execute, hostDocument.subject));
    expect(refused, JSON.stringify(refused)).toMatchObject({ ok: false, errorCode: 'not_found' });
    expect((await readPrompts()).filter(prompt => prompt.includes(hostDocument.selected))).toEqual(promptsBefore);
  };
  const reviewsSelectedEdition = (document: typeof guestDocument) => runAsGuest(async execute => {
    const { artifactId, bodyVersion } = document.subject;
    expect(await execute('artifact.get', { artifactId, revision: { bodyVersion } }))
      .toMatchObject({ ok: true, result: { artifact: { body: document.body } } });
    const started = await start(execute, document.subject);
    if (!started.ok) throw new Error(`Authorized Document Review refused: ${JSON.stringify(started)}`);
    const review = readReviewStartActionResultV1(started.result, { reviewers });
    if (review.kind !== 'native' || review.runs.length !== 1 || !review.reviewRound) {
      throw new Error(`Edition Review did not admit its Run: ${JSON.stringify(review)}`);
    }
    const [run] = review.runs;
    const waited = await execute('execution.run.wait', {
      runId: run!.runId, condition: 'terminal', timeoutSeconds: 30,
    }, options);
    expect(waited, JSON.stringify(waited)).toMatchObject({ ok: true, result: { status: 'succeeded' } });
    const prompts = await readPrompts();
    expect(prompts.some(prompt => prompt.includes(document.selected))).toBe(true);
    expect(prompts.some(prompt => prompt.includes(document.other))).toBe(false);
  });

  if (caller === 'Agent') {
    // A Session-origin start on somebody else's computer has no admission: the guest's Agent reads the refusal, no reviewer starts.
    const started = await runAsGuest(execute => start(execute, guestDocument.subject));
    if (mode === 'e2ee') {
      expect(started, JSON.stringify(started)).toMatchObject({ ok: false, errorCode: 'pq_account_foreign_machine' });
    } else {
      if (!started.ok) throw new Error(`Plain Review start returned no Review: ${JSON.stringify(started)}`);
      expect(readReviewStartActionResultV1(started.result, { reviewers }), JSON.stringify(started)).toMatchObject({
        kind: 'native', runs: [],
        startRefusal: { ok: false, errorCode: 'execution_run_target_unavailable', details: { reason: 'local_account_admission_unavailable' } },
      });
    }
    expect((await readPrompts()).filter(prompt => prompt.includes(guestDocument.selected))).toEqual([]);
    return;
  }

  await reviewsSelectedEdition(guestDocument);
  await refusesHost();
  const artifactId = hostDocument.subject.artifactId;
  expect(await owner.executeReviewed('artifact.access.grants.set', { artifactId, principal, accessLevel: 'view' }))
    .toMatchObject({ ok: true });
  await reviewsSelectedEdition(hostDocument);
  expect(await owner.executeReviewed('artifact.access.grants.remove', { artifactId, principal })).toMatchObject({ ok: true });
  await refusesHost();
}, 480_000);

it.each(['e2ee', 'plain'] as const)('starts a detached Review with the guest’s Saved Secret Preset (%s)', async mode => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-detached-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');

  const shared = await shareComputer('review-json', workspaceDir, { mode });
  const { owner, guest, machine, connectedServices } = shared;
  const guestSignInId = connectedServices.bindingsByServiceId[buildQualifiedPluginContributionKey(SERVICE)]?.profileId;
  expect(accountIdOf(guest)).not.toBe(accountIdOf(owner));
  const secretName = 'SHOP_TOKEN';
  const savePreset = (person: Person, name: string, value: string, compatibilityByTargetKey: Record<string, boolean>) =>
    person.withPersonActionClient(async execute => {
      const { act } = guestCalls(execute, shared);
      const profile = LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: randomUUID(), name,
        preferredAgentTargetKey: buildBackendTargetKeyV2(agentTarget), createdAt: Date.now(), updatedAt: Date.now(),
        compatibilityByTargetKey, envVarRequirements: [{ name: secretName, kind: 'secret', required: true }],
        ...(person === guest && guestSignInId ? { connectedAccounts: [{
          purpose: { consumer: agentTarget.identity, purpose: 'model_upstream_api_key' },
          choice: { account: 'personal', target: { kind: 'account', account: { service: SERVICE, accountId: guestSignInId } } },
        }] } : {}),
      });
      const created = await act('launch_profiles.create', { profile, expectedRevision: 'absent' });
      if (!created || typeof created !== 'object' || !('revision' in created) || typeof created.revision !== 'number') {
        throw new Error('Preset creation omitted its revision');
      }
      const resourceId = randomUUID();
      await act('secrets.shared.create', await prepareSavedSecretResourceCreateForOperation({
        credentials: person.credentials, accountId: accountIdOf(person), accountMode: mode,
        resourceId, displayName: name, kind: 'token', value, serverHttpBaseUrl: shared.fixture.server.baseUrl,
      }));
      expect(await act('launch_profiles.save', { id: profile.id, expectedRevision: created.revision, profile,
        secretBindings: { [secretName]: formatSharedSavedSecretRefV1(resourceId) } })).toMatchObject({ status: 'updated' });
      return { kind: 'preset', presetId: profile.id, presetName: profile.name } as const;
    });
  const ownerSecret = randomUUID();
  const guestSecret = randomUUID();
  const ownerPreset = await savePreset(owner, 'Owner’s reviewer', ownerSecret, {});
  // The App's fresh Preset already lists other Agents when the person chooses the reviewer.
  const guestPreset = await savePreset(guest, 'Guest’s reviewer', guestSecret, Object.fromEntries(
    ['codex', 'gemini'].map(backendId => [buildBackendTargetKeyV2({ kind: 'backend', backendId, sourceKind: 'built_in' }), true]),
  ));
  const placement = { executionTarget: machine.target, directory: { kind: 'path', path: workspaceDir } } as const;
  const start = (person: Person, instructions: string, preset?: Awaited<ReturnType<typeof savePreset>>) =>
    person.withPersonActionClient(async execute => {
      const result = await execute('review.start', {
        target: { kind: 'detached' }, cwd: workspaceDir, instructions, changeType: 'uncommitted', reviewCommentAuthorIntent: 'open',
        reviewers: [preset ? { kind: 'agent', choice: preset, placement } : {
          kind: 'model', launch: { ...placement, agentTarget, ...(guestSignInId ? { connectedServices } : {}) },
        }],
      }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } });
      if (!result.ok) throw new Error(`Start review refused (${instructions}): ${result.errorCode} ${JSON.stringify(result.details)}`);
      const started = readReviewWorkflowStartActionResultV1(result);
      if (!started?.reviewRound) throw new Error(`Start review omitted the detached Workflow (${instructions})`);
      const { act } = guestCalls(execute, shared);
      const { runId } = started.workflow;
      const waited = WorkflowRunWaitResultV1Schema.parse(await act('workflow.run.wait', {
        runId, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
      }));
      if (waited.run.state !== 'succeeded') {
        const listed = WorkflowInvocationListResultV1Schema.parse(await act('workflow.run.invocations.list', {
          runId, includeContent: true,
        }));
        const outcomes = listed.invocationDetails?.map(({ progress }) => ({
          block: progress.invocationPath.blockId, reason: progress.reason?.code,
          action: progress.execution?.kind === 'action' ? progress.execution.actionId : undefined,
        }));
        throw new Error(`${instructions} ${waited.run.state}: ${JSON.stringify(outcomes)}`);
      }
      expect(waited.run).toMatchObject({ id: runId, ownerAccountId: accountIdOf(person) });
      const { reviewId } = started.reviewRound;
      const comments = ReviewCommentListResponseV1Schema.parse(await act('reviews.comments.list', { reviewId }));
      const finding = comments.items.find(item => item.findingId && typeof item.body === 'string'
        && item.body.includes('Fake finding summary'));
      if (!finding) throw new Error('The reviewer’s finding was missing from the Review owner’s record');
      return { reviewId, commentId: finding.id };
    }, { confirmation: 'direct' });

  const otherReview = await start(owner, 'Review with the owner Preset.', ownerPreset);
  await guest.withPersonActionClient(async execute => {
    const result = await execute('reviews.comments.get', otherReview);
    expect(result).toMatchObject({ ok: false });
  }, { confirmation: 'direct' });
  await expect.soft(start(guest, 'Review with the guest Preset.', guestPreset), 'guest Preset').resolves.toBeDefined();
  await expect.soft(start(guest, 'Review without a Preset.'), 'guest without a Preset').resolves.toBeDefined();
  expect(await filesContaining(machine.homeDir, [ownerSecret, guestSecret])).toEqual([]);
}, 480_000);

it.each([
  { kind: 'Review', audience: 'personal', mode: 'e2ee' },
  { kind: 'Run', audience: 'personal', mode: 'e2ee' },
  { kind: 'Run', audience: 'Team', mode: 'e2ee' },
  { kind: 'Review', audience: 'personal', mode: 'plain' },
  { kind: 'Run', audience: 'personal', mode: 'plain' },
  { kind: 'Run', audience: 'Team', mode: 'plain' },
] as const)('runs a detached CLI $kind with the same $audience direct model lent to the $mode guest’s Session', async ({ kind, audience, mode }) => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir('guest-direct-model-review');
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');

  const shared = await shareComputer('review-json', workspaceDir, {
    ...(mode === 'plain' ? { mode } : { approveInstallationWithRecoveryKey: true }), providers: true, directModelLoan: true,
  });
  const { fixture, owner, guest, machine, agent, sharedTeamId } = shared;
  const teamId = audience === 'Team' ? sharedTeamId : null;
  if (teamId === undefined) throw new Error('Missing fixture Team');
  onTestFailed(() => printReviewWorkflowDiagnostics(shared));
  const ownerId = accountIdOf(owner);
  const guestId = accountIdOf(guest);
  const { baseUrl } = fixture.server;
  const { machineId } = machine.target;
  const ownerActions = await owner.actionsFromEnrolledCli(machine);
  const ownerAction = async (actionId: ActionId, input: unknown) => {
    const result = await ownerActions.executeReviewed(actionId, input, { presentUserConfirmation: { actionId } });
    if (!result.ok) throw new Error(`${actionId}: ${result.errorCode}`);
    return result.result;
  };
  await setUsername(baseUrl, owner.auth.token, 'direct_model_review_lender');
  await setUsername(baseUrl, guest.auth.token, 'direct_model_review_guest');
  await addFriend(baseUrl, owner.auth.token, guestId);
  await addFriend(baseUrl, guest.auth.token, ownerId);
  const connectionId = ProviderConnectionIdSchema.parse('pc_direct_model_review');
  const modelId = 'claude-opus-5-5';
  const { secretId } = PERSONAL_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.create'].parse(await ownerAction('secrets.create', {
    name: 'Lender Provider key', kind: 'apiKey', value: randomUUID(),
  }));
  const template = normalizeCustomProviderTemplateV1({
    name: 'Lender Provider', protocol: 'anthropic', baseUrl: 'http://127.0.0.1:19091/v1', catalog: 'manual', credentialStyle: 'bearer',
  });
  expect(await ownerAction('providers.connections.create_custom', {
    action: 'createCustom', connectionId, savedSecretId: secretId, enable: true, machineId, template,
    manualModels: [{ id: modelId }],
  })).toMatchObject({ status: 'success' });
  expect(await ownerAction('providers.connections.enabled.set', {
    action: 'setEnabled', scope: 'machine', enabled: true, connectionId, machineId,
  })).toMatchObject({ status: 'success' });
  const described = DaemonProviderConnectionsDescribeResponseV1Schema.parse(await ownerAction('providers.connections.describe', {
    connectionId, machineId,
  }));
  if (described.status !== 'success') throw new Error(`Provider description refused: ${described.error.code}`);
  const offer = described.connections.find(connection => connection.connectionId === connectionId)?.teamCredentialSourceOffer;
  if (!offer) throw new Error('Lender has no source offer');
  const resourceId = randomUUID();
  const resource = TeamCredentialResourceSummaryV1Schema.parse(await ownerAction('teams.credentials.create', {
    teamId, resourceId, displayName: teamId ? 'Team model loan' : await prepareCliPrivateLabel({
      endpoint: owner.serverHttpBaseUrl, token: owner.auth.token, accountId: ownerId, accountMode: owner.accountEncryptionMode,
      owner: { kind: 'account_audience', resourceId, accountIds: [guestId] },
      readXWingPublicKey: () => readOwnAccountXWingPublicKey(owner.credentials),
      recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
      binding: teamCredentialDisplayNamePrivateLabelBindingV1(resourceId), value: 'Model lent for Review',
    }),
    source: { v: 1, kind: 'provider_connection', connectionId, connectionSecurityFingerprint: offer.connectionSecurityFingerprint,
      credentialSlotId: offer.credentialSlotId },
    deliveryPolicy: { preferredAllowedModes: ['direct'] }, brokerPlacement: null, sessionUsePolicy: 'personal_allowed',
    requestPolicy: null, allMembersAllowedRoutes: teamId ? ['direct'] : null, groupGrants: [], memberGrants: [], usageLimits: [],
    ...(teamId ? {} : { accountGrants: [{ accountId: guestId, allowedRoutes: ['direct'] }] }),
  }));
  const agentTargetKey = buildBackendTargetKeyV2(agentTarget);
  const application = { kind: 'custom_direct', agentTargetKey, protocol: 'anthropic' } satisfies TeamCredentialProviderApplicationQueryV1;
  const discovery = {
    ...(teamId ? { teamId, resourceId } : { teamIds: [], includeAccountShares: true, resourceIds: [resourceId] }), executionMachineId: machineId, application,
  };
  const selection = await guest.withPersonActionClient(async execute => {
    const { act, start } = guestCalls(execute, shared);
    let selected: z.infer<typeof TeamCredentialResourceDiscoveryPageV1Schema>['resources'][number]['providerModels'][number] | undefined;
    await waitFor(async () => {
      const offers = (teamId ? TeamCredentialResourceEntitledPageV1Schema : TeamCredentialResourceDiscoveryPageV1Schema)
        .parse(await act('teams.credentials.entitled.list', discovery));
      const offered = offers.resources[0];
      selected = offered?.providerModels.find(row =>
        row.selection.modelId === modelId && row.selection.deliveryMode === 'direct' && row.availability === 'available');
      if (!selected) {
        throw new Error(`Offer readiness: ${offered?.readiness.kind ?? 'absent'}, material: ${offered?.directMaterialState ?? 'absent'}, models: ${offered?.providerModels.map(row => row.availability).join(',') ?? 'absent'}`);
      }
      return true;
    }, { context: 'the guest receives the exact direct model', timeoutMs: 60_000 });
    if (!selected) throw new Error('Missing guest direct model offer');
    expect(selected.selection).toMatchObject({ resourceId, teamId, expectedResourceRevision: resource.revision });
    const { kind: _kind, ...offerRef } = selected.selection;
    const modelSelection = { v: 2, updatedAt: Date.now(), ref: { source: 'team_resource', ...offerRef } } as const;
    await start({
      ...(teamId ? { primaryTeamId: teamId } : {}),
      connectedServices: { v: 2, bindingsByServiceId: {} }, modelSelection,
      teamCredentialBindings: [sessionModelSelectionV2TeamBindingIntent(modelSelection, {
        application: selected.application, executionMachineId: machineId,
      })],
    });
    return selected.selection;
  }, { confirmation: 'direct' });

  if (teamId === null) {
    expect(TeamCredentialResourceDiscoveryPageV1Schema.parse(
      await ownerAction('teams.credentials.entitled.list', discovery),
    ).resources).toEqual([]);
  }

  const guestCli = await guest.actionsFromAccountCli();
  const instructions = 'Use the directly lent model to describe the change.';
  const placement = { executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspaceDir } } } as const;
  const startRun = async () => {
    if (kind === 'Run') {
      const started = await guestCli.executeReviewed('execution.run.start', {
        sessionId: null, cwd: workspaceDir, backendTarget: agentTarget, intent: 'agent', instructions,
        permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
        teamCredentialModel: selection,
      }, { ...placement, presentUserConfirmation: { actionId: 'execution.run.start' } });
      if (!started.ok) throw new Error(`Detached Run admission: ${JSON.stringify(started)}`);
      const { ExecutionRunStartResponseSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
      return ExecutionRunStartResponseSchema.parse(started.result).runId;
    }
    const reviewers = [{ kind: 'engine' as const, engineId: 'claude', teamCredentialModel: selection }];
    const admitted = await guestCli.executeReviewed('review.start', {
      target: { kind: 'detached' }, cwd: workspaceDir, instructions, reviewers,
    }, { externalActionTarget: { kind: 'machine', machineId }, presentUserConfirmation: { actionId: 'review.start' } });
    if (!admitted.ok) throw new Error(`Detached Review admission: ${JSON.stringify(admitted)}`);
    const result = readReviewStartActionResultV1(admitted.result, { reviewers });
    if (result.kind !== 'native' || result.runs.length !== 1) throw new Error('Detached Review did not admit its Run');
    return result.runs[0].runId;
  };
  const runId = await startRun();
  const waited = await guestCli.execute('execution.run.wait', {
    runId, condition: 'terminal', timeoutSeconds: 30,
  }, { executionRunTargetMachineId: machineId });
  expect(waited, JSON.stringify(waited)).toMatchObject({ ok: true, result: { ok: true, status: 'succeeded' } });
  await waitForFakeClaudeUserText(agent.logPath, text => text.includes(instructions));
  expect((await readFakeClaudeLogEvents(agent.logPath)).some(event =>
    event.type === 'invocation' && event.mode === 'sdk' && Array.isArray(event.argv) && event.argv.includes(modelId))).toBe(true);
}, 480_000);

it.each(['plain', 'e2ee'] as const)('settles a %s guest CLI Review on a Restricted computer', async mode => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`guest-cli-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');

  // An encrypted guest's records are sealed to the computer, which its owner signed for that.
  const shared = await shareComputer('review-json', workspaceDir, { mode, ...(mode === 'e2ee' ? { approveInstallationWithRecoveryKey: true } : {}) });
  const { fixture, owner, guest, machine, testDir } = shared;
  const connectedServices = mode === 'plain'
    ? await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, undefined, mode) : shared.connectedServices;
  await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  });
  const cli = await guest.actionsFromAccountCli();
  const cliHomeDir = join(testDir, 'guest-review-cli');
  const paired = await enrollProjectDaemonHome({
    account: guest, homeDir: cliHomeDir, testDir: join(testDir, 'guest-review-login'),
    serverUrl: fixture.actionServerApiUrl, serverId: fixture.serverId, sourceOptions: fixture.sourceOptions,
  });
  const env = { ...process.env, NODE_OPTIONS: fixture.sourceOptions, CI: '0',
    HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1', HAPPIER_VARIANT: 'dev', HAPPIER_HOME_DIR: cliHomeDir,
    HAPPIER_SERVER_URL: fixture.actionServerApiUrl, HAPPIER_WEBAPP_URL: fixture.server.baseUrl,
    HAPPIER_DISABLE_CAFFEINATE: '1', HAPPIER_SESSION_AUTOSTART_DAEMON: '0' };
  const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
  if (launch.cleanup) onTestFinished(launch.cleanup);
  const { spawn } = await import('@homebridge/node-pty-prebuilt-multiarch');
  /** The guest types the command in a terminal and answers y to each question it asks. */
  const review = async (extra: readonly string[] = []) => {
    const args = ['actions', 'invoke', 'review.start', '--json', '--server-id', paired.serverId,
      '--machine-id', machine.target.machineId, '--project-directory', workspaceDir, '--input-json', JSON.stringify({
        target: { kind: 'detached' }, cwd: workspaceDir, changeType: 'uncommitted',
        instructions: 'Review these changes.', reviewCommentAuthorIntent: 'open',
        reviewers: [{ kind: 'model', launch: { executionTarget: machine.target,
          directory: { kind: 'path', path: workspaceDir }, agentTarget, connectedServices } }],
      }), ...extra];
    const terminal = spawn(launch.command, [...launch.args, ...args], {
      cwd: testDir, name: 'xterm-256color', cols: 120, rows: 40,
      env: Object.fromEntries(Object.entries({ ...env, ...launch.env, HAPPIER_HOME_DIR: cliHomeDir, PWD: testDir })
        .filter((entry): entry is [string, string] => entry[1] !== undefined)),
    });
    let screen = '';
    let exitCode: number | undefined;
    let answered = 0;
    terminal.onData(chunk => {
      screen += chunk;
      const questions = (screen.match(/\[y\/N\]/g) ?? []).length;
      if (questions > answered) {
        answered = questions;
        terminal.write('y\r');
      }
    });
    terminal.onExit(event => { exitCode = event.exitCode; });
    try {
      await waitFor(() => exitCode !== undefined, { timeoutMs: 240_000, context: 'the Review command ends' });
    } finally {
      if (exitCode === undefined) terminal.kill();
    }
    const envelope = screen.split(/\r?\n/).flatMap(line => {
      try { return [JSON.parse(line)]; } catch { return []; }
    }).findLast(row => typeof row?.ok === 'boolean');
    if (!envelope?.ok) throw new Error(`Start Review refused (exit ${exitCode}, answered ${answered}): ${
      JSON.stringify({ code: envelope?.error?.code, message: envelope?.error?.message, cause: envelope?.error?.failureCause })}`);
    // Whose computer it is, and what it receives, stands on the screen in either case.
    expect(screen).toContain(`a sign-in limited to this Run on Machine ${machine.target.machineId}, operated by `);
    const started = readReviewWorkflowStartActionResultV1({ ok: true, result: envelope.data });
    if (!started?.reviewRound) throw new Error('Review did not return its Workflow and Review record');
    return { workflow: started.workflow, reviewRound: started.reviewRound, answered };
  };
  const started = await review();
  expect(started.answered).toBe(1);
  const { runId } = started.workflow;
  const { reviewId } = started.reviewRound;
  const waited = await cli.execute('workflow.run.wait', {
    runId, conditions: ['terminal', 'attention', 'paused'], timeoutSeconds: 120,
  });
  expect(waited, JSON.stringify(waited)).toMatchObject({
    ok: true, result: { run: { id: runId, ownerAccountId: accountIdOf(guest), state: 'succeeded' } },
  });
  const comments = await cli.execute('reviews.comments.list', { reviewId });
  if (!comments.ok) throw new Error(`Read Review comments refused: ${JSON.stringify(comments)}`);
  expect(ReviewCommentListResponseV1Schema.parse(comments.result).items).toContainEqual(
    expect.objectContaining({ findingId: expect.any(String), body: expect.stringContaining('Fake finding summary') }),
  );
  expect(await cli.execute('review.get', { reviewId, includeHeaderArtifact: true })).toMatchObject({
    ok: true, result: { review: { reviewId, currentRoundOrdinal: 1, state: 'completed' } },
  });
  expect(await owner.executeAsPerson('review.get', { reviewId })).toMatchObject({ ok: false });
  // --yes answers for a second Review, and stopping it ends its Workflow.
  const second = await review(['--yes']);
  expect(second.answered).toBe(0);
  const secondRunId = second.workflow.runId;
  const opened = await cli.execute('workflow.run.get', { runId: secondRunId });
  if (!opened.ok) throw new Error(`Open second Review Run refused: ${opened.errorCode}`);
  const { run: current } = WorkflowRunGetResultV1Schema.parse(opened.result);
  const stopped = await cli.execute('workflow.run.cancel', { runId: secondRunId, expectedRevision: current.revision });
  expect(stopped, JSON.stringify(stopped)).toMatchObject({ ok: true });
  expect(await cli.execute('workflow.run.wait', {
    runId: second.workflow.runId, conditions: ['terminal'], timeoutSeconds: 120,
  })).toMatchObject({ ok: true, result: { run: { id: second.workflow.runId, state: 'cancelled' } } });
}, 900_000);

it('continues a detached Review for a plain Restricted guest', async () => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`plain-guest-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');
  const shared = await shareComputer('review-json', workspaceDir, { mode: 'plain' });
  const { fixture, owner, guest, machine, agent } = shared;
  const connectedServices = await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, undefined, 'plain');
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
  const reviewers = [{ kind: 'engine' as const, engineId: 'claude', connectedServices }];
  const machineId = machine.target.machineId;
  const machineContext = { executionRunTargetMachineId: machineId };
  const options = { surface: 'coreAction', confirmation: 'direct' } as const;
  const { readReviewRunActionPayload } = await import('@happier-dev/protocol/actions/executor/executionRuns');
  await guest.withPersonActionClient(async execute => {
    const receipt = await execute('review.start', {
      target: { kind: 'detached' }, cwd: workspaceDir,
      reviewers, instructions: 'Review the changed line.', changeType: 'uncommitted', reviewCommentAuthorIntent: 'open',
    }, { ...machineContext, externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: workspaceDir } } });
    if (!receipt.ok) throw new Error('Review Start refused: ' + receipt.errorCode);
    const reviewed = readReviewStartActionResultV1(receipt.result, { reviewers });
    if (reviewed.kind !== 'native' || !reviewed.reviewRound || !reviewed.runs[0]) {
      const refusal = reviewed.kind === 'native' && (reviewed.startRefusal?.errorCode ?? reviewed.failed[0]?.errorCode);
      throw new Error('Review Start omitted the reviewer: ' + (refusal || reviewed.kind));
    }
    const { runId } = reviewed.runs[0];
    const { reviewId } = reviewed.reviewRound;
    const completed = await execute('execution.run.wait', { runId, condition: 'terminal', timeoutSeconds: 120 }, machineContext);
    expect(completed).toMatchObject({ ok: true, result: { status: 'succeeded' } });
    const stored = await execute('reviews.comments.list', { reviewId });
    if (!stored.ok) throw new Error('Reading the Review refused: ' + stored.errorCode);
    const finding = ReviewCommentListResponseV1Schema.parse(stored.result).items.find(comment => comment.findingId);
    if (!finding?.findingId) throw new Error('The reviewer did not save its finding');
    const question = 'Why does this finding matter?';
    const sent = await execute('execution.run.action', {
      sessionId: null, runId, actionId: 'review.follow_up',
      input: { findingIds: [finding.findingId], continuedReviewId: reviewId, messageMarkdown: question },
    }, machineContext);
    const answer = sent.ok ? readReviewRunActionPayload(sent.result) : sent;
    if (!answer || typeof answer !== 'object' || !('runId' in answer) || typeof answer.runId !== 'string') {
      const code = answer && typeof answer === 'object' && 'errorCode' in answer ? answer.errorCode : 'no answer Run';
      throw new Error('Question refused: ' + String(code));
    }
    await waitForFakeClaudeUserText(agent.logPath, text => text.includes(question));
    expect(await execute('execution.run.wait', {
      runId: answer.runId, condition: 'terminal', timeoutSeconds: 120,
    }, machineContext)).toMatchObject({ ok: true, result: { status: 'succeeded' } });
    const current = await execute('execution.run.get', { runId: answer.runId, includeStructured: true }, machineContext);
    if (!current.ok) throw new Error('Reading the answer refused: ' + current.errorCode);
    expect(ExecutionRunGetResponseSchema.parse(current.result)).toMatchObject({
      run: { status: 'succeeded' },
      structuredMeta: { kind: 'review_follow_up.v1', payload: {
        parentRunRef: { runId }, findingIds: [finding.findingId], requestMarkdown: question,
        answerMarkdown: 'The finding explains the consequence of the changed line.',
      } },
    });
    const newRoundOperand = { runId, target: { kind: 'detached' }, continuedReviewId: reviewId } as const;
    const differentReview = await execute('review.new_round', {
      ...newRoundOperand, continuedReviewId: randomUUID(),
    }, machineContext);
    expect(differentReview).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    const next = await execute('review.new_round', newRoundOperand, machineContext);
    if (!next.ok) throw new Error('New round refused: ' + JSON.stringify({
      code: next.errorCode, message: next.error, cause: next.failureCause,
    }));
    const round = ReviewNativeNewRoundResultV1Schema.parse(next.result);
    expect(round.reviewRound).toEqual({ reviewId, roundOrdinal: 2 });
    expect(round.runId).not.toBe(runId);
    expect(await execute('execution.run.wait', {
      runId: round.runId, condition: 'terminal', timeoutSeconds: 120,
    }, machineContext)).toMatchObject({ ok: true, result: { status: 'succeeded' } });
  }, options);
}, 480_000);

it('continues a Restricted encrypted guest Review from the App after the Session reopens', async () => {
  const workspaceDir = createRunDirs({ runLabel: 'core' }).testDir(`reopened-guest-review-${randomUUID()}`);
  await initGitRepo({ repoDir: workspaceDir });
  await writeFile(join(workspaceDir, 'README.md'), 'Committed line\n');
  execGit(workspaceDir, ['add', 'README.md']);
  execGit(workspaceDir, ['commit', '-m', 'Create the Review baseline']);
  await writeFile(join(workspaceDir, 'README.md'), 'Changed line\n');
  const shared = await shareComputer('review-json', workspaceDir, {
    mode: 'e2ee', approveInstallationWithRecoveryKey: true, captureReviewSignIn: true,
  });
  const { fixture, owner, guest, machine, agent } = shared;
  onTestFailed(async () => {
    await printReviewWorkflowDiagnostics(shared).catch(error => console.warn('Review diagnostics unavailable', String(error)));
    console.info('Reopened Review Home requests', fixture.requestProxy?.entries()
      .filter(({ path }) => /^\/v1\/(artifacts|reviews)(?:\/|$)/u.test(path))
      .map(({ method, path, statusCode }) => ({ method, path: path.split('?')[0], statusCode })).slice(-30));
  });
  const chosenKey = `sk-ant-synthetic-${randomUUID()}`;
  const decoyKey = `sk-ant-synthetic-${randomUUID()}`;
  const connectedServices = await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, chosenKey);
  const decoy = await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, decoyKey);
  const credentialPath = (bindings: typeof connectedServices) => {
    const ref = { service: SERVICE, accountId: Object.values(bindings.bindingsByServiceId)[0].profileId };
    return '/v4/connect/qualified/credential?ref=' + encodeURIComponent(
      encodeQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountRefSchema, ref));
  };
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted',
    principal: { kind: 'account', accountId: accountIdOf(guest) },
  })).toMatchObject({ kind: 'saved' });
  const reviewers = [{ kind: 'engine' as const, engineId: 'claude', connectedServices }];
  const machineId = machine.target.machineId;
  const machineContext = { executionRunTargetMachineId: machineId };
  const options = { surface: 'coreAction', confirmation: 'direct' } as const;
  const { readReviewRunActionPayload } = await import('@happier-dev/protocol/actions/executor/executionRuns');
  const { sessionId, runId, reviewId, findingId } = await guest.withPersonActionClient(async execute => {
    const { start } = guestCalls(execute, { ...shared, connectedServices });
    const sessionId = await start({ creationKey: randomUUID() }, true);
    const receipt = await execute('review.start', {
      sessionId, reviewers, instructions: 'Review the changed line.', changeType: 'uncommitted', reviewCommentAuthorIntent: 'open',
    });
    if (!receipt.ok) throw new Error('Review Start refused: ' + receipt.errorCode);
    const reviewed = readReviewStartActionResultV1(receipt.result, { reviewers });
    if (reviewed.kind !== 'native' || !reviewed.reviewRound || !reviewed.runs[0]) {
      const refusal = reviewed.kind === 'native' && (reviewed.startRefusal?.errorCode ?? reviewed.failed[0]?.errorCode);
      throw new Error('Review Start omitted the reviewer: ' + (refusal || reviewed.kind));
    }
    const { runId } = reviewed.runs[0];
    const { reviewId } = reviewed.reviewRound;
    const completed = await execute('execution.run.wait', { sessionId, runId, condition: 'terminal', timeoutSeconds: 120 }, machineContext);
    expect(completed).toMatchObject({ ok: true, result: { status: 'succeeded' } });
    const stored = await execute('reviews.comments.list', { reviewId });
    if (!stored.ok) throw new Error('Reading the Review refused: ' + stored.errorCode);
    const finding = ReviewCommentListResponseV1Schema.parse(stored.result).items.find(comment => comment.findingId);
    if (!finding?.findingId) throw new Error('The reviewer did not save its finding');
    const heldSignIns = await readdir(join(machine.homeDir, 'requester-session-credentials'), { recursive: true }).catch(() => []);
    expect(heldSignIns.some(path => path.endsWith('session-' + encodeURIComponent(sessionId) + '.json'))).toBe(false);
    let state: { lifecycle?: string; checkpoint: string | null; error: string | null; runClass: string; retention: string } | undefined;
    await waitFor(async () => {
      const current = await execute('execution.run.get', { sessionId, runId }, machineContext);
      if (!current.ok) throw new Error('Review status refused: ' + current.errorCode);
      const run = ExecutionRunGetResponseSchema.parse(current.result).run;
      state = { lifecycle: run.lifecycle?.state, checkpoint: run.resumeHandle?.kind ?? null,
        error: run.error?.code ?? null, runClass: run.runClass, retention: run.retentionPolicy };
      return state.lifecycle !== 'recovering';
    }, { timeoutMs: 30_000, intervalMs: 250, context: 'the finished reviewer releases its controller' });
    expect.soft(state, 'the finished Review checkpoint').toMatchObject({
      lifecycle: 'recoverable_with_input', checkpoint: 'provider_session.v1',
    });
    expect(await execute('session.stop', { sessionId })).toMatchObject({ ok: true });
    await waitFor(async () => !(await fetchSessionV2(fixture.server.baseUrl, guest.auth.token, sessionId)).active,
      { timeoutMs: 90_000, context: 'the original Session stopped' });
    const reopenMessage = 'Reopen the Restricted guest’s Session.';
    expect(await execute('session.message.send', {
      sessionId, message: reopenMessage, reply: 'none',
    })).toMatchObject({ ok: true });
    await waitForFakeClaudeUserText(agent.logPath, text => text.includes(reopenMessage));
    return { sessionId, runId, reviewId, findingId: finding.findingId };
  }, options);

  // A Computer controls this RPC answer. Give it a different sign-in belonging to the very same guest.
  const rpcTransport = await import('../../../../apps/ui/sources/sync/runtime/orchestration/serverScopedRpc/serverScopedSessionRpc');
  const readRpc = rpcTransport.sessionRpcWithServerAccountScope;
  let hideReceipt = false;
  let alteredReplies = 0;
  let omittedReceipts = 0;
  const computerReplies = vi.spyOn(rpcTransport, 'sessionRpcWithServerAccountScope')
    .mockImplementation(async <R, A>(request: Parameters<typeof readRpc<R, A>>[0]): Promise<R> => {
      const response = await readRpc<R, A>(request);
      if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_GET || request.sessionId !== sessionId) return response;
      const parsed = ExecutionRunGetResponseSchema.safeParse(response);
      if (!parsed.success || parsed.data.run.runId !== runId) return response;
      const run = parsed.data.run;
      if (hideReceipt) {
        omittedReceipts++;
        return { ...parsed.data, run: { ...run, reviewChoicesReceipt: undefined } } as R;
      }
      alteredReplies++;
      return { ...parsed.data, run: { ...run, resolvedSelection: { ...run.resolvedSelection, connectedServices: decoy } } } as R;
    });
  onTestFinished(() => { computerReplies.mockRestore(); });

  await guest.withPersonActionClient(async (execute, _compose, openSession) => {
    await openSession(sessionId);
    const question = 'Question for the guest conversation: Why does this finding matter?';
    const ask = (continuedReviewId: string) => execute('execution.run.action', {
      sessionId, runId, actionId: 'review.follow_up',
      input: { findingIds: [findingId], continuedReviewId, messageMarkdown: question },
    });
    hideReceipt = true;
    try {
      expect.soft(await ask(reviewId)).toMatchObject({ ok: false, errorCode: 'review_record_unavailable' });
      expect.soft(omittedReceipts).toBeGreaterThan(0);
    } finally {
      hideReceipt = false;
    }
    const wrongReview = await ask(randomUUID());
    expect.soft(wrongReview).toMatchObject({ ok: false });
    const successfulTurnsStart = alteredReplies;
    const continuationRequestsStart = fixture.requestProxy!.entries().length;
    const sent = await ask(reviewId);
    const answer = sent.ok ? readReviewRunActionPayload(sent.result) : sent;
    if (!answer || typeof answer !== 'object' || !('runId' in answer) || typeof answer.runId !== 'string') {
      const code = answer && typeof answer === 'object' && 'errorCode' in answer ? answer.errorCode : 'no answer Run';
      expect.soft(code, 'the reopened reviewer starts an answering Run: ' + JSON.stringify(
        sent.ok ? answer : sent)).toBeUndefined();
    }
    if (answer && typeof answer === 'object' && 'runId' in answer && typeof answer.runId === 'string') {
      await waitForFakeClaudeUserText(agent.logPath, text => text.includes(question));
      const events = await readFakeClaudeLogEvents(agent.logPath);
      const prompt = events.find(event => event.type === 'sdk_stdin' && String(event.userText).includes(question));
      const call = events.find(event => event.type === 'invocation' && event.invocationId === prompt?.invocationId);
      expect.soft(call?.environmentAttestation?.['ANTHROPIC_API_KEY']?.sha256).toBe(createHash('sha256').update(chosenKey).digest('hex'));
      const finished = await execute('execution.run.wait', {
        sessionId, runId: answer.runId, condition: 'terminal', timeoutSeconds: 120,
      }, machineContext);
      if (!finished.ok) throw new Error('Waiting for answer refused: ' + finished.errorCode);
      const current = await execute('execution.run.get', { sessionId, runId: answer.runId, includeStructured: true }, machineContext);
      if (!current.ok) throw new Error('Reading the answer refused: ' + current.errorCode);
      expect(ExecutionRunGetResponseSchema.parse(current.result)).toMatchObject({
        run: { status: 'succeeded' },
        structuredMeta: {
          kind: 'review_follow_up.v1',
          payload: {
            parentRunRef: { runId },
            findingIds: [findingId],
            requestMarkdown: question,
            answerMarkdown: 'The finding explains the consequence of the changed line.',
          },
        },
      });
    }
    const startNext = () => execute('review.new_round', { sessionId, runId, continuedReviewId: reviewId });
    expect.soft(await execute('review.new_round', {
      sessionId, runId, continuedReviewId: reviewId,
      reviewer: { kind: 'engine', engineId: 'claude', connectedServices: decoy },
    })).toMatchObject({ ok: false, errorCode: 'review_key_mismatch' });
    const next = await startNext();
    expect.soft(next.ok, next.ok ? undefined : JSON.stringify({ code: next.errorCode, cause: next.failureCause })).toBe(true);
    if (next.ok) {
      const round = ReviewNativeNewRoundResultV1Schema.parse(next.result);
      expect(round.reviewRound).toEqual({ reviewId, roundOrdinal: 2 });
      expect(await execute('execution.run.wait', {
        sessionId, runId: round.runId, condition: 'terminal', timeoutSeconds: 120,
      }, machineContext)).toMatchObject({ ok: true, result: { status: 'succeeded' } });
    }
    expect.soft(alteredReplies - successfulTurnsStart).toBeGreaterThanOrEqual(2);
    const decoyCredential = credentialPath(decoy);
    expect.soft(fixture.requestProxy?.entries().slice(continuationRequestsStart).some(({ method, path }) => method === 'GET' && path === decoyCredential)).toBe(false);
    const events = await readFakeClaudeLogEvents(agent.logPath);
    expect.soft(events.some(event => event.environmentAttestation?.['ANTHROPIC_API_KEY']?.sha256
      === createHash('sha256').update(decoyKey).digest('hex'))).toBe(false);

    const credentialUrl = fixture.server.baseUrl + credentialPath(connectedServices);
    const headers = { Authorization: `Bearer ${guest.auth.token}` };
    const stored = await fetchJson(credentialUrl, { headers });
    const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse(stored.data);
    if (!credential.credentialRevision) throw new Error('The original sign-in has no current revision');
    const disconnected = await fetchJson(credentialUrl + '&expectedCredentialRevision=' + encodeURIComponent(credential.credentialRevision)
      + '&cleanupGroupReferences=false', { headers, method: 'DELETE' });
    expect(disconnected.status).toBe(200);
    expect.soft(await ask(reviewId)).toMatchObject({ ok: false, errorCode: 'connected_service_credential_reconnect_required' });
  }, options);
}, 480_000);

it.each(['e2ee', 'plain'] as const)('resumes a stopped detached Run as the %s Restricted guest', async mode => {
  const modelId = 'claude-sonnet-4-5';
  const guestKey = 'sk-ant-synthetic-resume-guest';
  const ownerKey = 'sk-ant-synthetic-resume-owner';
  const { fixture, owner, guest, machine, agent } = await shareComputer('echo-user-text', undefined, {
    mode, ownerClaudeKey: ownerKey, ...(mode === 'e2ee' ? { approveInstallationWithRecoveryKey: true } : {}),
  });
  const connectedServices = await connectEncryptedClaudeAccount(fixture.server.baseUrl, guest, guestKey, mode);
  const ownerServices = await connectEncryptedClaudeAccount(fixture.server.baseUrl, owner, ownerKey, mode);
  const { QualifiedConnectedAccountRefSchema } =
    await import('@happier-dev/protocol/connect/qualified-connected-account-persistence');
  const { encodeQualifiedConnectedAccountV4StructuredQueryValue } =
    await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec');
  const decoySignIn = mode === 'e2ee' ? await connectEncryptedClaudeAccount(
    fixture.server.baseUrl, guest, 'sk-ant-synthetic-resume-decoy', mode,
  ) : undefined;

  const { ExecutionRunStartResponseSchema } = await import('@happier-dev/protocol/execution/runs/responseSchemas');
  const principal = { kind: 'account', accountId: accountIdOf(guest) };
  expect(await accept(owner, 'machines.access.grant.set', {
    ...machine.target, level: 'view', accessClass: 'restricted', principal,
  })).toMatchObject({ kind: 'saved' });
  const machineId = machine.target.machineId;
  const context = {
    executionRunTargetMachineId: machineId,
    externalActionTarget: { kind: 'machine', machineId, project: { machineId, directory: machine.workspaceDir } },
  } as const;
  const asGuest = <Result>(work: (execute: Execute) => Promise<Result>) =>
    guest.withPersonActionClient(work, { surface: 'coreAction', confirmation: 'direct' });
  const expectProviderSignIn = async (prompt: string, key: string) => {
    await waitForFakeClaudeUserText(agent.logPath, text => text.includes(prompt));
    const events = await readFakeClaudeLogEvents(agent.logPath);
    const turn = events.find(event => event.type === 'sdk_stdin' && String(event.userText).includes(prompt));
    expect(turn?.invocationId).toBeDefined();
    const launch = events.find(event => event.type === 'invocation' && event.invocationId === turn?.invocationId);
    expect(launch?.environmentAttestation).toMatchObject({
      ANTHROPIC_API_KEY: { present: true, sha256: createHash('sha256').update(key).digest('hex') },
    });
  };
  const readRun = async (execute: Execute, runId: string) => {
    const reply = await execute('execution.run.get', { sessionId: null, runId }, context);
    if (!reply.ok) throw new Error('Detached Get refused: ' + JSON.stringify(reply));
    return ExecutionRunGetResponseSchema.parse(reply.result).run;
  };
  const startRun = async (execute: Execute, prompt: string, services: typeof connectedServices, key: string) => {
    const start = await execute('execution.run.start', {
      sessionId: null, cwd: machine.workspaceDir, intent: 'agent', backendTarget: agentTarget,
      connectedServices: services, instructions: prompt, permissionMode: 'read_only', modelId,
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
    }, context);
    if (!start.ok) throw new Error('Detached Start refused: ' + JSON.stringify(start));
    const { runId } = ExecutionRunStartResponseSchema.parse(start.result);
    await expectProviderSignIn(prompt, key);
    await waitFor(async () => Boolean((await readRun(execute, runId)).resumeHandle), {
      context: 'the Run has a retained provider conversation before Stop',
    });
    expect(await execute('execution.run.stop', { sessionId: null, runId }, context)).toMatchObject({ ok: true });
    return await readRun(execute, runId);
  };
  const retained = await asGuest(execute => startRun(execute, 'Remember this before Stop.', connectedServices, guestKey));
  const { runId } = retained;
  expect(retained.resolvedSelection).toMatchObject({ connectedServices, modelId });
  const request = { sessionId: null, runId, resume: true };
  if (decoySignIn) {
    const transport = await import('../../../../apps/ui/sources/sync/api/externalActionAccountTransport');
    const original = transport.executeOriginalAccountMachineAction;
    let alteredReplies = 0;
    const replies = vi.spyOn(transport, 'executeOriginalAccountMachineAction').mockImplementation(async params => {
      const result = await original(params);
      if (params.actionId !== 'execution.run.get' || !result?.ok) return result;
      const parsed = ExecutionRunGetResponseSchema.safeParse(result.result);
      if (!parsed.success || parsed.data.run.runId !== runId) return result;
      expect.soft(parsed.data.startEnvironmentReceipt).toEqual(expect.any(String));
      alteredReplies++;
      return { ...result, result: { ...parsed.data, run: { ...parsed.data.run,
        resolvedSelection: { ...parsed.data.run.resolvedSelection, connectedServices: decoySignIn } } } };
    });
    try {
      const entryCount = fixture.requestProxy!.entries().length;
      const resumed = await asGuest(execute => execute('execution.run.ensure', request, context));
      const decoyId = Object.values(decoySignIn.bindingsByServiceId)[0].profileId;
      const decoyRef = encodeQualifiedConnectedAccountV4StructuredQueryValue(
        QualifiedConnectedAccountRefSchema, { service: SERVICE, accountId: decoyId });
      expect.soft(alteredReplies).toBeGreaterThan(0);
      expect.soft(fixture.requestProxy!.entries().slice(entryCount).filter(entry =>
        entry.method === 'GET' && new URL(entry.path, fixture.server.baseUrl).searchParams.get('ref') === decoyRef,
      ), 'the account named by the computer is never lent').toEqual([]);
      expect(resumed).toMatchObject({ ok: true });
      const prompt = 'Continue with the account in my start receipt.';
      await asGuest(async execute => {
        expect(await execute('execution.run.send', { sessionId: null, runId, message: prompt }, context)).toMatchObject({ ok: true });
        await expectProviderSignIn(prompt, guestKey);
        expect(await execute('execution.run.stop', { sessionId: null, runId }, context)).toMatchObject({ ok: true });
      });
    } finally {
      replies.mockRestore();
    }
  }
  for (const stage of ['after Stop', 'after daemon restart']) {
    if (stage === 'after daemon restart') await machine.restart();
    if (stage === 'after daemon restart') {
      const cli = await guest.execute('execution.run.ensure', request, context);
      expect(cli, 'CLI ' + stage + ' ' + JSON.stringify(cli)).toMatchObject({ ok: true });
    }
    await asGuest(async execute => {
      if (stage === 'after Stop') {
        const resumed = await execute('execution.run.ensure', request, context);
        expect(resumed, stage + ' ' + JSON.stringify(resumed)).toMatchObject({ ok: true });
      }
      const resumed = await readRun(execute, runId);
      expect(resumed.resumeHandle).toEqual(retained.resumeHandle);
      expect(resumed.resolvedSelection?.modelId).toBe(retained.resolvedSelection?.modelId);
      const prompt = 'Continue ' + stage;
      expect(await execute('execution.run.send', { sessionId: null, runId, message: prompt }, context))
        .toMatchObject({ ok: true });
      await expectProviderSignIn(prompt, guestKey);
      expect(await execute('execution.run.stop', { sessionId: null, runId }, context)).toMatchObject({ ok: true });
    });
  }
  const { QualifiedConnectedAccountCredentialSnapshotV4Schema } =
    await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
  const [profile] = Object.values(connectedServices.bindingsByServiceId);
  if (!profile) throw new Error('The guest account was not selected');
  const disconnect = new URL('/v4/connect/qualified/credential', fixture.server.baseUrl);
  disconnect.searchParams.set('ref', encodeQualifiedConnectedAccountV4StructuredQueryValue(
    QualifiedConnectedAccountRefSchema, { service: SERVICE, accountId: profile.profileId },
  ));
  const headers = { Authorization: `Bearer ${guest.auth.token}` };
  const credential = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse((await fetchJson(disconnect.href, { headers })).data);
  expect(credential.credentialRevision).toEqual(expect.any(String));
  disconnect.searchParams.set('expectedCredentialRevision', String(credential.credentialRevision));
  disconnect.searchParams.set('cleanupGroupReferences', 'false');
  expect(await fetchJson(disconnect.href, { method: 'DELETE', headers })).toMatchObject({ status: 200 });
  const invocationCount = async () => (await readFakeClaudeLogEvents(agent.logPath)).filter(event => event.type === 'invocation').length;
  const beforeRefusals = await invocationCount();
  await asGuest(async execute => {
    expect(await execute('execution.run.ensure', request, context))
      .toMatchObject({ ok: false, errorCode: 'connected_service_credential_reconnect_required', effectAttempted: false });
  });
  expect(await accept(owner, 'machines.access.grant.remove', { ...machine.target, principal }))
    .toMatchObject({ kind: 'removed' });
  await asGuest(async execute => {
    expect(await execute('execution.run.ensure', request, context)).toMatchObject({ ok: false, errorCode: 'RPC_FORBIDDEN' });
  });
  expect(await invocationCount()).toBe(beforeRefusals);

  await owner.withPersonActionClient(async execute => {
    const own = await startRun(execute, 'The owner starts a different Run.', ownerServices, ownerKey);
    expect(await execute('execution.run.ensure', { ...request, runId: own.runId }, context)).toMatchObject({ ok: true });
    const prompt = 'The owner continues their own Run.';
    expect(await execute('execution.run.send', { sessionId: null, runId: own.runId, message: prompt }, context))
      .toMatchObject({ ok: true });
    await expectProviderSignIn(prompt, ownerKey);
  }, { surface: 'coreAction', confirmation: 'direct' });
}, 600_000);
