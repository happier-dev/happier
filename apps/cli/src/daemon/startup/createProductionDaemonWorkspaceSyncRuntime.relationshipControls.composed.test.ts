import axios from 'axios';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { MachineInstallationIdentityV1 } from '@happier-dev/protocol/machines/identity/installationIdentity';
import * as installationStore from '@/daemon/identity/store';
import { readMachineSecretGrantTestSeedForIdentity } from '@/deployments/secrets/machineSecretGrant.testkit';
import { access, mkdir, readdir, readFile, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tweetnacl from 'tweetnacl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { createProjectAccountSnapshotMutation, readProjectAccountRows } from '@/workspaces/projectAccountRows';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ProjectWorkerCopyInspectResultV1Schema } from '@happier-dev/protocol/actions/specs/projectWorkers';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { dispatchOriginalAccountAction } from '@/api/externalActionExecutionAuthorization';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { decodeBase64, FeaturesResponseSchema } from '@happier-dev/protocol';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, PROJECT_TRUST_ROUTE_V1 } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { decodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import {
  openExternalActionRequesterAccountContextV1,
  openManagedControllerActionCodecV1,
} from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import {
  WorkspaceSyncRelationshipCreateResultV1Schema,
  WorkspaceSyncRelationshipDisableActionOutputV1Schema,
  WorkspaceSyncRelationshipEnableActionOutputV1Schema,
  WorkspaceSyncRelationshipFlushActionOutputV1Schema,
  WorkspaceSyncRelationshipTerminateActionOutputV1Schema,
} from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { runScmExecutable } from '@/testkit/scm/scmBackendContractFixtures';
import { workspaceCheckoutNativeBoundary as native } from '@/workspaces/activation/workspaceCheckoutNative.testkit';
import { createProjectNativeIo } from '@/workspaces/projectSetup/projectNativeIo';
import { prepareProjectSetup } from '@/workspaces/projectSetup/projectSetupPreparation';
import { resolveProjectTeardownConsent } from '@/workspaces/projectSetup/projectSetupTrust';
import { createRequesterWorkspaceSyncFixture } from './createRequesterWorkspaceSyncFixture.testkit';

import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';

/** What the computer opens a packet for it with. */
const readXWingOpener = async (installation: MachineInstallationIdentityV1) => ({
  recipient: await createXWingDraft11Recipient(await readMachineSecretGrantTestSeedForIdentity(installation)), kem: await loadXWingDraft11() });

const socketIo = vi.hoisted(() => vi.fn());
const executionBoundary = vi.hoisted(() => ({ member: false }));
vi.mock('socket.io-client', () => ({ io: socketIo }));
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  const { requesterWorkspaceSyncInstallationFilesystemBoundary } = await import('./requesterWorkspaceSyncFilesystem.testkit');
  return requesterWorkspaceSyncInstallationFilesystemBoundary(actual);
});
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  const { workspaceCheckoutFilesystemBoundary, workspaceCheckoutNativeBoundary } = await import('@/workspaces/activation/workspaceCheckoutNative.testkit');
  const { readRequesterWorkspaceSyncAccountFile, requesterWorkspaceSyncInstallationPath } = await import('./requesterWorkspaceSyncFilesystem.testkit');
  const filesystem = workspaceCheckoutFilesystemBoundary(actual);
  return { ...filesystem, readFile: (path: unknown, ...args: unknown[]) =>
    readRequesterWorkspaceSyncAccountFile(workspaceCheckoutNativeBoundary.accountLookups, path, args[0]) ?? filesystem.readFile(requesterWorkspaceSyncInstallationPath(path), ...args) };
});
vi.mock('../../../../../packages/cli-common/src/process/execFileWithDeadline', async original => {
  const actual = await original<typeof import('../../../../../packages/cli-common/src/process/execFileWithDeadline')>();
  const { requesterWorkspaceSyncExecBoundary } = await import('./requesterWorkspaceSyncProcess.testkit');
  return {
    ...actual,
    execFileWithDeadline: (...args: Parameters<typeof actual.execFileWithDeadline>) =>
      requesterWorkspaceSyncExecBoundary(actual, args),
  };
});
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  const { spawnRequesterWorkspaceSyncProcessBoundary } = await import('./requesterWorkspaceSyncProcess.testkit');
  return {
    ...actual,
    spawn: (command: string, args: readonly string[], options: import('node:child_process').SpawnOptions) =>
      spawnRequesterWorkspaceSyncProcessBoundary(actual, command, args, options, executionBoundary.member),
  };
});

beforeEach(() => {
  native.reset();
  vi.restoreAllMocks();
  executionBoundary.member = false;
  // Both computers share this process, and the identity path of the test names only one of them.
  vi.spyOn(installationStore, 'readOrCreateInstallationXWingSeed').mockImplementation(readMachineSecretGrantTestSeedForIdentity);
});

function readApprovalRequestFromArtifact(artifact: Record<string, unknown> | undefined) {
  expect(artifact).toBeDefined();
  const decoded = decodePlainArtifactStoredContent(String(artifact?.body ?? ''));
  expect(decoded).not.toBeNull();
  const payload = decoded && typeof decoded === 'object' && 'body' in decoded && typeof decoded.body === 'string'
    ? JSON.parse(decoded.body)
    : decoded;
  return ApprovalRequestV2Schema.parse(payload);
}

async function signInCustodianWithDefaultSettings(
  setup: Awaited<ReturnType<typeof createRequesterWorkspaceSyncFixture>>,
) {
  // Sign in the foreign controller daemon as its own custodian with a terminal-provenance
  // stored session token and default empty settings (ZERO approvalWaivedSurfaces).
  const token = `e30.eyJzdWIiOiJyZXF1ZXN0ZXIiLCJ0b2tlbkVwb2NoIjowLCJwcm92ZW5hbmNlIjp7InYiOjEsImtpbmQiOiJ0ZXJtaW5hbCIsImF1dGhvcml0eSI6ImFjY291bnRfYXV0b21hdGlvbiJ9fQ.signature`;
  await writeStoredCredentialsForServerId(setup.installed.serverId, {
    ...setup.installed.bootstrap.credentials,
    token,
  });
  const sessionCredentials = await readStoredCredentialsForServerId(setup.installed.serverId);
  if (!sessionCredentials) throw new Error('Expected installed custodian stored session credentials');
  await runWithServerHttpBaseUrl(setup.installed.serverHttpBaseUrl, () =>
    bootstrapAccountSettingsContext({
      credentials: sessionCredentials,
      mode: 'blocking',
    }),
  );
}

describe('Workspace Sync relationship controls from a typed command and from MCP under the default approval policy', () => {
  it.skipIf(process.platform !== 'linux').each([
    { role: 'use' as const, surface: 'cli' as const, rewriteWorkerOnTerminate: false },
    { role: 'manage' as const, surface: 'cli' as const, rewriteWorkerOnTerminate: true },
    { role: 'use' as const, surface: 'mcp' as const, rewriteWorkerOnTerminate: false },
  ])(
    'executes disable, enable, flush, and terminate for $role via $surface without exposing requester credentials',
    async ({ role, surface, rewriteWorkerOnTerminate }) => {
      const setup = await createRequesterWorkspaceSyncFixture({
        role,
        isolationOff: true,
        gitReplica: 'existing',
        remoteTarget: true,
        remoteSeed: true,
        originalActionHomeHttp: true,
        socketIo,
        allowRelationshipAction: true,
        isolateInstalledProjectRows: true,
        // Intentionally NO allowRelationshipControls and NO approvalWaivedSurfaces for disable/enable/flush/terminate!
      });
      await signInCustodianWithDefaultSettings(setup);
      runScmExecutable(setup.sourcePath, 'git', ['clone', '-q', '.', setup.targetPath]);
      const created = await setup.executeNativeRelationshipAction();
      expect(
        created,
        JSON.stringify({ created, refusals: setup.homeActionRefusals, rpc: setup.rpcDiagnostics, target: setup.targetRpcDiagnostics }),
      ).toMatchObject({
        ok: true,
        result: { created: true },
      });
      if (!created.ok) throw new Error('Expected initial Git Replica creation to succeed');
      const { relationshipId } = WorkspaceSyncRelationshipCreateResultV1Schema.parse(created.result);

      const executor = createCliActionExecutorFromCredentials({
        credentials: { ...setup.credentials, credentialProvenance: 'stored_session' },
        externalActionClient: true,
        serverId: setup.installed.serverId,
        serverIdentityId: setup.installed.homeServerIdentityId,
        serverApiUrl: setup.installed.serverHttpBaseUrl,
        actionsSettingsProvider: createActionSettingsProvider({
          // Default policy: ZERO approvalWaivedSurfaces
          allowEnvironmentOverride: false,
          accountSettings: accountSettingsParse({}),
        }),
        resolveServerFeaturesSnapshot: () => ({
          status: 'ready',
          provenance: 'authenticated',
          features: FeaturesResponseSchema.parse({
            features: {},
            capabilities: { serverIdentity: { serverIdentityId: setup.installed.homeServerIdentityId } },
          }),
        }),
      });

      const runControl = async <T>(
        actionId:
          | 'workspace.sync.relationship.disable'
          | 'workspace.sync.relationship.enable'
          | 'workspace.sync.relationship.flush'
          | 'workspace.sync.relationship.terminate',
        input: Record<string, unknown>,
        parseOutput: (raw: unknown) => T,
      ): Promise<T> => {
        // Security invariant: requesterCredentials MUST remain none
        expect(getActionSpec(actionId).originalExecution).toMatchObject({
          accountRoot: 'allowed',
          requesterCredentials: 'none',
        });

        const dispatchesBefore = setup.homeActionRequests.length;
        const asked = await executor.execute(actionId, input, { surface, authority: 'present_user' });
        // What the person types at their own command line is their yes. A request over MCP asks them first.
        const result = surface === 'cli' ? readTypedResult(asked) : await approve();
        async function approve(): Promise<unknown> {
          expect(
            asked,
            JSON.stringify({ actionId, surface, asked, routes: setup.homeActionRoutes, refusals: setup.homeActionRefusals }),
          ).toMatchObject({
            ok: true,
            result: { kind: 'approval_request_created', artifactId: expect.any(String) },
          });
          // Zero dispatches to the foreign controller Machine before explicit approval
          expect(setup.homeActionRequests).toHaveLength(dispatchesBefore);

          if (!asked.ok || !asked.result || typeof asked.result !== 'object' || !('artifactId' in asked.result)) {
            throw new Error(`Expected approval_request_created for ${actionId}`);
          }
          const artifactId = String(asked.result.artifactId);
          const artifact = setup.approvalArtifacts.get(artifactId);
          expect(artifact?.ownerAccountId).toBe('member-a');
          const approval = readApprovalRequestFromArtifact(artifact);
          expect(approval.actionId).toBe(actionId);
          expect(approval.executionOriginV1.machineId).toBeUndefined();
          expect(approval.executionOriginV1.target).toBeUndefined();
          expect(approval.executionOriginV1.externalActionExecutionAuthorization).toBeUndefined();
          expect(approval.actionArgs).toMatchObject({
            relationshipId,
            controllerMachineId: setup.installed.machineId,
          });

          // Approve on requester CLI executor (default policy, no waivers)
          const decided = await executor.execute(
            'approval.request.decide',
            { artifactId, decision: 'approve' },
            { surface: 'cli', authority: 'present_user' },
          );
          expect(
            decided,
            JSON.stringify({ actionId, decided, routes: setup.homeActionRoutes, refusals: setup.homeActionRefusals }),
          ).toMatchObject({
            ok: true,
            result: {
              ok: true,
              status: 'executed',
              execution: { ok: true },
            },
          });
          if (
            !decided.ok
            || !decided.result
            || typeof decided.result !== 'object'
            || !('execution' in decided.result)
            || !decided.result.execution
            || typeof decided.result.execution !== 'object'
            || !('result' in decided.result.execution)
          ) {
            throw new Error(`Expected executed approval result for ${actionId}`);
          }
          return decided.result.execution.result;
        }
        function readTypedResult(answer: typeof asked): unknown {
          expect(answer, JSON.stringify({ actionId, answer, refusals: setup.homeActionRefusals })).toMatchObject({ ok: true });
          if (!answer.ok) throw new Error(`Expected ${actionId} to run`);
          expect(setup.approvalArtifacts.size).toBe(0);
          return answer.result;
        }

        // Exactly one dispatch reached the foreign controller Machine, using managed_controller_codec
        // with ZERO requester credentials attached.
        expect(setup.homeActionRequests).toHaveLength(dispatchesBefore + 1);
        const dispatch = setup.homeActionRequests.at(-1)!;
        expect(dispatch.actionId).toBe(actionId);
        expect(dispatch.placement.machineId).toBe(setup.installed.machineId);
        const opening = {
          authorization: dispatch.executionAuthorization!,
          machineId: setup.installed.machineId,
          installationId: setup.installed.installation.installationId,
          serverIdentityId: setup.installed.homeServerIdentityId,
          installationPrivateKey: decodeBase64(setup.installed.installation.privateKey, 'base64url'),
          installationXWing: await readXWingOpener(setup.installed.installation),
        };
        const openedCodec = openManagedControllerActionCodecV1({ ...opening, includeInvocation: true });
        expect(openedCodec).not.toBeNull();
        // Only the approved request carries a separate confirmation; a typed command says that the person typed it.
        expect(openedCodec?.invocation).toMatchObject({ authority: 'present_user' });
        expect(openedCodec?.invocation?.presentUserConfirmation?.actionId).toBe(surface === 'mcp' ? actionId : undefined);
        expect(openExternalActionRequesterAccountContextV1({ ...opening, purpose: { kind: 'external_action' } })).toBeNull();
        // Zero custodian-owned approval artifacts created on the foreign controller
        for (const stored of setup.approvalArtifacts.values()) {
          expect(stored.ownerAccountId).toBe('member-a');
        }

        return parseOutput(result);
      };

      const disabled = await runControl(
        'workspace.sync.relationship.disable',
        { relationshipId, controllerMachineId: setup.installed.machineId },
        raw => WorkspaceSyncRelationshipDisableActionOutputV1Schema.parse(raw),
      );
      expect(disabled).toEqual({ v: 1, relationshipId, enabled: false });

      const enabled = await runControl(
        'workspace.sync.relationship.enable',
        { relationshipId, controllerMachineId: setup.installed.machineId },
        raw => WorkspaceSyncRelationshipEnableActionOutputV1Schema.parse(raw),
      );
      expect(enabled).toEqual({ v: 1, relationshipId, enabled: true });

      const flushed = await runControl(
        'workspace.sync.relationship.flush',
        { relationshipId, controllerMachineId: setup.installed.machineId },
        raw => WorkspaceSyncRelationshipFlushActionOutputV1Schema.parse(raw),
      );
      expect(flushed).toMatchObject({ v: 1, relationshipId, status: { relationshipId } });

      const terminated = await runControl(
        'workspace.sync.relationship.terminate',
        rewriteWorkerOnTerminate
          ? { relationshipId, controllerMachineId: setup.targetRef.machineId }
          : { relationshipId, controllerMachineId: setup.installed.machineId },
        raw => WorkspaceSyncRelationshipTerminateActionOutputV1Schema.parse(raw),
      );
      expect(terminated).toEqual({ v: 1, relationshipId, terminated: true });
    },
    60_000,
  );

  it.skipIf(process.platform !== 'linux')(
    'runs a disable that the person typed, on a computer that somebody else manages, without a second question',
    async () => {
      const setup = await createRequesterWorkspaceSyncFixture({
        role: 'use',
        isolationOff: true,
        gitReplica: 'existing',
        remoteTarget: true,
        remoteSeed: true,
        originalActionHomeHttp: true,
        socketIo,
        allowRelationshipAction: true,
        isolateInstalledProjectRows: true,
      });
      await signInCustodianWithDefaultSettings(setup);
      runScmExecutable(setup.sourcePath, 'git', ['clone', '-q', '.', setup.targetPath]);
      const created = await setup.executeNativeRelationshipAction();
      expect(created, JSON.stringify({ created, refusals: setup.homeActionRefusals })).toMatchObject({
        ok: true,
        result: { created: true },
      });
      if (!created.ok) throw new Error('Expected initial Git Replica creation to succeed');
      const { relationshipId } = WorkspaceSyncRelationshipCreateResultV1Schema.parse(created.result);

      const direct = await dispatchOriginalAccountAction({
        actionId: 'workspace.sync.relationship.disable',
        input: { relationshipId, controllerMachineId: setup.installed.machineId },
        requestId: 'typed-cli-disable-1',
        target: { kind: 'machine', machineId: setup.installed.machineId },
        credentials: setup.credentials,
        serverHttpBaseUrl: setup.installed.serverHttpBaseUrl,
        serverIdentityId: setup.installed.homeServerIdentityId,
        authority: 'present_user',
        invocation: {
          caller: { kind: 'host' },
          surface: 'cli',
          authority: 'present_user',
        },
      });
      expect(direct, JSON.stringify({ direct, refusals: setup.homeActionRefusals })).toMatchObject({
        ok: true, result: { relationshipId, enabled: false },
      });
      expect(setup.approvalArtifacts.size).toBe(0);
      const { relationships } = await setup.fixture.parentManagedWorkspaceSync!.listRelationships({});
      expect(relationships.find(value => value.definition.relationshipId === relationshipId)?.definition.enabled).toBe(false);
    },
    60_000,
  );
});

/** An encrypted person whose Sync link runs on another person's computer. */
async function createEncryptedGuestSync(options: Partial<Parameters<typeof createRequesterWorkspaceSyncFixture>[0]> = {}) {
  const setup = await createRequesterWorkspaceSyncFixture({ role: 'use', isolationOff: true, gitReplica: 'existing',
    remoteTarget: true, remoteSeed: true, originalActionHomeHttp: true, allowRelationshipAction: true,
    isolateInstalledProjectRows: true, accountMode: 'e2ee', ...options, socketIo });
  await signInCustodianWithDefaultSettings(setup);
  if (options.gitReplica !== undefined || !('gitReplica' in options)) {
    runScmExecutable(setup.sourcePath, 'git', ['clone', '-q', '.', setup.targetPath]);
  }
  const target = { kind: 'machine' as const, machineId: setup.installed.machineId };
  const installationXWing = await readXWingOpener(setup.installed.installation);
  const opening = () => ({ authorization: setup.homeActionRequests.at(-1)!.executionAuthorization!,
    machineId: setup.installed.machineId, installationId: setup.installed.installation.installationId,
    serverIdentityId: setup.installed.homeServerIdentityId,
    installationPrivateKey: decodeBase64(setup.installed.installation.privateKey, 'base64url'), installationXWing });
  let presses = 0;
  return { setup, opening,
    // Its own link id: other test files look for the records of the fixture's link in the same temporary folder.
    create: (operationId = 'encrypted-guest-link') => dispatch('workspace.sync.relationship.create', setup.request.actionInput, operationId),
    control: (verb: 'disable' | 'enable' | 'flush' | 'terminate', relationshipId: string) =>
      dispatch(`workspace.sync.relationship.${verb}`, { relationshipId, controllerMachineId: setup.installed.machineId }, `press-${++presses}`),
    copy: (verb: 'inspect' | 'retire', input: Record<string, unknown>) => dispatch(`projects.worker.copy.${verb}`, input, `press-${++presses}`),
    /** What the person's own device reads: their Account, with their key. */
    readAccount: () => readProjectAccountRows({ credentials: setup.credentials, serverId: setup.installed.homeServerIdentityId,
      selection: { kinds: ['workspace-ref', 'relationship-graph'] } }),
    /** What the other computer runs for this person. */
    readRunning: async () => (await setup.fixture.parentManagedWorkspaceSync!.listRelationships({})).relationships
      .map(value => ({ relationshipId: value.definition.relationshipId, enabled: value.definition.enabled, state: value.status.state })),
    /** The daemon's admission of one request, as its receiver hands it over. */
    admit: (actionId: ActionId) => setup.fixture.parent.workspaceSync.forRequester!({ signal: new AbortController().signal,
      callerAuthority: 'present_user', callerInputAuthorization: { ...setup.wire, binding: { ...setup.wire.binding, actionId } },
      machineAdmission: { actorAccountId: 'member-a', custodianAccountId: 'requester', machineId: setup.installed.machineId,
        installationId: setup.installed.installation.installationId, role: options.role ?? 'use', encryptionMode: 'plain' } }),
  };

  async function dispatch(actionId: ActionId, input: Record<string, unknown>, requestId: string) {
    await setup.prepareActionIngress();
    // An exact copy asks first: the App sends the press, shows the review, then sends the person's Yes to it.
    const asksFirst = input.mode === 'mirror_exactly';
    const send = (reviewDigest?: string) => dispatchOriginalAccountAction({ actionId, input, requestId, target,
      credentials: setup.credentials, serverHttpBaseUrl: setup.installed.serverHttpBaseUrl,
      serverIdentityId: setup.installed.homeServerIdentityId, authority: 'present_user',
      invocation: { caller: { kind: 'host' }, surface: 'ui', authority: 'present_user',
        ...(asksFirst && !reviewDigest ? {} : { presentUserConfirmation: {
          actionId, requestId, accountId: 'member-a', serverId: setup.installed.homeServerIdentityId, target,
          inputDigest: computeActionInputApprovalDigestV1(actionId, input), ...(reviewDigest ? { reviewDigest } : {}) } }) } });
    const answer = await send();
    const details = !answer.ok && answer.errorCode === 'action_interactive_review_required' ? answer.details : undefined;
    return details && typeof details === 'object' && 'reviewDigest' in details && typeof details.reviewDigest === 'string'
      ? send(details.reviewDigest) : answer;
  }
}

/** The Action runs, but its answer never reaches the person's device. */
function loseNextAnswer(actionId: ActionId) {
  const post = vi.mocked(axios.post).getMockImplementation();
  if (!post) throw new Error('HTTP boundary is unavailable');
  vi.mocked(axios.post).mockImplementation(async (url, body, config) => {
    const answer = await post(url, body, config);
    if (new URL(String(url)).pathname !== EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 + actionId) return answer;
    vi.mocked(axios.post).mockImplementation(post);
    throw new axios.AxiosError('The connection closed', 'ECONNRESET');
  });
}

async function readPrivateLinkRecords(machineId: string, relationshipId: string): Promise<string[]> {
  const roots = (await readdir(tmpdir())).filter(name => name.startsWith('happier-bind-child-source-phase-'))
    .map(name => join(tmpdir(), name, machineId, 'requester-session-credentials'));
  return (await Promise.all(roots.map(root => readdir(root, { recursive: true })
    .then(names => names.map(name => join(root, String(name))), () => []))))
    .flat().filter(path => path.endsWith(`relationship-${encodeURIComponent(relationshipId)}.json`));
}

/** Shows the whole answer when it isn't the expected one. */
const expectAnswer = (result: unknown) => expect(result, JSON.stringify(result));

function expectLink(result: unknown): string {
  expectAnswer(result).toMatchObject({ ok: true });
  return WorkspaceSyncRelationshipCreateResultV1Schema.parse((result as { result: unknown }).result).relationshipId;
}

describe.skipIf(process.platform !== 'linux')("an encrypted person's Sync on another person's computer", () => {
  it.each([
    { label: 'the target is their own computer', options: {} },
    { label: 'the target belongs to a third person', options: { role: 'manage' as const, targetCustodianAccountId: 'target-owner',
      gitReplica: undefined, remoteSeed: undefined, isolationOff: undefined, workerCleanCopy: true } },
  ])('creates, pauses, resumes, flushes and stops the link with only its own rows ($label)', async ({ options }) => {
    const guest = await createEncryptedGuestSync(options);
    const { setup } = guest;
    const relationshipId = expectLink(await guest.create());

    // The request holds a sign-in without any key, and exactly the two folders of this link.
    const box = openExternalActionRequesterAccountContextV1({ ...guest.opening(), purpose: { kind: 'external_action' }, includeInvocation: true });
    expect(box?.credentials).not.toHaveProperty('encryption');
    expect(box?.workspaceSyncRows?.workspaceRefs.map(ref => ref.id).sort()).toEqual([setup.sourceRef.id, setup.targetRef.id].sort());
    expect(box?.workspaceSyncRows).not.toHaveProperty('relationship');
    expect((await guest.readAccount()).relationships).toEqual([expect.objectContaining({ relationshipId, enabled: true })]);
    const [record] = await readPrivateLinkRecords(setup.installed.machineId, relationshipId);
    expect(JSON.parse(await readFile(record!, 'utf8'))).toMatchObject({ workspaceSyncRows: { relationship: { relationshipId, enabled: true } } });

    for (const [verb, enabled] of [['disable', false], ['enable', true]] as const) {
      expectAnswer(await guest.control(verb, relationshipId)).toMatchObject({ ok: true, result: { relationshipId, enabled } });
      expect(openManagedControllerActionCodecV1({ ...guest.opening(), includeInvocation: true })?.workspaceSyncRows)
        .toMatchObject({ relationship: { relationshipId, enabled: !enabled } });
      expect((await guest.readAccount()).relationships).toEqual([expect.objectContaining({ relationshipId, enabled })]);
      expect(await guest.readRunning()).toEqual([expect.objectContaining({ relationshipId, enabled })]);
      expect(JSON.parse(await readFile(record!, 'utf8'))).toMatchObject({ workspaceSyncRows: { relationship: { enabled } } });
    }
    expectAnswer(await guest.control('flush', relationshipId)).toMatchObject({ ok: true, result: { relationshipId, status: { relationshipId } } });
    const status = await (await guest.admit('workspace.sync.relationships.list'))?.controller.list();
    expect(status?.map(value => value.relationshipId)).toEqual([relationshipId]);

    expectAnswer(await guest.control('terminate', relationshipId)).toMatchObject({ ok: true, result: { relationshipId, terminated: true } });
    expect((await guest.readAccount()).relationships).toEqual([]);
    expect(await guest.readRunning()).toEqual([]);
    expect(await readPrivateLinkRecords(setup.installed.machineId, relationshipId)).toEqual([]);
    // Neither the computer's owner nor the target's owner got any of these rows into their Account.
    expect(setup.custodianRows).toEqual(setup.custodianBefore);
    expect(setup.targetAccountRowRequests.filter(path => path.endsWith('/mutate'))).toEqual([]);
  }, 120_000);

  it.each(['removes', 'keeps', 'without the Project cleanup removes'] as const)('reviews and retires a copy on a third person\'s computer and %s its files', async files => {
    const guest = await createEncryptedGuestSync({ role: 'manage', targetCustodianAccountId: 'target-owner', gitReplica: undefined,
      remoteSeed: undefined, isolationOff: undefined, workerCleanCopy: true, withRetainedCopyRemoval: true });
    const { setup } = guest;
    // A copy that Sync made itself: the folder isn't there yet.
    await rmdir(setup.targetPath);
    const relationshipId = expectLink(await guest.create());
    const [expectedRelationship] = (await guest.readAccount()).relationships;
    const link = { workspace: { serverId: setup.installed.homeServerIdentityId, refId: setup.sourceRef.id },
      machineId: setup.installed.machineId, expectedRelationship };
    const reviewed = await guest.copy('inspect', { kind: 'preview', ...link, targetMachineId: 'target-parent',
      targetWorkspaceRefId: setup.targetRef.id });
    expectAnswer(reviewed).toMatchObject({ ok: true, result: { ok: true, preview: { workspaceRefId: setup.targetRef.id } } });
    const review = ProjectWorkerCopyInspectResultV1Schema.parse((reviewed as { result: unknown }).result);
    if (!review.ok) throw new Error('Missing copy review');
    // The review carries neither a sign-in nor any of the person's rows.
    expect(openExternalActionRequesterAccountContextV1({ ...guest.opening(), purpose: { kind: 'external_action' } })).toBeNull();
    const opened = openManagedControllerActionCodecV1({ ...guest.opening(), includeInvocation: true });
    expect(opened).not.toBeNull();
    expect(opened).not.toHaveProperty('workspaceSyncRows');

    const retired = await guest.copy('retire', { ...link, ...(files === 'keeps' ? {} : { removeTargetCopy: {
      workspaceRefId: setup.targetRef.id, rootFingerprint: review.preview.rootFingerprint,
      ...(files === 'removes' ? {} : { skipCleanup: true }) } }) });
    expectAnswer(retired).toMatchObject({ ok: true, result: { status: 'retired' } });
    // This Project has no cleanup, so none was skipped.
    expect((retired as { result: { cleanupSkipped?: true } }).result.cleanupSkipped).toBeUndefined();
    expect(await stat(setup.targetPath).then(() => 'kept', () => 'gone')).toBe(files === 'keeps' ? 'kept' : 'gone');
    expect((await guest.readAccount()).relationships).toEqual([]);
    expect((await guest.readRunning()).map(value => value.relationshipId)).not.toContain(relationshipId);
    expect(setup.custodianRows).toEqual(setup.custodianBefore);
    expect(setup.targetAccountRowRequests.filter(path => path.endsWith('/mutate'))).toEqual([]);
  }, 120_000);

  it('runs the Project cleanup on a removed copy after the yes that the person gave earlier', async () => {
    let agreed: Readonly<{ project: Readonly<{ serverId: string; projectId: string }>; reviewedEffectDigest: string }> | undefined;
    const guest = await createEncryptedGuestSync({ role: 'manage', targetCustodianAccountId: 'target-owner', gitReplica: undefined,
      remoteSeed: undefined, isolationOff: undefined, workerCleanCopy: true, withRetainedCopyRemoval: true,
      readHomePost: async url => new URL(url).pathname === `${PROJECT_TRUST_ROUTE_V1}/list` && agreed ? { status: 200, data: { rows: [{
        project: agreed.project, revision: 1, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
          kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, material: resolveCliAccountScopedCryptoMaterial(guest.setup.credentials)!, randomBytes: tweetnacl.randomBytes,
          writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          payload: { ...agreed, approvedAtMs: 1 } }) } }] } } : undefined });
    const { setup } = guest;
    const project = { serverId: setup.sourceRef.serverId, projectId: setup.targetRef.projectKey! };
    const marker = join(setup.installed.directory, 'cleanup-ran');
    await rmdir(setup.targetPath);
    expectLink(await guest.create());
    // The repository's file, on both sides as Sync leaves it.
    for (const root of [setup.sourcePath, setup.targetPath]) {
      await mkdir(join(root, '.happier'), { recursive: true });
      await writeFile(join(root, '.happier', 'project.json'), JSON.stringify({ version: 1,
        workspace: { teardown: [{ kind: 'command', command: `: > ${marker}` }] } }));
    }
    const [expectedRelationship] = (await guest.readAccount()).relationships;
    const link = { workspace: { serverId: setup.installed.homeServerIdentityId, refId: setup.sourceRef.id },
      machineId: setup.installed.machineId, expectedRelationship };
    // What the person agreed to is the content of these steps, as the copy's computer reads them.
    const asked = await prepareProjectSetup({ workspace: setup.targetRef, projectAssociation: { workspace: setup.targetRef, project },
      requester: { credentials: setup.credentials, serverHttpBaseUrl: 'http://localhost' }, acceptedSetup: { kind: 'ready' }, purpose: 'teardown',
      platform: { os: process.platform, arch: process.arch }, nativeIo: createProjectNativeIo().commandIo,
      checkoutTeardownConsent: digest => Promise.resolve(resolveProjectTeardownConsent(null, digest)) });
    if (asked.kind !== 'pendingApproval') throw new Error(`Expected the setup question, got ${JSON.stringify(asked)}`);
    agreed = { project, reviewedEffectDigest: asked.plan.reviewedEffectDigest };
    const reviewed = await guest.copy('inspect', { kind: 'preview', ...link, targetMachineId: 'target-parent', targetWorkspaceRefId: setup.targetRef.id });
    const review = ProjectWorkerCopyInspectResultV1Schema.parse((reviewed as { result: unknown }).result);
    if (!review.ok) throw new Error('Missing copy review');
    const removed = await guest.copy('retire', { ...link, removeTargetCopy: { workspaceRefId: setup.targetRef.id, rootFingerprint: review.preview.rootFingerprint } });
    expect(removed, JSON.stringify(removed)).toMatchObject({ ok: true, result: { status: 'retired' } });
    expect(JSON.stringify(removed)).not.toContain('cleanupSkipped');
    await expect(access(marker)).resolves.toBeUndefined();
    await expect(access(setup.targetPath)).rejects.toMatchObject({ code: 'ENOENT' });
  }, 120_000);

  it.each(['the same request', 'a new request'] as const)(
    'settles a create whose answer was lost when the person repeats it with %s', async repeat => {
      const guest = await createEncryptedGuestSync();
      loseNextAnswer('workspace.sync.relationship.create');
      expect(await guest.create()).toMatchObject({ ok: false });
      const relationshipId = expectLink(await guest.create(repeat === 'the same request' ? undefined : 'pressed-again'));

      expect((await guest.readAccount()).relationships).toEqual([expect.objectContaining({ relationshipId, enabled: true })]);
      expect(await guest.readRunning()).toEqual([expect.objectContaining({ relationshipId, enabled: true })]);
    }, 120_000);

  it('settles a Stop whose answer was lost when the person repeats it', async () => {
    const guest = await createEncryptedGuestSync();
    const relationshipId = expectLink(await guest.create());
    loseNextAnswer('workspace.sync.relationship.terminate');
    expect(await guest.control('terminate', relationshipId)).toMatchObject({ ok: false });

    expectAnswer(await guest.control('terminate', relationshipId)).toMatchObject({ ok: true, result: { terminated: true } });
    expect((await guest.readAccount()).relationships).toEqual([]);
    expect(await guest.readRunning()).toEqual([]);
  }, 120_000);

  it('refuses a change without the rows before anything happens', async () => {
    const guest = await createEncryptedGuestSync();
    for (const actionId of ['workspace.sync.relationship.create', 'workspace.sync.relationship.terminate'] as const) {
      await expect(guest.admit(actionId)).rejects.toMatchObject({ code: 'workspace_sync_client_required', effectAttempted: false });
    }
    expect((await guest.readAccount()).relationships).toEqual([]);
    expect(await guest.readRunning()).toEqual([]);
  }, 120_000);

  it.each([
    { records: 'with its stored rows', target: "a plain Account's computer" },
    { records: 'without stored rows, once the person resumes it', target: "a plain Account's computer" },
    { records: 'with its stored rows', target: "the person's own encrypted computer" },
    { records: 'without stored rows, once the person resumes it', target: "the person's own encrypted computer" },
  ] as const)(
    'runs the link to $target again after a restart $records', async ({ records, target }) => {
      const guest = await createEncryptedGuestSync(target === "the person's own encrypted computer"
        ? { targetCustodianAccountId: 'member-a', targetResourceMode: 'e2ee', targetKeyNeedsAccountKey: true } : {});
      const relationshipId = expectLink(await guest.create());
      const [record] = await readPrivateLinkRecords(guest.setup.installed.machineId, relationshipId);
      if (records !== 'with its stored rows') {
        const { workspaceSyncRows: _rows, ...older } = JSON.parse(await readFile(record!, 'utf8'));
        await writeFile(record!, JSON.stringify(older));
      }
      await guest.setup.restartSourceParent();
      if (records !== 'with its stored rows') {
        expectAnswer(await guest.control('enable', relationshipId)).toMatchObject({ ok: true, result: { enabled: true } });
      }
      await vi.waitFor(async () => expect(await guest.readRunning())
        .toEqual([{ relationshipId, enabled: true, state: 'watching' }]), { timeout: 60_000, interval: 100 });
    }, 120_000);

  it("runs the link to the person's own computer when its folder is typed with a slash at the end", async () => {
    const guest = await createEncryptedGuestSync({ targetCustodianAccountId: 'member-a', targetResourceMode: 'e2ee', targetKeyNeedsAccountKey: true });
    const { actionInput } = guest.setup.request;
    Object.assign(actionInput, { targetPath: `${actionInput.targetPath}/` });
    const relationshipId = expectLink(await guest.create());
    await vi.waitFor(async () => expect(await guest.readRunning())
      .toEqual([{ relationshipId, enabled: true, state: 'watching' }]), { timeout: 60_000, interval: 100 });
  }, 120_000);

  it.each([
    { row: 'is gone', refusal: { rpcErrorCode: 'relationship_not_owned' } },
    { row: "was written with another person's key", refusal: { message: 'project_account_row_invalid' } },
  ] as const)(
    "doesn't start the link again on the person's own computer when its row in their Account $row", async ({ row, refusal }) => {
      const guest = await createEncryptedGuestSync({ targetCustodianAccountId: 'member-a', targetResourceMode: 'e2ee', targetKeyNeedsAccountKey: true });
      const relationshipId = expectLink(await guest.create());
      if (row === 'is gone') {
        expect(await createProjectAccountSnapshotMutation({ credentials: guest.setup.credentials, serverId: guest.setup.installed.homeServerIdentityId })(
          snapshot => ({ ...snapshot, relationships: [] }))).toMatchObject({ status: 'applied' });
      } else {
        const { rows } = guest.setup;
        const index = rows.findIndex(value => value.key.kind === 'relationship-graph');
        const other = createProjectAccountRowCipherV1({ mode: 'e2ee', writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
          material: { type: 'legacy', secret: new Uint8Array(32).fill(9) }, randomBytes: size => new Uint8Array(size).fill(3) });
        rows[index] = { ...rows[index]!, revision: rows[index]!.revision + 1, content: other.seal({ key: { kind: 'relationship-graph' },
          value: { relationships: [...(await guest.readAccount()).relationships] } }) };
      }
      await guest.setup.restartSourceParent();
      await vi.waitFor(() => expect(guest.setup.fixture.parentManagedWorkspaceSync!.resume(relationshipId)).rejects
        .toMatchObject(refusal), { timeout: 20_000, interval: 100 });
      expect((await guest.readRunning()).filter(link => link.state !== 'error')).toEqual([]);
    }, 120_000);

  const linkOwners = [
    { guest: 'plain', folder: 'shared' }, { guest: 'plain', folder: 'separate user' },
    { guest: 'e2ee', folder: 'shared' }, { guest: 'e2ee', folder: 'separate user' },
  ] as const;
  const createOwnComputerLink = async ({ guest: accountMode, folder }: typeof linkOwners[number]) => {
    executionBoundary.member = folder === 'separate user';
    const guest = await createEncryptedGuestSync({ accountMode, targetCustodianAccountId: 'member-a',
      ...(accountMode === 'e2ee' ? { targetResourceMode: 'e2ee' as const, targetKeyNeedsAccountKey: true } : {}),
      ...(folder === 'separate user' ? { isolationOff: undefined, gitReplica: undefined, remoteSeed: undefined } : {}) });
    const relationshipId = expectLink(await guest.create());
    const deleteLink = async () => expect(await createProjectAccountSnapshotMutation({ credentials: guest.setup.credentials,
      serverId: guest.setup.installed.homeServerIdentityId })(snapshot => ({ ...snapshot, relationships: [] }))).toMatchObject({ status: 'applied' });
    const expectWatching = () => vi.waitFor(async () => expect(await guest.readRunning())
      .toEqual([{ relationshipId, enabled: true, state: 'watching' }]), { timeout: 60_000, interval: 100 });
    return { guest, relationshipId, deleteLink, expectWatching };
  };

  it.each(linkOwners)("runs a $guest guest's link from a $folder folder to their own computer again after a restart", async owner => {
    const { guest, relationshipId, expectWatching } = await createOwnComputerLink(owner);
    await guest.setup.restartSourceParent();
    await expectWatching();
    const { sourcePath, targetPath } = guest.setup;
    const changed = 'changed after the restart';
    await (owner.folder === 'shared' ? writeFile(join(sourcePath, 'payload.txt'), changed)
      : native.identity.run('member', () => writeFile(join(sourcePath, 'payload.txt'), changed)));
    expectAnswer(await guest.control('flush', relationshipId)).toMatchObject({ ok: true });
    expect(await readFile(join(targetPath, 'payload.txt'), 'utf8')).toBe(changed);
  }, 120_000);

  it.each(linkOwners)("doesn't run a $guest guest's link from a $folder folder that they deleted while the computer was off", async owner => {
    const { guest, relationshipId, deleteLink } = await createOwnComputerLink(owner);
    await deleteLink();
    await guest.setup.restartSourceParent();
    await expect(guest.setup.fixture.parentManagedWorkspaceSync!.resume(relationshipId)).rejects.toThrow();
    expect((await guest.readRunning()).filter(link => link.state !== 'error')).toEqual([]);
  }, 120_000);

  it.each(linkOwners)("refuses the kept permit of a $guest guest's link from a $folder folder for another link or after Stop", async owner => {
    const { guest, relationshipId, expectWatching } = await createOwnComputerLink(owner);
    await guest.setup.restartSourceParent();
    await expectWatching();
    const { execution } = guest.setup.fixture.parent.handoffAdapter.listPrivateExecutions!()[0]!;
    const callTarget = execution.callTargetPhase!;
    const prepared: Parameters<typeof callTarget>[0][] = [];
    Object.assign(execution, { callTargetPhase: (descriptor: Parameters<typeof callTarget>[0]) => {
      if (descriptor.routing.phase === 'prepare') prepared.push(descriptor);
      return callTarget(descriptor);
    } });
    for (const verb of ['disable', 'enable'] as const) expectAnswer(await guest.control(verb, relationshipId)).toMatchObject({ ok: true });
    await expectWatching();
    const [kept] = prepared;
    const request = kept!.request as Readonly<{ transientRelationship: Record<string, unknown> }>;
    const { transientRelationship } = request;
    const otherFolder = `${kept!.routing.targetRootPath}-other`;
    const refusals: unknown[] = [];
    for (const changed of [
      { ...kept!, routing: { ...kept!.routing, targetRootPath: otherFolder } },
      { ...kept!, routing: { ...kept!.routing, targetMachineId: guest.setup.installed.machineId } },
      { ...kept!, request: { ...request, transientRelationship: { ...transientRelationship, mode: 'mirror_exactly' } } },
      { ...kept!, request: { ...request, transientRelationship: { ...transientRelationship, relationshipId: 'another-link' } } },
    ]) refusals.push(await callTarget(changed).then(() => 'accepted', error => readRpcErrorCode(error) ?? error.message));
    expect(refusals).toHaveLength(4);
    expect(refusals).not.toContain('accepted');
    await expect(callTarget(kept!)).resolves.toBeDefined();
    expectAnswer(await guest.control('terminate', relationshipId)).toMatchObject({ ok: true, result: { terminated: true } });
    await expect(callTarget(kept!)).rejects.toMatchObject({ rpcErrorCode: 'relationship_not_owned' });
  }, 120_000);
});
