import { signExternalActionApprovalInputV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { enrollPresetRecipient } from '../../../../../../packages/protocol/src/machines/managed/managedMachinePresetContentV1.testkit';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { createElement } from 'react';
import { Pressable } from 'react-native';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { createOtherComputerSignInTokenForTests } from '@/dev/testkit/fixtures/otherComputerSignIn';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ApprovalRequestSchema, ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createAccountEncryptionCurrentnessFixtureForCredentials, createPlainAccountEncryptionCurrentnessFixture, createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { ExternalActionExecutionAuthorizationRequestV1Schema, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { describeApprovalRequestFields } from '@/components/approvals/approvalFieldValues';
import { toSharedFieldRow } from '@/components/approvals/approvalFieldRows';
import { t } from '@/text';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { openExternalActionRequestV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createEmptyActionAutomationPortV1 } from '../../../../../../packages/protocol/src/actions/executor/actionAutomationAdmission.testkit';
import { buildApprovalOriginFailure, type ApprovalStaleReason } from '@happier-dev/protocol/approvals/approvalStaleReason';
import { openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { readSpawnSessionRpcTimeoutMsFromEnv } from '@/sync/domains/session/spawn/spawnSessionRpcTimeout';
import { sessionProjectFilesOpenChildrenV1 } from '@happier-dev/protocol/sessions/creation/sessionProjectFilesOpenV1';
import { SessionSpawnNewResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionSpawnNewInputV2Schema, SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { MemoryDocBodyV1Schema } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { createExistingSessionDirectoryPreflightResult, createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { MACHINE_ACCESS_CLASS_HTTP_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { ActionExecuteFailureSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { WorkflowRunStartRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { storage } from '@/sync/domains/state/storage';
import type { ActionConfirmationReviewInput } from '@/components/approvals/ActionConfirmationReview';
import { CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { PROJECT_TRUST_ROUTE_V1, ProjectWorkflowTrustMutationRequestV1Schema } from '@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { snapshotSessionRolesAtSpawnV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { SessionSetupBodyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSetupBodyV1';
import { SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { requesterMachineNoticeKey } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);

/** A start reads the person's default connected accounts; this person set none. */
function answerNoDefaultAccounts(serverId: string): void {
    harness.answer(serverId, `${CONNECTED_ACCOUNT_CATALOG_ROWS_ROUTE_V1}/purposes`, { body: { status: 'absent' } });
}

async function addHomeWithMachineAccessClass(options: Parameters<typeof harness.addHome>[0], restrictedChoice = false): Promise<string> {
    const serverId = await harness.addHome(options);
    const features = createRootLayoutFeaturesResponse({
        features: { machines: { enabled: true, accessClassRead: { enabled: true }, restrictedChoice: { enabled: restrictedChoice } } },
        capabilities: { serverIdentity: { serverIdentityId: options.serverIdentityId ?? null },
            guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } },
    });
    harness.answer(serverId, '/v1/features', { body: features });
    harness.answer(serverId, '/v1/features/authenticated', { body: features });
    answerNoDefaultAccounts(serverId);
    return serverId;
}

function answerMachineAccessClass(
    serverId: string,
    machine: Readonly<{ id: string; access?: object }>,
    accessClass: () => 'full' | 'restricted' = () => 'full',
    /** The Home's answer that this person's start carries no sign-in. */
    scopedStart?: () => boolean,
): void {
    function project(init: RequestInit | undefined) {
        return new Headers(init?.headers).get(MACHINE_ACCESS_CLASS_HTTP_HEADER_V1) === '1'
            ? { ...machine, accessClass: accessClass(),
                ...(machine.access && scopedStart?.() ? { access: { ...machine.access, sessionStart: 'scoped' as const } } : {}) } : machine;
    }
    harness.answer(serverId, '/v1/machines', { select: (_input, { init }) => ({ body: [project(init)] }) });
    harness.answer(serverId, `/v1/machines/${machine.id}`, { select: (_input, { init }) => ({ body: { machine: project(init) } }) });
}

/** Account KV as the Home stores it, so the told-once row one pass writes is the row the next pass reads. */
function answerAccountKvRows(serverId: string, seeded: readonly Readonly<{ key: string; value: string }>[] = []): string[] {
    const rows = new Map(seeded.map(row => [row.key, { ...row, version: 1 }]));
    const written: string[] = [];
    harness.answer(serverId, 'POST /v1/kv', { select: body => {
        const { mutations } = body as { mutations: { key: string; value: string; version: number }[] };
        const behind = mutations.filter(({ key, version }) => version !== (rows.get(key)?.version ?? -1));
        if (behind.length > 0) return { status: 409, body: { success: false, errors: behind.map(({ key }) => ({ key, error: 'version-mismatch' as const,
            version: rows.get(key)?.version ?? -1, value: rows.get(key)?.value ?? null })) } };
        return { body: { success: true, results: mutations.map(({ key, value }) => {
            written.push(key);
            const version = (rows.get(key)?.version ?? -1) + 1;
            rows.set(key, { key, value, version });
            return { key, version };
        }) } };
    } });
    harness.answer(serverId, 'POST /v1/kv/bulk', { select: body => ({
        body: { values: (body as { keys: string[] }).keys.flatMap(key => rows.get(key) ?? []) },
    }) });
    return written;
}

// The receiving daemon owns the Ask for its own work: Home mints the requester authorization, and the daemon
// carries its review back on the first press for the person's executor to present.
function answerDaemonCarriedReview(serverId: string, serverIdentityId: string, actionId: 'session.spawn_new' | 'workflow.run.start'): void {
    harness.answer(serverId, `/v1/actions/${actionId}/execution-authorization`, { select: body => {
        const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-disclosure-root', installationRecipient: installationRecipientAnswerFixture(installationKeyPairFixture(new Uint8Array(32).fill(9)), 'alice-installation'), binding: {
            accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId,
            machineId: 'alice-machine', installationId: 'alice-installation', custodianAccountId: 'alice',
            accountEncryptionMode: 'plain', actionId, requestId: mint.envelope.requestId,
            target: mint.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mint.envelope),
        } }) };
    } });
    harness.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
        const carried = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        return { body: { v: 1, actionId, requestId: carried.envelope.requestId,
            execution: { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
                effectAttempted: false, details: { review: { actionArgs: carried.envelope.v === 1 ? carried.envelope.input : undefined,
                    preview: { summary: 'Start' } }, reviewDigest: 'R'.repeat(43) } } } };
    } });
}

// Physical Machine dispatch is outside this process. Policy, original-Home
// capture, C41 reads, preview construction and Artifact custody stay real.
const machineDispatch = vi.hoisted(() => vi.fn());
const requesterConsent = vi.hoisted(() => vi.fn<() => Promise<boolean>>());
// The person's answer to a choice dialog: the button they press, or none (dismissed).
const choiceAnswer = vi.hoisted(() => ({ text: null as string | readonly string[] | null, titles: [] as string[],
    asked: [] as { title: string; message: string | undefined; buttons: string[] }[] }));
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { confirm: requesterConsent, alertAsync: async (title, message, buttons) => {
        choiceAnswer.titles.push(title);
        choiceAnswer.asked.push({ title, message, buttons: buttons?.map(button => button.text ?? '') ?? [] });
        buttons?.find(button => [choiceAnswer.text].flat().includes(button.text ?? null))?.onPress?.();
    } } }).module;
});
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: machineDispatch,
}));
const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { callWorkflowAction } = await import('@/sync/domains/workflows/callWorkflowAction');
const { createWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { executeManualSessionSpawnNewAction, buildManualSessionCreationKey } = await import('./sessionSpawnNewAction');
// Keep the real receiving owner in its own compiler program, as the composed spawn suite does.
const currentnessSource = '../../../../../cli/src/daemon/externalActions/daemonExternalActionTargetResolver';
const { createDaemonApprovalExecutionOriginCurrentness } = await vi.importActual<{
    createDaemonApprovalExecutionOriginCurrentness(input: {
        accountId: string; machineId: string; serverId: string;
        resolveCurrentMachineExecutionOriginContext(): Promise<{ serverIdentityId: string; machineId: string }>;
        resolveTarget(): Promise<{ kind: 'machine'; machineId: string }>;
        isAccountCurrent(): Promise<boolean>; listAccountApiTokens(): Promise<{ tokens: [] }>;
        externalActionMachinePublicKey: Uint8Array; verifyExternalExecutionAuthorization(): Promise<boolean>;
    }): NonNullable<ActionExecutorDeps['isApprovalExecutionOriginCurrent']>;
}>(currentnessSource);

describe('requester credential disclosure at the human Action front door', () => {
    beforeEach(async () => {
        await harness.reset(); machineDispatch.mockReset(); requesterConsent.mockReset().mockResolvedValue(false);
        choiceAnswer.text = null; choiceAnswer.titles = []; choiceAnswer.asked = [];
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.show).mockClear();
        machineDispatch.mockImplementation(async request => {
            if (request.method === RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT) {
                return createExistingSessionDirectoryPreflightResult(request.payload);
            }
            throw new Error('Shared raw spawn must not be used');
        });
    });
    afterEach(() => { vi.useRealTimers(); standardCleanup(); });

    it.each([
        'their own Preset', 'several reviewers', 'a detached folder', 'Fix in this Session', 'native Confirm', 'the native Action front door', 'an Agent caller', 'a plugin caller',
    ] as const)('brings the encrypted guest’s disclosure to Review for %s', async (scenario) => {
        await loadSyncSingletonForTests();
        const homeId = 'srv_guest_review_start';
        const secret = new Uint8Array(32).fill(7);
        const credentials = { token: createAccountTokenForTests('bob', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        const serverId = await addHomeWithMachineAccessClass({ name: 'Review Home', serverUrl: 'https://guest-review.test',
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        const features = createRootLayoutFeaturesResponse({ features: { machines: { enabled: true, accessClassRead: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: homeId } } });
        Reflect.set(features.features, 'workflows', { enabled: true });
        harness.answer(serverId, '/v1/features', { body: features });
        harness.answer(serverId, '/v1/features/authenticated', { body: features });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await createSealingLegacyAccountEncryptionCurrentnessFixture({
            secret, homeId, accountId: 'bob',
        }) });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: 'e2ee', accessState: 'ready' } as const };
        answerMachineAccessClass(serverId, machine, () => 'full', () => true);
        harness.answer(serverId, 'GET /v1/machines/alice-machine/access', { body: {
            machineId: machine.id, custodian, access: { ...machine.access, effectiveAccessClass: 'full', sessionStart: 'scoped' },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        const mintPath = '/v1/actions/workflow.run.start/execution-authorization';
        harness.answer(serverId, mintPath, { select: body => {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return mint.workflowRequesterConfirmation
                ? { status: 409, body: { error: 'invalid_request', code: 'target_unavailable' } }
                : { status: 400, body: { error: 'invalid_request', code: 'pq_account_foreign_machine' } };
        } });
        const ask = vi.fn(async () => false);
        const engine = { kind: 'engine', engineId: 'claude', connectedServices: null } as const;
        const sessionId = 'guest-review-session';
        const metadata = { host: 'host', homeDir: '/home', machineId: machine.id, path: '/project' };
        const { sealSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
        const { SecretBoxEncryption } = await import('@/sync/encryption/encryptor');
        const row = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true, metadata });
        if (row.ownerMetadata?.t !== 'plain') throw new Error('Expected owner metadata');
        const [sharedMetadata] = await new SecretBoxEncryption(secret).encrypt([JSON.parse(row.metadata)]);
        const session = { ...row, encryptionMode: 'e2ee', metadata: encodeBase64(sharedMetadata!), dataEncryptionKey: null,
            ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: { type: 'legacy', secret },
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                ownerMetadata: row.ownerMetadata.v, randomBytes: getRandomBytes }) };
        harness.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: { session } });
        harness.answer(serverId, 'POST /v2/sessions/read-batch', { select: body => ({ body: { results: [{ sessionId,
            detail: { status: 200, body: { session } },
            ...((body as { includeTurns?: boolean }).includeTurns !== false
                ? { turns: { status: 200, body: { v: 1, sessionId, updatedAt: 1, turns: [] } } } : {}),
        }] } }) });
        harness.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        const input = {
            ...(scenario === 'a detached folder' ? { target: { kind: 'detached' } } : { sessionId }),
            ...(scenario === 'Fix in this Session' ? { then: 'fix' } : {}),
            cwd: '/project', instructions: 'Review this repository', scope: 'repository',
            reviewers: scenario !== 'several reviewers' ? [{
                kind: 'agent', choice: { kind: 'preset', presetId: 'guest-preset', presetName: 'My guest reviewer' },
                placement: { executionTarget: { serverId: homeId, machineId: machine.id },
                    directory: { kind: 'path', path: '/project' }, terminal: { mode: 'plain' } },
            }] : [engine, engine],
        };
        const executorOptions = { presentUserActionConfirmation: ask };
        let result: ActionExecuteResult | undefined;
        function ReviewStart() {
            const mounted = useMountedActionExecution(serverId, { executorOptions });
            return createElement(Pressable, { testID: 'start-review', disabled: !mounted.ready, onPress: async () => {
                result = await mounted.execute('review.start', input, {
                    ...(scenario === 'a detached folder'
                        ? { externalActionTarget: { kind: 'machine' as const, machineId: machine.id } }
                        : { defaultSessionId: sessionId }),
                    executionRunTargetMachineId: machine.id,
                    ...(scenario === 'native Confirm' ? { confirmed: true as const } : {}),
                });
            } });
        }
        const unattended = scenario === 'an Agent caller' || scenario === 'a plugin caller';
        if (unattended || scenario === 'the native Action front door') {
            const dispatch = createFrontDoorActionExecute(createDefaultActionExecutor(executorOptions));
            result = await dispatch('review.start', input, {
                serverId, expectedAccountId: 'bob', defaultSessionId: sessionId, executionRunTargetMachineId: machine.id,
                ...(scenario === 'an Agent caller' ? { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }
                    : scenario === 'a plugin caller' ? { surface: 'plugin', authority: 'account_automation', actionCaller: { kind: 'plugin', pluginId: 'happier.test' } }
                    : { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } }),
            });
        } else {
            const screen = await renderScreen(createElement(ReviewStart));
            await vi.waitFor(() => expect(screen.findByTestId('start-review')?.props.disabled).toBe(false));
            await screen.pressByTestIdAsync('start-review');
        }

        expect(requesterConsent).not.toHaveBeenCalled();
        expect(choiceAnswer.asked).toEqual([]);
        const mints = harness.requestsFor(mintPath);
        if (unattended) {
            expect(result).toMatchObject({ ok: false });
            expect(mints.map(({ input }) => ExternalActionExecutionAuthorizationRequestV1Schema.parse(input).workflowRequesterConfirmation)
                .filter(Boolean)).toEqual([]);
            return;
        }
        expect(ask).not.toHaveBeenCalled();
        expect(mints, JSON.stringify(result) + ' requests: ' + harness.requests.map(request => request.path).join(' ')).toHaveLength(1);
        const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(mints[0]!.input);
        expect(mint.workflowRequesterConfirmation).toEqual({
            runId: expect.any(String),
            inputDigest: expect.any(String),
            requesterDisclosure: { custodianAccountId: 'alice', effectiveAccessClass: 'full' },
        });
    });

    it.each(['accept', 'missing-key', 'lost-home', 'retire', 'substituted-origin'] as const)('uses fresh Bob private custody for an original native Ask decision (%s)', async scenario => {
        const homeId = 'srv_native_decision_requester';
        const serverUrl = 'https://native-decision-requester.test';
        const serverId = await addHomeWithMachineAccessClass({ name: 'Requester Home', serverUrl, serverIdentityId: homeId,
            accountId: 'bob', currentAccount: true });
        const token = harness.findByServerUrl(serverUrl)?.token;
        if (!token) throw new Error('Missing Bob credentials');
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(3));
        const machineId = 'alice-controller';
        const controller = { ...createPlainMachineRowFixture({ id: machineId, accountId: 'alice' }), kind: 'persistent', active: true,
            installationId: 'alice-installation', ...(scenario === 'missing-key' ? {} : { installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url') }),
            revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: { custodian: { accountId: 'alice', displayName: 'Alice' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } } as const;
        answerMachineAccessClass(serverId, controller);
        const actionId = 'machines.managed.rebuild';
        const nativeInput = { homeId, managedMachineId: 'alice-child', kind: 'rebuild', expectedRevision: 4,
            reviewedEffectDigest: 'a'.repeat(64) };
        const nativeEnvelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: 'original-native-request',
            target: { kind: 'machine', machineId }, input: nativeInput });
        const { target } = nativeEnvelope;
        if (target?.kind !== 'machine') throw new Error('Expected the native Machine target');
        const originalAccount = scenario === 'substituted-origin' ? 'mallory' : 'bob';
        const nativeRoot = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'original-native-home-root', installationRecipient: installationRecipientAnswerFixture(installation, 'alice-installation'), binding: {
            accountId: originalAccount, authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
            machineId, installationId: 'alice-installation', custodianAccountId: 'alice', accountEncryptionMode: 'plain',
            actionId, requestId: nativeEnvelope.requestId, target,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(nativeEnvelope),
        } });
        const request = ApprovalRequestSchema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'system' }, requestedSurface: 'ui', actionId, actionArgs: nativeInput,
            approval: { result: 'required', flow: 'deferred' }, summary: 'Reviewed rebuild',
            executionOriginV1: { v: 1, authority: 'present_user', surface: 'ui', caller: { kind: 'host' },
                serverId, serverIdentityId: homeId, accountId: originalAccount, machineId, target,
                actionId, requestId: nativeEnvelope.requestId, externalActionExecutionAuthorization: nativeRoot,
                externalActionInputSignature: signExternalActionApprovalInputV1({ authorizationToken: nativeRoot.token,
                    actionId, input: nativeInput, target, privateKey: installation.secretKey }) },
        });
        const account = await captureLazyActionAccountContext(serverId);
        let artifactId: string;
        try { artifactId = await account.createArtifact(buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request)); }
        finally { account.dispose(); }
        requesterConsent.mockResolvedValue(false);
        let boxedDecisions = 0;
        // The mounted handler supplies no id; consume the existing UI host's
        // invocation identity rather than adding a second nonce owner.
        let decisionRequestId: string | undefined;
        harness.answer(serverId, '/v1/actions/approval.request.decide/execution-authorization', { select: async body => {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(mint.envelope.requestId).toBeTruthy();
            decisionRequestId = mint.envelope.requestId;
            expect(mint.envelope).toMatchObject({ requestId: decisionRequestId, target: { kind: 'machine', machineId },
                input: expect.objectContaining({ artifactId, decision: 'approve' }) });
            if (scenario === 'retire') await harness.switchAccount(serverId, 'carol');
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'fresh-decision-home-root', installationRecipient: installationRecipientAnswerFixture(installation, 'alice-installation'), binding: {
                accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
                machineId, installationId: 'alice-installation', custodianAccountId: 'alice', accountEncryptionMode: 'plain',
                actionId: 'approval.request.decide', requestId: decisionRequestId, target: mint.envelope.target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mint.envelope),
            } }) };
        } });
        const nativeResult = { kind: 'conflict', currentRevision: 5 };
        const receiverCurrentness = createDaemonApprovalExecutionOriginCurrentness({
            accountId: 'bob', machineId, serverId,
            // The authenticated Home and its authorization verifier are external boundaries.
            resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: homeId, machineId }),
            resolveTarget: async () => ({ kind: 'machine', machineId }), isAccountCurrent: async () => true,
            listAccountApiTokens: async () => ({ tokens: [] }), externalActionMachinePublicKey: installation.publicKey,
            verifyExternalExecutionAuthorization: async () => true,
        });
        let effects = 0;
        harness.answer(serverId, '/v1/actions/approval.request.decide', { select: async body => {
            const carried = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(openExternalActionRequesterAccountContextV1({ authorization: carried.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId, installationId: 'alice-installation', serverIdentityId: homeId,
                installationXWing: installationXWingFixture(installation.secretKey) })).toEqual({ token: createOtherComputerSignInTokenForTests('bob', machineId) });
            expect(JSON.stringify(carried)).not.toContain(token);
            const stored = ApprovalRequestV2Schema.parse(JSON.parse(harness.artifacts(serverId).readPlainBody(artifactId) ?? 'null'));
            // The decision rides to the origin daemon with the Artifact still open; the receiver records the approval.
            expect(stored).toMatchObject({ status: 'open', executionOriginV1: {
                requestId: 'original-native-request', externalActionExecutionAuthorization: nativeRoot } });
            expect(JSON.stringify(stored)).not.toContain('requesterAccountContext');
            boxedDecisions += 1;
            let reason: ApprovalStaleReason | undefined;
            const { executionOriginV1: origin } = stored;
            if (!origin) throw new Error('Expected the stored Approval execution origin');
            const admitted = await receiverCurrentness({ origin, request: stored,
                reportStale: value => { reason = value; } });
            if (admitted) effects++;
            if (!admitted && !reason) throw new Error('Receiver omitted its stale reason');
            return { body: { v: 1, actionId: 'approval.request.decide', requestId: decisionRequestId,
                execution: admitted ? { ok: true, result: nativeResult }
                    : { ...buildApprovalOriginFailure(reason!), effectAttempted: false } } };
        } });
        machineDispatch.mockResolvedValue({ ok: false, errorCode: 'missing_private_requester', error: 'missing_private_requester' });
        if (scenario === 'lost-home') {
            const { removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
            await removeServerProfile(serverId);
        }
        const pending = createFrontDoorActionExecute(createDefaultActionExecutor())('approval.request.decide',
            { artifactId, decision: 'approve' }, { surface: 'ui', serverId, expectedAccountId: 'bob' });
        if (scenario === 'lost-home') {
            await expect(pending).rejects.toThrow('action_home_not_found');
            expect(machineDispatch).not.toHaveBeenCalled();
            expect(boxedDecisions).toBe(0);
            return;
        }
        const result = await pending;
        expect(requesterConsent).not.toHaveBeenCalled();
        expect(machineDispatch).not.toHaveBeenCalled();
        expect(boxedDecisions, JSON.stringify(result)).toBe(scenario === 'accept' || scenario === 'substituted-origin' ? 1 : 0);
        expect(effects).toBe(scenario === 'accept' ? 1 : 0);
        if (scenario === 'accept') expect(result).toEqual({ ok: true, result: nativeResult });
        // The decision rides to the origin daemon with the Artifact still open, so the receiver's typed refusal
        // is the Action's own failure rather than a recorded `failed` settlement.
        else if (scenario === 'substituted-origin') expect(result, JSON.stringify(result)).toMatchObject({ ok: false,
            errorCode: 'approval_stale', effectAttempted: false, details: { reason: 'credential_changed' } });
        else if (result.ok) expect(result.result).toMatchObject({ status: 'failed', execution: { ok: false } });
        else expect(result.errorCode).toBeTruthy();
    });

    it.each([
        { actionId: 'workflow.run.start', lifetimeSession: false, accessClass: 'full' },
        { actionId: 'workflow.trigger.add', lifetimeSession: false, accessClass: 'full' },
        { actionId: 'workflow.trigger.update', lifetimeSession: false, accessClass: 'full' },
        { actionId: 'workflow.trigger.add', lifetimeSession: true, accessClass: 'full' },
        { actionId: 'workflow.trigger.add', lifetimeSession: false, accessClass: 'restricted' },
        { actionId: 'workflow.trigger.update', lifetimeSession: false, accessClass: 'restricted' },
        { actionId: 'workflow.run.start', lifetimeSession: false, accessClass: 'restricted' },
        { actionId: 'workflow.run.start', lifetimeSession: false, accessClass: 'restricted-scoped' },
        { actionId: 'workflow.trigger.add', lifetimeSession: false, accessClass: undefined },
        { actionId: 'workflow.trigger.add', lifetimeSession: false, accessClass: 'refused' },
        { actionId: 'workflow.trigger.add', lifetimeSession: false, accessClass: 'http-refused' },
        { actionId: 'workflow.trigger.add', lifetimeSession: false, accessClass: 'machine-unavailable' },
        { actionId: 'workflow.trigger.add', lifetimeSession: false, accessClass: 'unreachable' },
        { actionId: 'workflow.run.start', lifetimeSession: false, accessClass: 'refused' },
        { actionId: 'workflow.trigger.add', lifetimeSession: false, accessClass: 'key_pending' },
    ] as const)(
        'reviews requester retention before approving $actionId on a shared Machine (Session lifetime=$lifetimeSession, class=$accessClass)', async ({ actionId, lifetimeSession, accessClass }) => {
        const scopedStart = accessClass === 'restricted-scoped';
        const serverId = await addHomeWithMachineAccessClass({ name: 'Workflow requester Home', serverUrl: 'https://workflow-disclosure.test',
            serverIdentityId: 'srv_workflow_disclosure', accountId: 'bob', currentAccount: true });
        await harness.requireUiApproval(serverId, actionId);
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } as const };
        answerMachineAccessClass(serverId, machine);
        harness.answer(serverId, '/v1/machines/alice-machine/access', accessClass === 'refused'
            ? { body: { kind: 'refused', code: 'access_denied' } }
            : accessClass === 'http-refused' ? { status: 403, body: { kind: 'refused', code: 'access_denied' } }
            : accessClass === 'machine-unavailable' ? { body: { kind: 'refused', code: 'machine_unavailable' } }
            : accessClass === 'unreachable' ? { status: 503, body: { error: 'unavailable' } } : { body: {
            machineId: 'alice-machine', custodian, access: { ...machine.access,
                ...(accessClass === 'key_pending' ? { accessState: 'key_pending' } : scopedStart
                    ? { effectiveAccessClass: 'restricted', sessionStart: 'scoped' } : { effectiveAccessClass: accessClass }) },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        harness.answer(serverId, '/v3/automations/workflow-trigger', { body: {
            id: 'workflow-trigger', name: 'Workflow trigger', description: null, enabled: true,
            targetType: null, existingSessionId: null, templateVersion: 1, lastRunAt: null, createdAt: 1, updatedAt: 1,
            assignments: [{ machineId: 'alice-machine', enabled: true, priority: 0, updatedAt: 1 }],
            triggers: [], templateCiphertext: 'opaque-retained-recipe',
        } });
        const definition = { version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'Hello' } } },
            { kind: 'code', id: 'tell', name: 'Tell me', code: 'return await mcp.docs.search({});' }] };
        if (actionId === 'workflow.run.start') answerDaemonCarriedReview(serverId, 'srv_workflow_disclosure', actionId);
        const project = { machineId: 'alice-machine', directory: '/repo' };
        const scheduledTrigger = { kind: 'schedule', enabled: true,
            schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } };
        const previousSessions = storage.getState().sessions;
        if (lifetimeSession) storage.setState({ sessions: { ...previousSessions,
            'session-one': createSessionFixture({ id: 'session-one', serverId,
                metadata: { ...createSessionFixture().metadata!, machineId: project.machineId, path: project.directory } }),
        } });
        const input = actionId === 'workflow.run.start' ? {
            runId: '22222222-2222-4222-8222-222222222222', source: { kind: 'inline', definition },
        } : actionId === 'workflow.trigger.add' ? {
            target: { kind: 'inline', definition }, trigger: scheduledTrigger,
            ...(lifetimeSession ? { lifetimeSession: { sessionId: 'session-one' } } : { project }),
        } : {
            automationId: 'workflow-trigger', expectedRevision: 1, patch: { enabled: true },
        };
        const controller = new AbortController();
        const pending = createFrontDoorActionExecute(createDefaultActionExecutor())(actionId, input, {
            surface: 'ui', serverId, actionRequestId: `disclosure-${actionId}`, signal: controller.signal,
            externalActionTarget: { kind: 'machine', machineId: 'alice-machine' },
        });
        try {
            const result = await pending;
            if (accessClass !== 'full' && !scopedStart) {
                expect(ActionExecuteFailureSchema.parse(result)).toMatchObject({ ok: false,
                    errorCode: accessClass === 'key_pending' ? 'session_data_key_unavailable'
                        : accessClass === 'unreachable' ? 'machine_access_request_failed'
                        : accessClass === 'machine-unavailable' ? 'target_unavailable'
                        : 'access_denied' });
                if (accessClass === 'restricted') expect(result).toMatchObject({ failureCause: { nativeErrorReason: 'restricted_machine' } });
                if (accessClass === 'refused' && actionId === 'workflow.trigger.add') {
                    expect(WorkflowActionFailureV1Schema.parse(result)).toMatchObject({ errorCode: 'access_denied', effectAttempted: false,
                        failureCause: { errorCode: 'access_denied' } });
                }
                const { Modal } = await import('@/modal');
                expect(vi.mocked(Modal.show).mock.calls.some(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal')).toBe(false);
                expect(machineDispatch).not.toHaveBeenCalled();
                expect(harness.requestsFor(`/v1/actions/${actionId}`)).toEqual([]);
                expect(harness.requestsFor(`/v1/actions/${actionId}/execution-authorization`)).toEqual([]);
                expect(harness.artifacts(serverId).list()).toEqual([]);
                return;
            }
            expect(result, JSON.stringify(result) + ' requests: ' + harness.requests.map(request => request.path).join(' ')).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            const { Modal } = await import('@/modal');
            const review = vi.mocked(Modal.show).mock.calls.find(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal')?.[0];
            // The generic Modal boundary erases its component-specific props.
            const request = review?.props as ActionConfirmationReviewInput | undefined;
            if (!request) throw new Error('Missing native confirmation review');
            expect(request).toMatchObject({ actionId, preview: { requesterCredentialDisclosure: {
                disposition: 'ordinary_requester', accountId: 'bob', machineId: 'alice-machine', fullSignIn: !scopedStart,
            } } });
            const { readApprovalPreviewSummary } = await import('@/components/approvals/actionApprovalPresentation');
            const { t } = await import('@/text');
            const summary = readApprovalPreviewSummary(request.preview, request);
            const fullSignIn = t('machineRequester.fullSignIn', {
                machine: 'alice-machine', retention: actionId === 'workflow.run.start' ? 'run' : 'trigger',
            });
            const codeStep = t('workflows.start.codeStepTools', { steps: 'Tell me', count: 1 });
            if (scopedStart) {
                expect(summary).toContain(codeStep);
                expect(summary).not.toContain(fullSignIn);
                expect(summary).toContain(t('machineRequester.scopedRunSignIn', { machine: 'alice-machine' }));
            } else {
                expect(summary).toContain(fullSignIn);
                expect(summary).not.toContain(codeStep);
            }
            expect(machineDispatch).not.toHaveBeenCalled();
            expect(harness.requestsFor(`/v1/actions/${actionId}`)).toEqual([]);
            // No requester authorization is minted (and no credential sealed) before the person confirms.
            expect(harness.requestsFor(`/v1/actions/${actionId}/execution-authorization`)).toEqual([]);
            expect(harness.artifacts(serverId).list()).toEqual([]);
        } finally { controller.abort(); await pending; storage.setState({ sessions: previousSessions }); }
    });

    // P03 14:32Z Option 1: one requester review with the disclosure; only the confirmed start relays.
    // The target is the effective one: named by the caller, or inherited from the origin Session.
    // GUARDS 16:09: the confirmed mint carries { runId, inputDigest, requesterDisclosure } from that same review; a declined review mints nothing.
    // The requester disposition requires that review under any policy: an Account that never chose one, or chose Allowed, still confirms.
    it.each([
        ['explicit target', 'confirm', 'default'], ['origin Session', 'confirm', 'default'], ['explicit target', 'decline', 'default'],
        ['explicit target', 'confirm', 'allowed'], ['explicit target', 'confirm', 'ask'],
        ['explicit target', 'confirm', 'default', 'receiver review'],
        ['form disclosure', 'confirm', 'default', 'receiver review'],
    ] as const)('relays a Workflow start on another person\'s Machine with the requester disclosure (%s, %s, %s policy)', async (targetFrom, answer, policy, daemonOutcome?) => {
        const serverId = await addHomeWithMachineAccessClass({ name: 'Workflow requester Home', serverUrl: 'https://workflow-confirmed.test',
            serverIdentityId: 'srv_workflow_confirmed', accountId: 'bob', currentAccount: true });
        const originSessionId = 'alice-machine-origin';
        harness.answer(serverId, 'POST /v2/sessions/read-batch', { body: { results: [{ sessionId: originSessionId, detail: { status: 200, body: {
            session: createPlainSessionCurrentProjectionRecordFixture({ id: originSessionId, metadata: { host: 'host', homeDir: '/home',
                machineId: 'alice-machine', path: '/agent/repo', sessionWorkspaceLocationV1: { v: 1, machineId: 'alice-machine',
                    agentPath: '/agent/repo', machinePath: '/host/repo' } } }),
        } } }] } });
        if (policy !== 'default') await harness.setActionPolicy(serverId, 'workflow.run.start', 'ui', policy);
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } as const };
        answerMachineAccessClass(serverId, machine);
        harness.answer(serverId, '/v1/machines/alice-machine/access', { body: {
            machineId: 'alice-machine', custodian, access: { ...machine.access, effectiveAccessClass: 'full' },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        const mintPath = '/v1/actions/workflow.run.start/execution-authorization';
        harness.answer(serverId, mintPath, { select: body => {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            // As the Home does, a foreign start without the requester's confirmation is refused before any effect.
            if (!mint.workflowRequesterConfirmation) return { status: 409, body: { error: 'invalid_request', code: 'workflow_requester_confirmation_required' } };
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-confirmed-root', installationRecipient: installationRecipientAnswerFixture(installationKeyPairFixture(new Uint8Array(32).fill(9)), 'alice-installation'), binding: {
                accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: 'srv_workflow_confirmed',
                machineId: 'alice-machine', installationId: 'alice-installation', custodianAccountId: 'alice',
                accountEncryptionMode: 'plain', actionId: 'workflow.run.start', requestId: mint.envelope.requestId,
                target: mint.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mint.envelope),
            } }) };
        } });
        const receiverReview = {
            ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
            details: { review: { actionArgs: null, preview: { summary: 'Review the receiving Machine' } }, reviewDigest: 'R'.repeat(43) },
        } as const;
        harness.answer(serverId, '/v1/actions/workflow.run.start', { select: body => {
            const carried = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: { v: 1, actionId: 'workflow.run.start', requestId: carried.envelope.requestId,
                execution: daemonOutcome === 'receiver review' ? receiverReview
                    : { ok: false, errorCode: 'target_unavailable', error: 'target_unavailable', effectAttempted: false } } };
        } });
        const prompts: Array<Readonly<{ preview: unknown; mintsBefore: number }>> = [];
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async ({ preview }) => {
            prompts.push({ preview, mintsBefore: harness.requestsFor(mintPath).length });
            return answer === 'confirm';
        } });
        const definition = { version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'Hello' } } }] };
        const result = await createFrontDoorActionExecute(executor)('workflow.run.start', {
            runId: '44444444-4444-4444-8444-444444444444', source: { kind: 'inline', definition },
        }, { surface: 'ui', serverId, actionRequestId: 'confirmed-workflow-start',
            ...(targetFrom === 'origin Session' ? { defaultSessionId: originSessionId }
                : { externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } as const }),
            ...(targetFrom === 'form disclosure' ? { workflowStartFormDisclosure: { machineId: 'alice-machine',
                requesterDisclosure: { custodianAccountId: 'alice', effectiveAccessClass: 'full' } } } : {}) });
        if (targetFrom === 'form disclosure') {
            expect(prompts).toEqual([{ mintsBefore: 1, preview: expect.anything() }]);
        } else {
            expect(prompts, JSON.stringify(prompts)).toHaveLength(daemonOutcome === 'receiver review' ? 2 : 1);
            expect(prompts[0]).toMatchObject({ mintsBefore: 0, preview: { requesterCredentialDisclosure: {
                disposition: 'ordinary_requester', accountId: 'bob', machineId: 'alice-machine',
            } } });
        }
        const mints = harness.requestsFor(mintPath);
        if (answer === 'decline') {
            expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            expect(mints).toEqual([]);
            return;
        }
        expect(mints.length).toBeGreaterThanOrEqual(1);
        const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(mints[0]!.input);
        // The confirmed relay goes to the reviewed Machine, with the Project the origin Session supplied.
        expect(mint.envelope.target).toMatchObject({
            kind: 'machine', machineId: 'alice-machine',
            ...(targetFrom === 'origin Session' ? { project: { machineId: 'alice-machine', directory: '/host/repo' } } : {}) });
        // The mint binds the exact relayed Run and the disclosure the person confirmed.
        const relayedRun = WorkflowRunStartRequestV1Schema.parse('input' in mint.envelope ? mint.envelope.input : undefined);
        expect(mint.workflowRequesterConfirmation).toEqual({ runId: '44444444-4444-4444-8444-444444444444',
            inputDigest: computeActionInputApprovalDigestV1('workflow.run.start', relayedRun),
            requesterDisclosure: { custodianAccountId: 'alice', effectiveAccessClass: 'full' } });

        if (daemonOutcome === 'receiver review') {
            expect(result).toMatchObject(receiverReview);
            return;
        }

        // An earlier confirmation never answers the next Start: it asks again and carries its own Run.
        const nextRunId = '44444444-4444-4444-8444-444444444445';
        await createFrontDoorActionExecute(executor)('workflow.run.start', { runId: nextRunId, source: { kind: 'inline', definition } },
            { surface: 'ui', serverId, actionRequestId: 'confirmed-workflow-start-again',
                externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } });
        expect(prompts).toHaveLength(2);
        const laterMints = harness.requestsFor(mintPath).slice(mints.length)
            .map(request => ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.input).workflowRequesterConfirmation?.runId);
        expect(laterMints.length).toBeGreaterThanOrEqual(1);
        expect(new Set(laterMints)).toEqual(new Set([nextRunId]));

        if (policy === 'ask') return;
        // The person's own press on a Board button an agent wrote is theirs (owner 12-14): it opens the same one requester review.
        const boardRunId = '44444444-4444-4444-8444-444444444446';
        const mintsBeforeBoard = harness.requestsFor(mintPath).length;
        await createFrontDoorActionExecute(executor)('workflow.run.start', { runId: boardRunId, source: { kind: 'inline', definition } },
            { surface: 'ui', serverId, actionRequestId: 'board-workflow-start', agentAuthoredContent: true,
                externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } });
        expect(prompts).toHaveLength(3);
        expect(prompts[2]).toMatchObject({ mintsBefore: mintsBeforeBoard, preview: { requesterCredentialDisclosure: { disposition: 'ordinary_requester' } } });
        const boardMints = harness.requestsFor(mintPath).slice(mintsBeforeBoard)
            .map(request => ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.input).workflowRequesterConfirmation?.runId);
        expect(boardMints.length).toBeGreaterThanOrEqual(1);
        expect(new Set(boardMints)).toEqual(new Set([boardRunId]));

        // Hosted HTML is automation: it opens no review, so its start carries no confirmation for the Home to accept.
        const mintsBeforeHosted = harness.requestsFor(mintPath).length;
        const hostedStart = await createFrontDoorActionExecute(executor)('workflow.run.start', { runId: '44444444-4444-4444-8444-444444444447', source: { kind: 'inline', definition } },
            { surface: 'ui', serverId, actionRequestId: 'hosted-workflow-start', authority: 'account_automation', agentAuthoredContent: true,
                externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } });
        expect(prompts).toHaveLength(3);
        expect(hostedStart, JSON.stringify(hostedStart)).toMatchObject({ ok: false, errorCode: 'workflow_requester_confirmation_required' });
        for (const request of harness.requestsFor(mintPath).slice(mintsBeforeHosted)) {
            expect(ExternalActionExecutionAuthorizationRequestV1Schema.parse(request.input).workflowRequesterConfirmation).toBeUndefined();
        }
    });

    // The window here can't list the steps' Actions, only the receiving computer works them out. The computer runs the real
    // Action executor; its Run storage and the network are outside this process.
    // What only that computer finds, such as a step with a Team's sign-in, is shown once more before the start.
    it.each([
        ['a message step', false, [true]], ['a Team\'s sign-in', true, [true, true]], ['a Team\'s sign-in, declined', true, [true, false]],
    ] as const)('starts a confirmed Workflow on another person\'s Machine (%s)', async (_step, findsTeamSignIn, answers) => {
        const { createExternalActionAccountHttpBoundary } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
        const actionId = 'workflow.run.start';
        const serverUrl = 'https://workflow-message.test';
        const serverId = await addHomeWithMachineAccessClass({ name: 'Workflow message Home', serverUrl,
            serverIdentityId: 'srv_workflow_message', accountId: 'bob', currentAccount: true });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const runId = '44444444-4444-4444-8444-444444444448';
        const started: unknown[] = [];
        const teamCredentialSources = [{ teamId: 'team-a', resourceId: 'resource-a', teamName: 'Team A', accountName: 'Build account' }];
        const receiver = createActionExecutor({
            actionAutomations: createEmptyActionAutomationPortV1('bob'),
            prepareHostReviewedChildren: async () => ({ children: [
                { action: 'session.message.send', role: 'tell', input: { sessionId: 'own-session', message: 'Done' } }],
                ...(findsTeamSignIn ? { approvalPreview: { teamCredentialSources } } : {}) }),
            workflowAction: async (args: { input: unknown }) => {
                started.push(args.input);
                return { admission: 'created', run: { sourceArtifactId: null, ownerAccountId: 'bob', visibleTeamId: null, id: runId,
                    origin: { kind: 'direct' }, state: 'queued', revision: 0, attentionRequired: false, failureUnseen: false,
                    invocationAttentionRequired: false, attentionSeenFailureAt: null, finishedAt: null, machineId: 'alice-machine',
                    workflowCustodyState: 'pending', originDeliveryAckRevision: null, availability: { pause: true, resumeBoundary: false,
                        restoreWorkspace: false, cancel: true, inspectExecution: false, disabledReasons: [] },
                    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } };
            },
        } as unknown as ActionExecutorDeps);
        const boundary = await createExternalActionAccountHttpBoundary({ serverUrl, serverIdentityId: 'srv_workflow_message', accountId: 'bob',
            custodian: { accountId: 'alice', displayName: 'Alice' }, machineId: 'alice-machine', installationId: 'alice-installation',
            actionId, tokenEpoch: 0, failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
            async execute(input, { target, invocation, authorization, requestId }) {
                const result = await receiver.execute(actionId, input, { surface: 'ui', authority: 'present_user', actionCaller: invocation.caller,
                    presentUserConfirmation: invocation.presentUserConfirmation, interactivePresentation: 'unavailable', serverId: 'srv_workflow_message',
                    serverIdentityId: 'srv_workflow_message', runtimeAccountId: 'bob', actionRequestId: requestId, externalActionTarget: target,
                    actionsSettings: { v: 1, actions: {} }, externalActionExecutionAuthorization: authorization });
                return result.ok ? result.result : result;
            } });
        answerMachineAccessClass(serverId, boundary.machine);
        harness.answer(serverId, '/v1/machines/alice-machine/access', { body: { machineId: 'alice-machine',
            custodian: { accountId: 'alice', displayName: 'Alice' }, access: { ...boundary.machine.access, effectiveAccessClass: 'full' },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [] } });
        for (const path of [`/v1/actions/${actionId}/execution-authorization`, `/v1/actions/${actionId}`]) {
            harness.answer(serverId, path, { select: async (_input, { init }) => {
                const response = await boundary.handle(new URL(path, serverUrl), init);
                return { status: response!.status, body: await response!.json() };
            } });
        }
        const prompts: unknown[] = [];
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async ({ preview }) => {
            prompts.push(preview);
            return answers[prompts.length - 1] ?? false;
        } });
        const actionArgs = { runId, source: { kind: 'inline', definition: { version: 1, blocks: [
            { kind: 'action', id: 'tell', actionId: 'session.message.send', input: { sessionId: { kind: 'literal', value: 'own-session' },
                message: { kind: 'literal', value: 'Done' } } }] } } };
        const result = await createFrontDoorActionExecute(executor)(actionId, actionArgs,
            { surface: 'ui', serverId, actionRequestId: 'message-workflow-start', externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } });
        expect(prompts, JSON.stringify(result)).toHaveLength(answers.length);
        if (findsTeamSignIn) {
            const { readApprovalPreviewSummary } = await import('@/components/approvals/actionApprovalPresentation');
            expect(readApprovalPreviewSummary(prompts[1], { actionId, actionArgs })).toContain('Build account');
            expect(prompts[1]).toMatchObject({ requesterCredentialDisclosure: { accountId: 'bob', machineId: 'alice-machine' } });
        }
        const confirmed = answers.every(Boolean);
        expect(result, JSON.stringify(result)).toMatchObject(confirmed
            ? { ok: true, result: { admission: 'created', run: { id: runId } } } : { ok: false, errorCode: 'approval_canceled' });
        expect(started).toHaveLength(confirmed ? 1 : 0);
    });

    // GUARDS 16:04 / P03 16:04: the Home refuses a missing, replayed or stale requester confirmation before any effect.
    // The person sees that typed cause; nothing is relayed and nothing starts.
    it.each(['workflow_requester_confirmation_required', 'approval_stale'] as const)('shows the Home\'s %s refusal of a confirmed foreign Workflow start, and starts nothing', async code => {
        const serverId = await addHomeWithMachineAccessClass({ name: 'Workflow refused Home', serverUrl: 'https://workflow-refused.test',
            serverIdentityId: 'srv_workflow_refused', accountId: 'bob', currentAccount: true });
        await harness.requireUiApproval(serverId, 'workflow.run.start');
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } as const };
        answerMachineAccessClass(serverId, machine);
        harness.answer(serverId, '/v1/machines/alice-machine/access', { body: {
            machineId: 'alice-machine', custodian, access: { ...machine.access, effectiveAccessClass: 'full' as const },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        harness.answer(serverId, '/v1/actions/workflow.run.start/execution-authorization', { status: 409, body: { error: 'invalid_request', code } });
        const prompts: unknown[] = [];
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async ({ preview }) => { prompts.push(preview); return true; } });
        const definition = { version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'Hello' } } }] };
        const result = await createFrontDoorActionExecute(executor)('workflow.run.start', {
            runId: '55555555-5555-4555-8555-555555555555', source: { kind: 'inline', definition },
        }, { surface: 'ui', serverId, actionRequestId: `refused-${code}`,
            externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } });
        expect(prompts).toHaveLength(1);
        expect(result, JSON.stringify(result) + ' requests: ' + harness.requests.map(request => request.path).join(' ')).toMatchObject({ ok: false, errorCode: code });
        expect(harness.requestsFor('/v1/actions/workflow.run.start')).toEqual([]);
        expect(harness.artifacts(serverId).list()).toEqual([]);
    });

    // An Agent on another person's computer asked for this start. That computer signed nothing, so the person's App
    // sends exactly what the stored request says, as their own start.
    it.each(['starts', 'reviewed there', 'review dismissed', 'refused', 'Session on another computer', 'Session on the own computer'] as const)("starts what a Session on another person's computer asked for, once the person approves (%s)", async outcome => {
        const homeId = 'srv_workflow_asked';
        const serverId = await addHomeWithMachineAccessClass({ name: 'Workflow asked Home', serverUrl: 'https://workflow-asked.test',
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true });
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const own = outcome === 'Session on the own computer';
        const machineId = own ? 'bob-machine' : 'alice-machine';
        const custodian = own ? { accountId: 'bob', displayName: 'Bob' } : { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: machineId, accountId: custodian.accountId }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } as const };
        answerMachineAccessClass(serverId, machine);
        harness.answer(serverId, `/v1/machines/${machineId}/access`, { body: {
            machineId, custodian, access: { ...machine.access, effectiveAccessClass: 'full' as const },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        const target = { kind: 'machine', machineId, project: { machineId, directory: '/work/shop' } } as const;
        // Where the App itself reaches the Session that asked.
        const sessionMachineId = outcome === 'Session on another computer' ? 'alice-second' : machineId;
        harness.answer(serverId, 'POST /v2/sessions/read-batch', { body: { results: [{ sessionId: 'asking-session', detail: { status: 200, body: {
            session: createPlainSessionCurrentProjectionRecordFixture({ id: 'asking-session', metadata: { host: 'host', homeDir: '/home',
                machineId: sessionMachineId, path: '/work/shop' } }),
        } } }] } });
        const runId = '88888888-8888-4888-8888-888888888888';
        const actionArgs = WorkflowRunStartRequestV1Schema.parse({ runId, inputs: { request: 'Say hello' },
            source: { kind: 'inline', definition: getWorkflowStarterExamplesV1().find(example => example.key === 'ask-once')!.definition } });
        const request = ApprovalRequestSchema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'agent', sessionId: 'asking-session' }, requestedSurface: 'agent',
            actionId: 'workflow.run.start', actionArgs, approval: { result: 'required', flow: 'deferred' }, summary: 'Start workflow',
            preview: { actionId: 'workflow.run.start', actionArgs, summary: 'Start workflow', requesterCredentialDisclosure: {
                disposition: 'ordinary_requester', accountId: 'bob', machineId, custodian: { accountId: 'alice', displayName: 'Alice' }, effectiveAccessClass: 'full',
                fullSignIn: true, selectedPurposeRuntimeAuth: true, hostCanInspectLocalProcess: true } },
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', caller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 },
                serverId: homeId, serverIdentityId: homeId, accountId: 'bob', sessionId: 'asking-session', machineId, target,
                actionId: 'workflow.run.start', requestId: 'asked-by-the-agent' } });
        const account = await captureLazyActionAccountContext(serverId);
        let artifactId: string;
        try { artifactId = await account.createArtifact(buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request)); }
        finally { account.dispose(); }

        // The question says where it runs, why their App has to do it and what goes along.
        const { readApprovalPreviewSummary } = await import('@/components/approvals/actionApprovalPresentation');
        const { t } = await import('@/text');
        const question = readApprovalPreviewSummary(request.preview, request);
        expect(question).toContain(t('machineRequester.startsFromApp', { machine: machineId, directory: '/work/shop' }));
        expect(question).toContain(t('machineRequester.fullSignIn', { machine: machineId, retention: 'run' }));

        const minted: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>[] = [];
        harness.answer(serverId, '/v1/actions/workflow.run.start/execution-authorization', { select: body => {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            minted.push(mint);
            if (outcome === 'refused') return { status: 409, body: { error: 'invalid_request', code: 'approval_stale' } };
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'asked-start-root', installationRecipient: installationRecipientAnswerFixture(installationKeyPairFixture(new Uint8Array(32).fill(9)), 'alice-installation'), binding: {
                accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
                machineId, installationId: 'alice-installation', custodianAccountId: custodian.accountId,
                accountEncryptionMode: 'plain', actionId: 'workflow.run.start', requestId: mint.envelope.requestId,
                target: mint.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mint.envelope),
            } }) };
        } });
        const started: unknown[] = [];
        harness.answer(serverId, '/v1/actions/workflow.run.start', { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            const reviews = outcome !== 'starts' && started.length === 0;
            started.push(envelope);
            return { body: { v: 1, actionId: 'workflow.run.start', requestId: envelope.requestId, execution: reviews
                ? { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required', effectAttempted: false,
                    details: { review: { actionArgs, preview: { summary: 'Files of the Project' } }, reviewDigest: 'R'.repeat(43) } }
                : { ok: true, result: { run: createWorkflowRunSummaryFixture({ id: runId, machineId: 'alice-machine', origin: { kind: 'direct' } }), admission: 'created' } } } };
        } });
        const shown: unknown[] = [];
        const approve = () => createFrontDoorActionExecute(createDefaultActionExecutor({
            presentUserActionConfirmation: async ({ actionId, preview }) => { shown.push([actionId, preview]); return outcome !== 'review dismissed'; },
        }))('approval.request.decide', { artifactId, decision: 'approve' }, { surface: 'ui', serverId, expectedAccountId: 'bob' });
        const result = await approve();
        const stored = () => ApprovalRequestSchema.parse(JSON.parse(harness.artifacts(serverId).readPlainBody(artifactId) ?? 'null'));

        const trace = JSON.stringify({ result, stored: stored(), paths: harness.requests.map(item => item.path) });
        if (outcome === 'Session on another computer' || outcome === 'Session on the own computer') {
            expect(stored(), trace).toMatchObject({ status: 'failed', execution: { ok: false, errorCode: 'target_unavailable' } });
            expect([minted, started]).toEqual([[], []]);
            return;
        }
        expect(minted.length, trace).toBeGreaterThan(0);
        for (const mint of minted) expect(mint, trace).toMatchObject({ envelope: { target, input: actionArgs },
            workflowRequesterConfirmation: { requesterDisclosure: { custodianAccountId: 'alice', effectiveAccessClass: 'full' } } });
        expect(shown.length, trace).toBe(outcome === 'reviewed there' || outcome === 'review dismissed' ? 1 : 0);
        expect(started.length, trace).toBe({ starts: 1, 'reviewed there': 2, 'review dismissed': 1, refused: 0 }[outcome]);
        expect(stored(), trace).toMatchObject(outcome === 'starts' || outcome === 'reviewed there'
            ? { status: 'executed', execution: { ok: true, result: { run: { id: runId } } } }
            : { status: 'failed', execution: { ok: false, errorCode: outcome === 'refused' ? 'approval_stale' : 'approval_rejected' } });
        // Another App of the same person has nothing left to start.
        const before = minted.length;
        await approve();
        expect(minted).toHaveLength(before);
    });

    // A shared Machine whose secure access is still pending must refuse the start typed, exactly like the
    // Session spawn path, and mint nothing: the unconfirmed start never reaches the Home or the daemon.
    it('refuses a foreign Workflow start while the shared Machine secure access is pending, and mints nothing', async () => {
        const serverId = await addHomeWithMachineAccessClass({ name: 'Workflow pending Home', serverUrl: 'https://workflow-pending.test',
            serverIdentityId: 'srv_workflow_pending', accountId: 'bob', currentAccount: true });
        await harness.requireUiApproval(serverId, 'workflow.run.start');
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'key_pending' } as const };
        answerMachineAccessClass(serverId, machine);
        harness.answer(serverId, '/v1/machines/alice-machine/access', { body: {
            machineId: 'alice-machine', custodian, access: machine.access,
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        const prompts: unknown[] = [];
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async ({ preview }) => { prompts.push(preview); return true; } });
        const definition = { version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'Hello' } } }] };
        const result = await createFrontDoorActionExecute(executor)('workflow.run.start', {
            runId: '66666666-6666-4666-8666-666666666666', source: { kind: 'inline', definition },
        }, { surface: 'ui', serverId, actionRequestId: 'pending-access-start',
            externalActionTarget: { kind: 'machine', machineId: 'alice-machine' } });
        expect(result).toMatchObject({ ok: false, errorCode: 'session_data_key_unavailable' });
        expect(prompts).toEqual([]);
        expect(harness.requestsFor('/v1/actions/workflow.run.start/execution-authorization')).toEqual([]);
        expect(harness.requestsFor('/v1/actions/workflow.run.start')).toEqual([]);
    });

    // Neighbour of the shared-Machine case: no requester sign-in leaves for the person's own Machine,
    // so its Workflow start stays Machine-owned and the receiving daemon's own review is the Ask.
    it.each(['default', 'ask'] as const)('keeps a Workflow start on the person\'s own Machine at the receiving daemon, with no requester disclosure (%s policy)', async policy => {
        const serverId = await addHomeWithMachineAccessClass({ name: 'Workflow own Home', serverUrl: 'https://workflow-own.test',
            serverIdentityId: 'srv_workflow_own', accountId: 'bob', currentAccount: true });
        if (policy !== 'default') await harness.setActionPolicy(serverId, 'workflow.run.start', 'ui', policy);
        const custodian = { accountId: 'bob', displayName: 'Bob' };
        const machine = { ...createPlainMachineRowFixture({ id: 'bob-machine', accountId: 'bob' }),
            installationId: 'bob-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(11)).publicKey, 'base64url'),
            access: { custodian, role: 'owner', resourceMode: 'plain', accessState: 'ready' } as const };
        answerMachineAccessClass(serverId, machine);
        harness.answer(serverId, '/v1/machines/bob-machine/access', { body: {
            machineId: 'bob-machine', custodian, access: machine.access,
            canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
        } });
        const definition = { version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
            input: { message: { kind: 'literal', value: 'Hello' } } }] };
        const controller = new AbortController();
        const pending = createFrontDoorActionExecute(createDefaultActionExecutor())('workflow.run.start', {
            runId: '33333333-3333-4333-8333-333333333333', source: { kind: 'inline', definition },
        }, {
            surface: 'ui', serverId, actionRequestId: 'own-workflow-start', signal: controller.signal,
            externalActionTarget: { kind: 'machine', machineId: 'bob-machine' },
        });
        try {
            const result = await pending;
            const { Modal } = await import('@/modal');
            const previews = vi.mocked(Modal.show).mock.calls
                .filter(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal')
                .map(([config]) => (config.props as { preview?: unknown } | undefined)?.preview);
            // No requester review is raised in this UI: the start is handed to the receiving daemon unconfirmed.
            expect(previews, JSON.stringify(result)).toEqual([]);
        } finally { controller.abort(); await pending; }
    });

    it('shows the fixed computer refusal for a replay before minting admission', async () => {
        const serverId = await addHomeWithMachineAccessClass({ name: 'Replay Home', serverUrl: 'https://workflow-replay.test',
            serverIdentityId: 'srv_workflow_replay', accountId: 'bob', currentAccount: true, accountEncryptionMode: 'plain' });
        answerMachineAccessClass(serverId, createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }));
        harness.answer(serverId, '/v1/machines/alice-machine/access', { body: { kind: 'refused', code: 'access_denied' } });
        const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');
        const { t } = await import('@/text');
        const definition = getWorkflowStarterExamplesV1().find(example => example.key === 'ask-once')!.definition;
        const error: unknown = await callWorkflowAction({ actionId: 'workflow.run.start', parseResult: value => value,
            input: WorkflowRunStartRequestV1Schema.parse(projectNativeJsonValueForTransport({ runId: '77777777-7777-4777-8777-777777777779',
                source: { kind: 'inline', definition, replay: { runId: '77777777-7777-4777-8777-777777777778' } },
                metadata: { title: 'Ask once' }, inputs: { request: 'Say hello' } })),
            context: { serverId, runtimeAccountId: 'bob', externalActionTarget: { kind: 'machine', machineId: 'alice-machine',
                project: { machineId: 'alice-machine', directory: '~' } } },
        }).then(() => null, (reason: unknown) => reason);
        expect(error).toMatchObject({ rawCode: 'access_denied', failureCause: { phase: 'machine.access', errorCode: 'access_denied' } });
        expect(resolveWorkflowProblemPresentation(error, 'start')).toMatchObject({
            message: t('session.machineNoLongerAvailable'), repair: 'none',
        });
        expect(harness.requestsFor('/v1/actions/workflow.run.start/execution-authorization')).toEqual([]);
    });

    it('keeps the typed Account-only step refusal after confirming a saved Workflow Start', async () => {
        const serverId = await addHomeWithMachineAccessClass({ name: 'Saved Workflow Home', serverUrl: 'https://saved-workflow.test',
            serverIdentityId: 'srv_saved_workflow', accountId: 'bob', currentAccount: true, accountEncryptionMode: 'e2ee',
            credentials: { token: createAccountTokenForTests('bob', { currentAccount: true }),
                secret: Buffer.from(new Uint8Array(32).fill(24)).toString('base64url') } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: await createSealingLegacyAccountEncryptionCurrentnessFixture({
            secret: new Uint8Array(32).fill(24), homeId: 'srv_saved_workflow', accountId: 'bob' }) });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            accessClass: 'restricted' as const,
            access: { custodian, role: 'use', resourceMode: 'e2ee', accessState: 'ready', sessionStart: 'scoped' } as const };
        answerMachineAccessClass(serverId, machine, () => 'restricted');
        harness.answer(serverId, 'GET /v1/machines/alice-machine/access', { body: {
            machineId: 'alice-machine', custodian, access: { ...machine.access, effectiveAccessClass: 'restricted' }, canManage: false,
            grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        const definition = { version: 1 as const, inputs: [], defaults: {}, blocks: [
            { kind: 'action' as const, id: 'list-sections', name: 'List my sections', actionId: 'session.folders.list', input: {} },
        ] };
        const saved = await createWorkflowDefinition({ definitionId: '66666666-6666-4666-8666-666666666667',
            definition, metadata: { title: 'Saved sections' }, context: { serverId, runtimeAccountId: 'bob' } });
        const confirm = vi.fn(async () => true);
        const execute = createFrontDoorActionExecute(createDefaultActionExecutor({ presentUserActionConfirmation: confirm }));
        const result = await execute('workflow.run.start', {
            runId: '77777777-7777-4777-8777-777777777779',
            source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
        }, { surface: 'ui', serverId, actionRequestId: 'saved-sections-start', externalActionTarget: {
            kind: 'machine', machineId: 'alice-machine', project: { machineId: 'alice-machine', directory: '~' },
        } });
        expect(confirm, JSON.stringify(result)).toHaveBeenCalledOnce();
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: 'requester_account_material_unavailable', effectAttempted: false,
            details: { blockId: 'list-sections', blockTitle: 'List my sections', actionId: 'session.folders.list' } });
        expect(harness.requestsFor('/v1/actions/workflow.run.start/execution-authorization')).toEqual([]);
        expect(harness.requestsFor('/v1/actions/workflow.run.start')).toEqual([]);
    });

    // The composer's own dispatch, Project and typed input through the real confirmation sheet: what Start sends live.
    // A press after a cancelled one opens the sheet again rather than sending an unconfirmed Start.
    it.each([['plain', 'default', 'inline'], ['plain', 'ask', 'inline'], ['plain', 'default', 'saved'], ['e2ee', 'default', 'inline'], ['e2ee', 'default', 'inline', 'scoped']] as const)('shows the requester disclosure on the sheet each Start press opens, and cancelling sends nothing (%s Account, %s policy, %s Workflow, Home starts it %s)', async (mode, policy, sourceKind, sessionStart?) => {
        const serverId = await addHomeWithMachineAccessClass({ name: 'Composer Home', serverUrl: 'https://workflow-composer.test',
            serverIdentityId: 'srv_workflow_composer', accountId: 'bob', currentAccount: true, accountEncryptionMode: mode,
            ...(mode === 'e2ee' ? { credentials: { token: createAccountTokenForTests('bob', { currentAccount: true }),
                secret: Buffer.from(new Uint8Array(32).fill(24)).toString('base64url') } } : {}) });
        // The Home reports the Account's encryption state; the harness answers it only for plain Accounts.
        if (mode === 'e2ee') harness.answer(serverId, '/v1/account/encryption/currentness', { body: await createSealingLegacyAccountEncryptionCurrentnessFixture({
            secret: new Uint8Array(32).fill(24), homeId: 'srv_workflow_composer', accountId: 'bob' }) });
        if (policy !== 'default') await harness.setActionPolicy(serverId, 'workflow.run.start', 'ui', policy);
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: mode, accessState: 'ready' } as const };
        answerMachineAccessClass(serverId, machine, undefined, () => sessionStart === 'scoped');
        harness.answer(serverId, '/v1/machines/alice-machine/access', { body: {
            machineId: 'alice-machine', custodian, access: { ...machine.access, effectiveAccessClass: 'full', ...(sessionStart ? { sessionStart } : {}) },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        const askOnce = getWorkflowStarterExamplesV1().find(example => example.key === 'ask-once')!.definition;
        // The person saved it earlier through the real definition owner, so its body is stored under their own Account key.
        const saved = sourceKind === 'saved' ? await createWorkflowDefinition({ definitionId: '66666666-6666-4666-8666-666666666666',
            definition: askOnce, metadata: { title: 'Ask once' }, context: { serverId, runtimeAccountId: 'bob' } }) : null;
        const storedBefore = harness.artifacts(serverId).list().length;
        const press = (runId: string) => callWorkflowAction({ actionId: 'workflow.run.start', parseResult: value => value,
            input: WorkflowRunStartRequestV1Schema.parse(projectNativeJsonValueForTransport({ runId,
                ...(saved
                    ? { source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision } }
                    : { source: { kind: 'inline', definition: askOnce }, metadata: { title: 'Ask once' } }),
                inputs: { request: 'Say hello' } })),
            context: { serverId, runtimeAccountId: 'bob', externalActionTarget: { kind: 'machine', machineId: 'alice-machine',
                project: { machineId: 'alice-machine', directory: '~' } } },
        }).then(() => null, (reason: unknown) => reason);
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        for (const [index, runId] of ['77777777-7777-4777-8777-777777777777', '77777777-7777-4777-8777-777777777778'].entries()) {
            const error = await press(runId);
            if (mode === 'e2ee' && !sessionStart) {
                // The Home knows no key of this Account to start with: no sheet to confirm.
                expect(error).toMatchObject({ rawCode: 'pq_account_foreign_machine' });
                expect(vi.mocked(Modal.show).mock.calls.filter(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal')).toEqual([]);
                continue;
            }
            expect(error, error instanceof Error ? error.stack : String(error)).toMatchObject({ rawCode: 'approval_canceled' });
            const reviews = vi.mocked(Modal.show).mock.calls.filter(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal');
            expect(reviews).toHaveLength(index + 1);
            // The Run acts there as this person, so their sign-in goes along, whatever a Session start on this Machine carries.
            expect(reviews[index]![0].props).toMatchObject({ preview: { requesterCredentialDisclosure: { fullSignIn: true } } });
            // The host places the consequence above the facts, so it must arrive as the sheet's own summary.
            expect((reviews[index]![0].chrome as { subtitle?: string }).subtitle)
                .toContain(t('machineRequester.fullSignIn', { machine: 'alice-machine', retention: 'run' }));
        }
        expect(harness.requestsFor('/v1/actions/workflow.run.start/execution-authorization')).toEqual([]);
        expect(harness.requestsFor('/v1/actions/workflow.run.start')).toEqual([]);
        expect(harness.artifacts(serverId).list()).toHaveLength(storedBefore);
    });

    it.each([
        { mode: 'plain', accessClass: 'restricted', scenario: 'shown' },
        { mode: 'plain', accessClass: 'full', scenario: 'shown' },
        { mode: 'e2ee', accessClass: 'restricted', scenario: 'shown' },
        { mode: 'e2ee', accessClass: 'full', scenario: 'shown' },
        { mode: 'e2ee', accessClass: 'restricted', scenario: 'custody changed' },
        { mode: 'e2ee', accessClass: 'restricted', scenario: 'ask' },
    ] as const)('uses the Workflow form disclosure at Home ($mode / $accessClass / $scenario)', async ({ mode, accessClass, scenario }) => {
        const homeId = 'srv_restricted_workflow_form';
        const secret = new Uint8Array(32).fill(24);
        const credentials = { token: createAccountTokenForTests('bob', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        const serverId = await addHomeWithMachineAccessClass({ name: 'Restricted Workflow form', serverUrl: 'https://restricted-workflow-form.test',
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true, accountEncryptionMode: mode,
            ...(mode === 'e2ee' ? { credentials } : {}) });
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: mode === 'e2ee'
            ? await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId, accountId: 'bob' })
            : createPlainAccountEncryptionCurrentnessFixture() });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: mode, accessState: 'ready' } as const };
        const scopedStart = accessClass === 'restricted';
        answerMachineAccessClass(serverId, machine, () => accessClass, () => scopedStart);
        harness.answer(serverId, '/v1/machines/alice-machine/access', { body: {
            machineId: 'alice-machine', custodian, access: { ...machine.access, effectiveAccessClass: accessClass,
                ...(scopedStart ? { sessionStart: 'scoped' } : {}) },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        harness.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        if (scenario === 'ask') await harness.requireUiApproval(serverId, 'workflow.run.start');
        const mintPath = '/v1/actions/workflow.run.start/execution-authorization';
        harness.answer(serverId, mintPath, { status: 409, body: { error: 'invalid_request', code: 'approval_stale' } });
        const actionId = 'workflow.run.start';
        const definition = getWorkflowStarterExamplesV1().find(example => example.key === 'ask-once')!.definition;
        const input = WorkflowRunStartRequestV1Schema.parse({ runId: '77777777-7777-4777-8777-777777777779',
            source: { kind: 'inline', definition }, inputs: { request: 'Say hello' } });
        const presentUserActionConfirmation = vi.fn(async () => false);
        const result = await createFrontDoorActionExecute(createDefaultActionExecutor({ presentUserActionConfirmation }))(
            actionId, input, { surface: 'ui', serverId,
                externalActionTarget: { kind: 'machine', machineId: machine.id, project: { machineId: machine.id, directory: '/repo' } },
                workflowStartFormDisclosure: { machineId: machine.id, requesterDisclosure: {
                    custodianAccountId: scenario === 'custody changed' ? 'old-owner' : 'alice', effectiveAccessClass: accessClass,
                } } });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: scenario === 'shown' ? 'approval_stale' : 'approval_canceled' });
        const mints = harness.requestsFor(mintPath);
        expect(mints).toHaveLength(scenario === 'shown' ? 1 : 0);
        expect(presentUserActionConfirmation).toHaveBeenCalledTimes(scenario === 'shown' ? 0 : 1);
        if (scenario === 'shown') {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(mints[0]!.input);
            expect(mint.workflowRequesterConfirmation).toMatchObject({
                runId: input.runId, inputDigest: computeActionInputApprovalDigestV1(actionId, input),
                requesterDisclosure: { custodianAccountId: 'alice', effectiveAccessClass: accessClass },
            });
        }
    });

    it.each([
        { surface: 'ui', response: 'accepted' },
        { surface: 'voice', response: 'accepted' },
        { surface: 'ui', response: 'approval' },
        { surface: 'voice', response: 'approval' },
        { surface: 'ui', response: 'withheld' },
        { surface: 'ui', response: 'ack-lost' },
        { surface: 'ui', response: 'refused' },
    ] as const)('settles an ordinary foreign spawn through its original custody ($surface, $response)', async ({ surface, response }) => {
        const homeId = 'srv_requester_send';
        const serverId = await addHomeWithMachineAccessClass({ name: 'Original requester Home', serverUrl: 'https://requester-send.test',
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true });
        const home = harness.findByServerUrl('https://requester-send.test');
        if (!home?.token) throw new Error('Missing original requester credential');
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'session.spawn_new': [surface] } },
        } }, version: 1 } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(7));
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }), kind: 'persistent', active: true,
            installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } } as const;
        answerMachineAccessClass(serverId, machine);
        harness.answer(serverId, '/v1/machines/alice-machine/access', { body: {
            machineId: 'alice-machine', custodian,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } });
        requesterConsent.mockResolvedValue(false);
        harness.answer(serverId, '/v1/actions/session.spawn_new/execution-authorization', { select: body => {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-send-root', installationRecipient: installationRecipientAnswerFixture(installation, 'alice-installation'), binding: {
                accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
                machineId: 'alice-machine', installationId: 'alice-installation', custodianAccountId: 'alice',
                accountEncryptionMode: 'plain', actionId: 'session.spawn_new', requestId: mint.envelope.requestId,
                target: mint.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mint.envelope),
            } }) };
        } });
        let reachedRequesterSender = false;
        let requesterIssuedAt = 0;
        const refusal = ActionExecuteFailureSchema.parse({ ok: false, errorCode: 'target_unavailable',
            error: 'target_unavailable', effectAttempted: false,
            details: { code: 'target_unavailable', reason: 'caller_depth_unavailable' } });
        harness.answer(serverId, '/v1/actions/session.spawn_new', { select: body => {
            const carried = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(openExternalActionRequesterAccountContextV1({ authorization: carried.executionAuthorization,
                purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
                serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey) }))
                .toEqual({ token: createOtherComputerSignInTokenForTests('bob', 'alice-machine') });
            expect(JSON.stringify(carried)).not.toContain(home.token);
            reachedRequesterSender = true;
            requesterIssuedAt = Date.now();
            if (response === 'withheld') return { respondAfter: new Promise<void>(() => {}) };
            if (response === 'ack-lost') return { status: 502 };
            if (response === 'refused') return { body: { v: 1, actionId: 'session.spawn_new',
                requestId: carried.envelope.requestId, execution: refusal } };
            if (response === 'approval') return { body: { v: 1, actionId: 'session.spawn_new',
                requestId: carried.envelope.requestId, execution: { ok: true, result: {
                    kind: 'approval_request_created', artifactId: 'deferred-spawn-approval', actionId: 'session.spawn_new',
                } } } };
            return { body: { v: 1, actionId: 'session.spawn_new', requestId: carried.envelope.requestId,
                execution: { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } } } };
        } });
        if (response === 'withheld') vi.useFakeTimers();
        let settled = false;
        const spawnInput = SessionSpawnNewInputV2Schema.parse({
            executionTarget: { serverId: homeId, machineId: 'alice-machine' },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        });
        const userAttemptId = `requester-send-${surface}`;
        const context = { surface, serverId, actionRequestId: userAttemptId };
        const pending = (response === 'withheld'
            ? executeManualSessionSpawnNewAction({ ...spawnInput, creationKey: buildManualSessionCreationKey(userAttemptId) }, context, {
                scope: { serverId: homeId, accountId: 'bob' }, machineHomeDir: '/home/alice', userAttemptId,
            }).then(execution => {
                if (execution.status !== 'executed') throw new Error('Expected acquired manual launch custody');
                return execution.action;
            })
            : createFrontDoorActionExecute(createDefaultActionExecutor())('session.spawn_new', spawnInput, context))
            .finally(() => { settled = true; });
        void pending.catch(() => {});
        if (response === 'withheld') {
            await waitForHomeGovernance(() => expect(reachedRequesterSender).toBe(true));
            const remaining = readSpawnSessionRpcTimeoutMsFromEnv() - (Date.now() - requesterIssuedAt);
            expect(remaining).toBeGreaterThan(0);
            await vi.advanceTimersByTimeAsync(remaining - 1);
            expect(settled).toBe(false);
            await vi.advanceTimersByTimeAsync(1);
            expect(settled).toBe(true);
        }
        const result = await pending;
        const outcome = result.ok && result.result && typeof result.result === 'object' && 'type' in result.result
            ? result.result.type : result.ok ? 'other_success' : result.errorCode;
        expect(requesterConsent, JSON.stringify({ ok: result.ok, outcome, reachedRequesterSender })).not.toHaveBeenCalled();
        expect(reachedRequesterSender, JSON.stringify(result)).toBe(true);
        expect(result).toEqual(response === 'refused' ? { ...refusal, requestId: userAttemptId } : response === 'approval' ? { ok: true, result: {
            kind: 'approval_request_created', artifactId: 'deferred-spawn-approval', actionId: 'session.spawn_new',
        }, ...(surface === 'voice' ? { voiceApprovalGuidance: 'spoken_decision' } : {}) } : { ok: true, result: SessionSpawnNewResultV1Schema.parse({
            type: 'pending', retryWithSameCreationKey: true, outcome: response === 'accepted' ? 'accepted' : 'unknown',
        }) });
        // The receiving Home owns foreign spawn preparation; the app forwards once.
        expect(machineDispatch).not.toHaveBeenCalled();
    });

    it.each(['restricted', 'restricted-direct', 'full', 'full, no Restricted choice', 'dismissed', 'told'] as const)('discloses Full before the first use of a shared Machine and offers Restricted where the Home has it (%s)', async choice => {
        const homeId = 'srv_teammate_full_use';
        const serverId = await addHomeWithMachineAccessClass({ name: 'Team Home', serverUrl: 'https://teammate-full-use.test',
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true }, choice !== 'full, no Restricted choice');
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['ui'] } },
        } }, version: 1 } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const principal = choice === 'restricted-direct' ? { kind: 'account' as const, accountId: 'bob' }
            : { kind: 'team' as const, teamId: 'team' };
        const restrict = choice === 'restricted' || choice === 'restricted-direct';
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(9));
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }), kind: 'persistent', active: true,
            installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } } as const;
        let selfRestricted = false;
        answerMachineAccessClass(serverId, machine, () => selfRestricted ? 'restricted' : 'full');
        harness.answer(serverId, 'GET /v1/machines/alice-machine/access', { select: () => ({ body: {
            machineId: 'alice-machine', custodian, canManage: false, grants: [], ownDirectGrant: principal.kind === 'account',
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', effectiveAccessClass: selfRestricted ? 'restricted' : 'full' },
            ownAccessSources: [{ principal, displayName: 'Shared with Bob', accessClass: 'full', selfRestricted }],
        } }) });
        const restrictWrites: unknown[] = [];
        harness.answer(serverId, 'PUT /v1/machines/alice-machine/access', { select: body => {
            restrictWrites.push(body);
            selfRestricted = true;
            return { body: { kind: 'saved', grant: { machineId: 'alice-machine', principal, level: 'view', accessClass: 'full' },
                readiness: 'ready', canPrepareKeys: false } };
        } });
        // The told-once row is Account KV, so a first use on another device already counts.
        const noticeKey = requesterMachineNoticeKey('alice-machine');
        if (choice === 'told') harness.answer(serverId, 'POST /v1/kv/bulk', { body: { values: [{ key: noticeKey, version: 1,
            value: encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: true }))) }] } });
        harness.answer(serverId, '/v1/actions/session.spawn_new/execution-authorization', { select: body => {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'teammate-full-root', installationRecipient: installationRecipientAnswerFixture(installation, 'alice-installation'), binding: {
                accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
                machineId: 'alice-machine', installationId: 'alice-installation', custodianAccountId: 'alice',
                accountEncryptionMode: 'plain', actionId: 'session.spawn_new', requestId: mint.envelope.requestId,
                target: mint.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mint.envelope),
            } }) };
        } });
        let spawned = 0;
        harness.answer(serverId, '/v1/actions/session.spawn_new', { select: body => {
            const carried = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            spawned += 1;
            return { body: { v: 1, actionId: 'session.spawn_new', requestId: carried.envelope.requestId,
                execution: { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } } } };
        } });
        const { t } = await import('@/text');
        choiceAnswer.text = restrict ? t('machines.sharing.accessClass.firstUseRestrict')
            : choice.startsWith('full') ? t('machines.sharing.accessClass.firstUseContinue') : null;
        const result = await createFrontDoorActionExecute(createDefaultActionExecutor())('session.spawn_new', SessionSpawnNewInputV2Schema.parse({
            executionTarget: { serverId: homeId, machineId: 'alice-machine' },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        }), { surface: 'ui', serverId, actionRequestId: `teammate-full-${choice}` });
        // Told once already on any device: no second disclosure. Otherwise it leads the first use.
        expect(choiceAnswer.titles).toHaveLength(choice === 'told' ? 0 : 1);
        for (const { buttons } of choiceAnswer.asked) expect(buttons.includes(t('machines.sharing.accessClass.firstUseRestrict')))
            .toBe(choice !== 'full, no Restricted choice');
        expect(restrictWrites).toEqual(restrict ? [{ principal, restrictSelf: true }] : []);
        // A Restricted birth carries only scoped Session material; that sealing is covered at the Account transport.
        if (!restrict) expect(spawned, JSON.stringify(result)).toBe(choice === 'dismissed' ? 0 : 1);
        if (choice === 'dismissed') expect(result).toMatchObject({ ok: false, errorCode: 'cancelled' });
        // Restrict makes the start one without a sign-in, so it is checked here first; that asks the Machine about the folder.
        expect(machineDispatch.mock.calls.map(([call]) => call.method))
            .toEqual(restrict ? [RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT] : []);
    });

    it.each([
        'full', 'restricted', 'restricted, then Full', 'told', 'raised before send', 'refused then accepted',
        'owner share required', 'nested owner share required', 'access denied',
    ] as const)('starts without waiting for a first-use answer when no sign-in travels (%s)', async choice => {
        // The start reads the Machine list through the app's Sync runtime, which the app always has loaded.
        await loadSyncSingletonForTests();
        const thenFull = choice === 'restricted, then Full';
        const homeId = 'srv_scoped_first_start';
        const serverId = await addHomeWithMachineAccessClass({ name: 'Team Home', serverUrl: 'https://scoped-first-start.test',
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true });
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['ui'] } },
        } }, version: 1 } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const principal = { kind: 'team' as const, teamId: 'team' };
        let accessClass: 'restricted' | 'full' = choice === 'restricted' || thenFull || choice === 'raised before send' ? 'restricted' : 'full';
        let startsScoped = true;
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(9));
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }), kind: 'persistent', active: true,
            installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } } as const;
        answerMachineAccessClass(serverId, machine, () => accessClass, () => startsScoped);
        harness.answer(serverId, 'GET /v1/machines/alice-machine/access', { select: () => {
            if (choice === 'owner share required') return { body: { kind: 'refused', code: 'machine_owner_share_required' } };
            if (choice === 'access denied') return { body: { kind: 'refused', code: 'access_denied' } };
            const body = {
                machineId: 'alice-machine', custodian, canManage: false, grants: [], ownDirectGrant: false,
                access: choice === 'nested owner share required'
                    ? { custodian, role: 'use', resourceMode: 'e2ee', accessState: 'refused', reason: 'machine_owner_share_required' }
                    : { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', effectiveAccessClass: accessClass,
                        ...(startsScoped ? { sessionStart: 'scoped' } : {}) },
                ownAccessSources: [{ principal, displayName: 'Shared with Bob', accessClass: 'full', selfRestricted: accessClass === 'restricted' }],
            };
            if (choice === 'raised before send') {
                accessClass = 'full';
                startsScoped = false;
            }
            return { body };
        } });
        const noticeKey = requesterMachineNoticeKey('alice-machine');
        const noticeWrites = answerAccountKvRows(serverId, choice === 'told' ? [{ key: noticeKey,
            value: encodeBase64(new TextEncoder().encode(JSON.stringify({ t: 'plain', v: true }))) }] : []);
        let minted = 0;
        const sentWithoutSignIn: (true | undefined)[] = [];
        harness.answer(serverId, '/v1/actions/session.spawn_new/execution-authorization', { select: body => {
            minted += 1;
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            sentWithoutSignIn.push(mint.startsWithoutSignIn);
            if (choice === 'refused then accepted' && minted === 1 || thenFull && !startsScoped) {
                return { status: 403, body: { error: 'credential_scope_denied' } };
            }
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({
                v: 1, token: 'requester-disclosure-root',
                installationRecipient: installationRecipientAnswerFixture(installation, 'alice-installation'),
                binding: {
                    accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
                    machineId: 'alice-machine', installationId: 'alice-installation', custodianAccountId: 'alice',
                    accountEncryptionMode: 'plain', actionId: 'session.spawn_new', requestId: mint.envelope.requestId,
                    target: mint.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mint.envelope),
                    ...(startsScoped || mint.startsWithoutSignIn ? { restrictedTarget: true } : {}),
                },
            }) };
        } });
        harness.answer(serverId, '/v1/actions/session.spawn_new', { select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            expect(executionAuthorization?.binding.restrictedTarget).toBe(true);
            expect(openExternalActionRequesterAccountContextV1({ authorization: executionAuthorization,
                purpose: { kind: 'external_action' }, machineId: 'alice-machine', installationId: 'alice-installation',
                serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey) })).toBeNull();
            return { body: { v: 1, actionId: 'session.spawn_new', requestId: envelope.requestId,
                execution: { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } } } };
        } });
        const { t } = await import('@/text');
        const start = (attempt: string) => createFrontDoorActionExecute(createDefaultActionExecutor())('session.spawn_new', SessionSpawnNewInputV2Schema.parse({
            executionTarget: { serverId: homeId, machineId: 'alice-machine' },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        }), { surface: 'ui', serverId, actionRequestId: `scoped-first-start-${choice}${attempt}` });
        const result = await start('');
        expect(choiceAnswer.asked).toEqual([]);
        if (choice === 'owner share required' || choice === 'nested owner share required' || choice === 'access denied') {
            expect(minted).toBe(0);
            expect(noticeWrites).toEqual([]);
            if (choice === 'access denied') {
                expect(result).toMatchObject({ ok: false, errorCode: 'permission_denied' });
                return;
            }
            expect(result).toMatchObject({ ok: false, errorCode: 'machine_owner_share_required', effectAttempted: false });
            const { resolveActionExecutionFailureMessage } = await import('./resolveActionExecutionFailureMessage');
            expect(resolveActionExecutionFailureMessage(result, 'Start failed')).toBe('The owner has to share this computer with you first.');
            return;
        }
        expect(minted, JSON.stringify(result)).toBe(1);
        if (choice === 'raised before send') expect(sentWithoutSignIn).toEqual([true]);
        if (choice === 'refused then accepted') {
            expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
            expect(noticeWrites).toEqual([]);
        } else {
            expect(result).toMatchObject({ ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } });
        }
        if (choice === 'raised before send') return;
        if (choice !== 'refused then accepted') {
            await vi.waitFor(() => expect(noticeWrites).toEqual(choice === 'told' ? [] : [noticeKey]));
        }
        await expect(start('-repeat')).resolves.toMatchObject({ ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } });
        await vi.waitFor(() => expect(noticeWrites).toEqual(choice === 'told' ? [] : [noticeKey]));
        expect(minted).toBe(2);
        expect(choiceAnswer.asked).toEqual([]);
        expect(noticeWrites).toEqual(choice === 'told' ? [] : [noticeKey]);
        if (!thenFull) return;
        accessClass = 'full';
        startsScoped = false;
        choiceAnswer.text = t('machines.sharing.accessClass.firstUseContinue');
        await start('-first-sign-in');
        expect(choiceAnswer.titles).toEqual([t('machines.sharing.accessClass.firstUseTitle', { owner: 'Alice' })]);
        await start('-repeat-sign-in');
        expect(choiceAnswer.titles).toHaveLength(1);
    });

    // On an encrypted scoped start, the person's Before rules are settled here and the Home signs the result. Full can also send a sign-in. `[]` means no rule holds this start; rules nobody could read hold it no more than on the person's own computer.
    it.each(['restricted', 'own-restricted', 'answers-restrict', 'rules-unreadable', 'full-post-quantum', 'agent-ask', 'agent-ask-with-files', 'agent-reject'] as const)('sends the checked Before rules with an encrypted scoped start (%s)', async scenario => {
        // The start reads the Machine list through the app's Sync runtime, which the app always has loaded.
        await loadSyncSingletonForTests();
        // One Home per case: an Action index already read for this Account would answer the unreadable case.
        const homeId = `srv_encrypted_restricted_${scenario}`;
        const token = createAccountTokenForTests('bob', { currentAccount: true });
        const credentials = { token, secret: encodeBase64(new Uint8Array(32).fill(7), 'base64url') };
        const serverId = await harness.addHome({ name: 'Team Home', serverUrl: `https://encrypted-restricted-${scenario}.test`,
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        const features = createRootLayoutFeaturesResponse({
            features: { machines: { enabled: true, accessClassRead: { enabled: true }, restrictedChoice: { enabled: scenario === 'answers-restrict' || scenario === 'full-post-quantum' } } },
            capabilities: { serverIdentity: { serverIdentityId: homeId }, guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } },
        });
        Reflect.set(features.features, 'workflows', { enabled: true });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        harness.answer(serverId, '/v1/features', { body: features });
        harness.answer(serverId, '/v1/features/authenticated', { body: features });
        const agentWithFiles = scenario === 'agent-ask-with-files';
        const agentApproval = agentWithFiles || scenario === 'agent-ask' || scenario === 'agent-reject';
        answerNoDefaultAccounts(serverId);
        harness.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', rows: [], coverage: 'complete' } });
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: agentApproval
            ? await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(7), homeId, accountId: 'bob' })
            : createAccountEncryptionCurrentnessFixtureForCredentials(credentials) });
        harness.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, scenario === 'rules-unreadable'
            ? { status: 500, body: { error: 'internal_error' } } : { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) });
        // The owner chose Restricted for their own computer: it holds none of their sign-ins either, so their start is the guest's.
        const own = scenario === 'own-restricted';
        const custodian = { accountId: own ? 'bob' : 'alice', displayName: 'Alice' };
        const custody = { custodian, role: own ? 'manage' : 'use', resourceMode: own ? 'e2ee' : 'plain', accessState: 'ready' } as const;
        const principal = { kind: 'team' as const, teamId: 'team' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(9));
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }), kind: 'persistent', active: true,
            installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: custody } as const;
        const asks = scenario === 'answers-restrict' || scenario === 'full-post-quantum';
        let accessClass: 'full' | 'restricted' = asks || agentApproval ? 'full' : 'restricted';
        const startsScoped = () => accessClass === 'restricted' || scenario === 'full-post-quantum';
        answerMachineAccessClass(serverId, machine, () => accessClass, startsScoped);
        harness.answer(serverId, 'GET /v1/machines/alice-machine/access', { select: () => ({ body: {
            machineId: 'alice-machine', custodian, canManage: false, grants: [], ownDirectGrant: false,
            access: { ...custody, effectiveAccessClass: accessClass,
                ...(startsScoped() ? { sessionStart: 'scoped' } : {}) },
            ownAccessSources: [{ principal, displayName: 'Shared with Bob', accessClass: 'full', selfRestricted: accessClass === 'restricted' }],
        } }) });
        // The answer records the told-once row, so the core executor's own pass doesn't ask again.
        answerAccountKvRows(serverId);
        harness.answer(serverId, 'PUT /v1/machines/alice-machine/access', { select: () => {
            accessClass = 'restricted';
            return { body: { kind: 'saved', grant: { machineId: 'alice-machine', principal, level: 'view', accessClass: 'full' },
                readiness: 'ready', canPrepareKeys: false } };
        } });
        const sent: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>[] = [];
        const received: unknown[] = [];
        const actionPath = '/v1/actions/session.spawn_new';
        const installationId = machine.installationId;
        const installationKeys = installationRecipientAnswerFixture(installation, installationId);
        harness.answer(serverId, `${actionPath}/execution-authorization`, { select: async body => {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            sent.push(mint);
            if (!agentApproval) return { status: 403, body: { error: 'credential_scope_denied' } };
            const { census: { signedXWingRecipient, recipientEd25519Pk } } = await enrollPresetRecipient(homeId, 'alice', 72, getRandomBytes);
            if (!signedXWingRecipient || !recipientEd25519Pk) throw new Error('Missing enrolled custodian');
            const installationBinding = await signMachineInstallationBindingV1({ recoverySecret: new Uint8Array(32).fill(72),
                accountMlDsa65Pk: signedXWingRecipient.binding.mlDsa65Pk, randomBytes: getRandomBytes,
                payload: { v: 1, homeId, accountId: 'alice', machineId: machine.id, installationId,
                    installationMlDsa65Pk: installationKeys.installationMlDsa65PublicKey, installationXWingPk: installationKeys.installationXWingPublicKey } });
            if (!installationBinding) throw new Error('Missing signed installation');
            const { envelope } = mint;
            return { body: { v: 1, token: 'home-approved-agent-start', binding: {
                serverIdentityId: homeId, accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 },
                machineId: machine.id, installationId, custodianAccountId: 'alice', admittedMachineRole: 'use',
                accountEncryptionMode: 'e2ee', actionId: 'session.spawn_new', requestId: envelope.requestId, target: envelope.target,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}),
                restrictedTarget: true, restrictedSessionSpawnCodec: true,
                restrictedSpawnBeforeActionSelection: mint.restrictedSpawnBeforeActionSelection,
            }, installationRecipient: { ...installationKeys, installationBinding,
                custodianRecipient: { recipientEd25519Pk, signedXWingRecipient }, accessClass } } };
        } });
        harness.answer(serverId, actionPath, { select: body => {
            const { envelope, executionAuthorization: authorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!authorization) throw new Error('Expected the App-sealed start');
            const opened = openManagedControllerActionCodecV1({ authorization, machineId: machine.id, installationId,
                serverIdentityId: homeId, installationXWing: installationXWingFixture(installation.secretKey), includeInvocation: true });
            if (!opened?.restrictedSessionBirth) throw new Error('Expected the requester-prepared birth');
            const start = openExternalActionRequestV2({ envelope, binding: projectExternalActionEncryptionBindingV2(authorization.binding),
                material: opened.material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 });
            received.push({ depth: opened.startValues?.agentStartWorkDepth, input: start?.input,
                caller: opened.invocation?.caller, surface: opened.invocation?.surface,
                authority: opened.invocation?.authority, confirmation: opened.invocation?.presentUserConfirmation });
            // The installed Action and its outcome are covered in the CLI suite.
            return { status: 403, body: { error: 'credential_scope_denied' } };
        } });
        const { t } = await import('@/text');
        // Every first start is told once: a start without the sign-in gets its own notice; Full still offers Restricted.
        // One question, one answer: the now-scoped start goes ahead without telling the same person again.
        choiceAnswer.text = scenario === 'answers-restrict'
            ? t('machines.sharing.accessClass.firstUseRestrict') : t('machines.sharing.accessClass.scopedStartContinue');
        const input = SessionSpawnNewInputV2Schema.parse({
            executionTarget: { serverId: homeId, machineId: 'alice-machine' },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        });
        const execute = createFrontDoorActionExecute(createDefaultActionExecutor());
        if (agentApproval) {
            const sessionId = 'asking-session';
            const secret = new Uint8Array(32).fill(7);
            const row = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true,
                metadata: { host: 'host', homeDir: '/home', machineId: 'lead-machine', path: '/workspace/project' } });
            if (row.ownerMetadata?.t !== 'plain') throw new Error('Expected owner metadata');
            const { sealSessionOwnerMetadataEnvelopeV1 } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1');
            const { SecretBoxEncryption } = await import('@/sync/encryption/encryptor');
            const [sharedMetadata] = await new SecretBoxEncryption(secret).encrypt([JSON.parse(row.metadata)]);
            const session = { ...row, encryptionMode: 'e2ee', metadata: encodeBase64(sharedMetadata!), dataEncryptionKey: null,
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ material: { type: 'legacy', secret },
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    ownerMetadata: row.ownerMetadata.v, randomBytes: getRandomBytes }) };
            harness.answer(serverId, `GET /v2/sessions/${sessionId}`, { body: { session } });
            harness.answer(serverId, 'POST /v2/sessions/read-batch', { select: body => ({ body: { results: [{ sessionId,
                detail: { status: 200, body: { session } },
                ...((body as { includeTurns?: boolean }).includeTurns !== false
                    ? { turns: { status: 200, body: { v: 1, sessionId, updatedAt: 1, turns: [] } } } : {}),
            }] } }) });
            const target = { kind: 'machine', machineId: 'alice-machine' } as const;
            const initialInput = { text: 'Start with the approved text.' };
            expect(serverId).not.toBe(homeId);
            const actionArgs = { ...input, ...(agentWithFiles ? { sessionPlacement: {
                kind: 'machine' as const, target: input.executionTarget,
                projectFiles: { kind: 'copy_once' as const },
                projectFilesSource: { target: { serverId: homeId, machineId: 'source-machine' }, directory: '/workspace/source' },
            } } : {}), creationKey: 'agent-approved-start', permissionMode: 'read-only', initialInput };
            const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'agent', sessionId: 'asking-session' }, requestedSurface: 'agent',
                actionId: 'session.spawn_new', actionArgs, approval: { result: 'optional', flow: 'deferred' }, summary: 'Start a Session',
                preview: { actionId: 'session.spawn_new', actionArgs, summary: 'Start a Session',
                    ...(agentWithFiles ? { hostReviewedChildren: { children: sessionProjectFilesOpenChildrenV1(actionArgs) } } : {}),
                    requesterCredentialDisclosure: {
                    disposition: 'ordinary_requester', accountId: 'bob', machineId: target.machineId, custodian,
                    effectiveAccessClass: accessClass, fullSignIn: false,
                    selectedPurposeRuntimeAuth: false, hostCanInspectLocalProcess: true,
                } },
                executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: homeId,
                    serverIdentityId: homeId, accountId: 'bob', machineId: target.machineId, sessionId: 'asking-session',
                    caller: { kind: 'session', sessionId: 'asking-session', starterDepth: 0, turnDepth: 0 },
                    actionId: 'session.spawn_new', requestId: 'agent-approved-start', target,
                    agentStartWorkDepth: 2 },
            });
            const account = await captureLazyActionAccountContext(serverId);
            let artifactId: string;
            try { artifactId = await account.createArtifact(buildApprovalRequestArtifactHeaderV1(request), JSON.stringify(request)); }
            finally { account.dispose(); }
            const decision = scenario === 'agent-reject' ? 'reject' : 'approve';
            const permissionRow = describeApprovalRequestFields(request).rows.find(row => row.path === 'permissionMode');
            expect(permissionRow && toSharedFieldRow(permissionRow, serverId, false, request.actionId)).toMatchObject({
                value: t('agentInput.permissionMode.readOnly'),
            });
            const decide = () => execute('approval.request.decide', { artifactId, decision },
                { surface: 'ui', serverId, expectedAccountId: 'bob' });
            const result = await decide();
            if (decision === 'reject') {
                expect(result).toMatchObject({ ok: true, result: { status: 'rejected' } });
                expect(sent).toEqual([]);
                return;
            }
            const trace = JSON.stringify({ result, paths: harness.requests.map(item => item.path) });
            expect(sent, trace).toEqual([expect.objectContaining({ restrictedSpawnBeforeActionSelection: [],
                envelope: expect.objectContaining({ v: 2, target }) })]);
            expect(sent[0]?.startsWithoutSignIn).toBe(true);
            expect.soft(sent[0]?.requesterSessionBirthLead).toEqual({ sessionId: 'asking-session', workDepth: 2 });
            expect(sent[0]).not.toHaveProperty('sessionActionOrigin');
            expect(sent[0]).not.toHaveProperty('installationProof');
            expect(received, trace).toEqual([{
                depth: 2,
                input: expect.objectContaining({ permissionMode: 'read-only', initialInput, manager: { sessionId: 'asking-session' },
                    ...(agentWithFiles ? { sessionPlacement: actionArgs.sessionPlacement } : {}) }),
                caller: { kind: 'host' },
                surface: 'agent',
                authority: 'present_user',
                confirmation: undefined,
            }]);
            return;
        }
        const result = await execute('session.spawn_new', input,
            { surface: 'ui', serverId, actionRequestId: `encrypted-restricted-${scenario}` });
        const scopedTitle = t('machines.sharing.accessClass.scopedStartTitle', { owner: 'Alice' });
        expect(choiceAnswer.titles).toEqual(scenario === 'answers-restrict'
            ? [t('machines.sharing.accessClass.firstUseTitle', { owner: 'Alice' })] : scenario === 'full-post-quantum' ? [scopedTitle] : []);
        // Only a start on a Full Machine brings the sign-in made for that Machine, and the person is told before it goes.
        if (scenario === 'full-post-quantum') {
            const scopedBody = choiceAnswer.asked.find(({ title }) => title === scopedTitle)?.message?.replaceAll('\u2060', '');
            expect(scopedBody).toBe(t('machines.sharing.accessClass.scopedStartBody',
                { owner: 'Alice', machine: 'alice-machine', sendsSignIn: true }));
        }
        expect(choiceAnswer.asked.some(({ buttons }) => buttons.includes(t('machines.sharing.accessClass.firstUseRestrict'))))
            .toBe(asks);
        expect(sent.map(mint => mint.restrictedSpawnBeforeActionSelection), JSON.stringify(result)).toEqual([[]]);
        expect(result).toMatchObject({ ok: false, errorCode: 'credential_scope_denied' });
    });

    it.each(['Workflow library', 'mounted plugin'] as const)('shows an encrypted guest the titles and saved review status of repository Workflows in one list (%s)', async caller => {
        await loadSyncSingletonForTests();
        const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const { default: axios } = await import('axios');
        const { computeSha256HexDigest } = await import('@happier-dev/protocol/crypto/canonicalDigest');
        const { createRepositoryWorkflowDefinitions } = await import('../../../../../cli/src/session/actions/repositoryWorkflowDefinitions');
        const { executeConfiguredFilesystemEffect } = await import('../../../../../cli/src/rpc/handlers/fileSystem/filesystemEffectOperation');
        const { createProjectSetupTrustClient } = await import('../../../../../cli/src/workspaces/projectSetup/projectSetupTrust');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const { listRepositoryWorkflows } = await import('@/sync/domains/workflows/workflowRepositoryActions');
        const { sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1 } = await import('@happier-dev/protocol/workspaces/projectSetup/projectTrustRowV1');
        const homeId = 'srv_workflow_catalog_review';
        const secret = new Uint8Array(32).fill(7);
        const credentials = { token: createAccountTokenForTests('ben', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        const serverId = await addHomeWithMachineAccessClass({ name: 'Workflow catalog Home', serverUrl: 'https://workflow-catalog-review.test',
            serverIdentityId: homeId, accountId: 'ben', currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: { ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 1 } });
        const sealing = { writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes: getRandomBytes,
            material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) } };
        const rootPath = await mkdtemp(join(tmpdir(), 'happier-mounted-repo-'));
        onTestFinished(() => rm(rootPath, { recursive: true, force: true }));
        const folder = { id: 'guest-folder', serverId: homeId, machineId: 'anna-machine', rootPath, projectKey: 'ben-project', createdAtMs: 1 };
        const key = { kind: 'workspace-ref' as const, serverId: homeId, id: folder.id };
        harness.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
            rows: [{ key, revision: 0, content: createProjectAccountRowCipherV1({ mode: 'e2ee', ...sealing }).seal({ key, value: folder }) }] } });
        harness.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list`, { body: { rows: [] } });
        const project = { serverId: homeId, projectId: folder.projectKey };
        const [reviewed, changed, neverReviewed] = ['.happier/workflows/approved.yaml', '.happier/workflows/changed.yaml', '.happier/workflows/unreviewed.yaml'] as const;
        const title = 'Review the revised checkout';
        const yamlFor = (path: string) => `kind: happier.workflow\nversion: 1\n${path === changed ? `title: ${title}\n` : ''}definition:\n  version: 1\n  blocks:\n    - { kind: wait, id: review, document: { text: '${path}', references: [], attachments: [] } }\n`;
        await mkdir(join(rootPath, '.happier', 'workflows'), { recursive: true });
        await Promise.all([reviewed, changed, neverReviewed].map(path => writeFile(join(rootPath, path), yamlFor(path))));
        const digest = computeSha256HexDigest(yamlFor(reviewed));
        const digestsByPath = { [reviewed]: digest, [changed]: 'b'.repeat(64) };
        const trustRead = `${PROJECT_TRUST_ROUTE_V1}/read`;
        harness.answer(serverId, trustRead, { body: { status: 'present', revision: 1, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ ...sealing, kind: PROJECT_TRUST_ACCOUNT_SCOPED_BLOB_KIND_V1, payload: { project, digestsByPath } }) } } });
        const sent: unknown[] = [];
        const expectedTarget = { kind: 'machine', machineId: folder.machineId,
            project: { machineId: folder.machineId, directory: folder.rootPath, workspaceRefId: folder.id } } as const;
        const boundaryOptions = { custodian: { accountId: 'anna', displayName: 'Anna' }, accessClass: 'full',
            sessionStart: 'scoped', machineId: folder.machineId, installationId: 'anna-installation', tokenEpoch: 0 } as const;
        const machineHome = 'https://workflow-catalog-machine.test';
        const get = vi.spyOn(axios, 'get').mockImplementation(async url => String(url) === `${machineHome}/v1/account/encryption/currentness`
            ? { status: 200, data: createAccountEncryptionCurrentnessFixtureForCredentials(credentials) } : { status: 404 });
        const post = vi.spyOn(axios, 'post').mockImplementation(async url => String(url) === `${machineHome}${trustRead}`
            ? { status: 200, data: { status: 'absent' } } : { status: 404 });
        onTestFinished(() => { get.mockRestore(); post.mockRestore(); });
        const repository = createRepositoryWorkflowDefinitions({ project, rootPath,
            // The guest's saved trust is on the invoking Account. The installed reader has received none.
            trust: createProjectSetupTrustClient({ serverHttpBaseUrl: machineHome,
                credentials: { token: credentials.token, encryption: { type: 'legacy', secret } } }),
            context: { surface: 'plugin', externalActionTarget: expectedTarget },
            executeFilesystem: ({ actionId, input, context }) => executeConfiguredFilesystemEffect(
                { workingDirectory: rootPath, accessPolicy: { kind: 'restrictedRoots', roots: [rootPath] } }, { actionId, input }, context.signal),
        });
        const boundary = await answerExternalActionAccountForHome(harness, serverId, { ...boundaryOptions, actionId: 'workflow.definition.list',
            async execute(input, { authorization, invocation, pluginInvocation, target }) {
                expect(input).toEqual({ repositoryOnly: true });
                expect(target).toEqual(expectedTarget);
                expect(authorization.binding.accountId).toBe('ben');
                if (caller === 'mounted plugin') expect(pluginInvocation).toMatchObject({ kind: 'mountedPluginSurface',
                    mountedBinding: { pluginId: 'happier.qa', contributionLocalId: 'qa', occurrenceId: 'qa-current' } });
                sent.push(invocation.requesterPolicy?.projectRows?.setups?.flatMap(({ value }) => Object.keys(value.trustedWorkflows ?? {})) ?? []);
                return { definitions: [], repoWorkflows: (await repository.list()).entries };
            } });
        if (caller === 'mounted plugin') await answerExternalActionAccountForHome(harness, serverId, { ...boundaryOptions, actionId: 'workflow.definition.get',
            async execute(input, { authorization, pluginInvocation, target }) {
                const workflow = `repo:${changed}`;
                expect(input).toEqual({ workflow });
                expect(target).toEqual(expectedTarget);
                expect(authorization.binding.accountId).toBe('ben');
                expect(pluginInvocation).toMatchObject({ kind: 'mountedPluginSurface', mountedBinding: { pluginId: 'happier.qa' } });
                return await repository.get(workflow);
            } });
        answerMachineAccessClass(serverId, boundary.machine);
        answerAccountKvRows(serverId);
        storage.getState().activateProfileScope({ serverId, accountId: 'ben' });
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        if (!accountLifetime) throw new Error('Expected the guest’s active Account scope');
        const address = { project: { machineId: folder.machineId, directory: folder.rootPath, workspaceRefId: folder.id }, accountLifetime };
        const rows = caller === 'Workflow library' ? (await listRepositoryWorkflows(address)).rows : await (async () => {
            const { createAppPageActionHostApi } = await import('@/dev/testkit/harness/appPluginPage');
            const { createCanonicalPluginReactNativeHostApiAdapter } = await import('@/components/plugins/reactNative/hostApi');
            const { createPluginSurfaceContextFixture } = await import('@/dev/testkit/fixtures/pluginSurfaceContextFixture');
            const pluginId = 'happier.qa';
            const contributionId = 'qa';
            const surfaceContext = { pluginId, contributionId, surfaceId: 'qa-repository-catalog', placement: 'appSurface' as const,
                platform: 'web' as const, channel: 'internal' as const, resourceScope: [], diagnostics: [] };
            const host = createAppPageActionHostApi({ surfaceContext, actionAccountLifetime: accountLifetime,
                callerBinding: { pluginId, contributionLocalId: contributionId, occurrenceId: 'qa-current' },
                callerSourceCustody: { kind: 'development', registeredRootId: 'qa-development-root' },
                hostAction: { execute: createFrontDoorActionExecute(createDefaultActionExecutor()),
                    context: { serverId, expectedAccountId: 'ben' } },
            });
            const adapter = createCanonicalPluginReactNativeHostApiAdapter({
                surface: createPluginSurfaceContextFixture({ accountScope: accountLifetime.scope, target: { kind: 'app' } }),
                requestSurface: surfaceContext, installedMethods: host.installedMethods,
                handleRequest: host.handleRequest, isCurrent: accountLifetime.isCurrent,
            });
            try {
                const { WorkflowActionOutputSchemasV1 } = await import('@happier-dev/protocol/workflows/actionsV1');
                const result = await adapter.api.executeAction('workflow.definition.list', { repositoryOnly: true }, {
                    externalActionTarget: { kind: 'machine', machineId: address.project.machineId, project: address.project },
                });
                const listed = WorkflowActionOutputSchemasV1['workflow.definition.list'].parse(result).repoWorkflows;
                const selected = listed?.find(row => row.path === changed);
                if (!selected) throw new Error('Expected the mounted list to include the changed Workflow');
                const opened = await adapter.api.executeAction('workflow.definition.get', { workflow: selected.workflow }, { externalActionTarget: expectedTarget });
                expect(WorkflowActionOutputSchemasV1['workflow.definition.get'].parse(opened)).toMatchObject({ path: changed, yaml: yamlFor(changed) });
                return listed;
            } finally {
                adapter.dispose();
                host.dispose?.();
            }
        })();
        expect(rows).toMatchObject([
            { path: reviewed, consent: 'trusted' },
            { path: changed, title, consent: 'changed_since_approved' },
            { path: neverReviewed, consent: 'review_required' },
        ]);
        expect(sent).toEqual([[]]);
        expect(harness.requestsFor(trustRead).map(request => request.input)).toContainEqual({ project, purpose: 'workflows' });
        expect(harness.requestsFor('/v1/actions/workflow.definition.get')).toHaveLength(caller === 'mounted plugin' ? 1 : 0);
    });

    // That computer can't read or keep an encrypted person's yes to Workflow files, so their App asks, saves and sends it.
    it.each(['one file', 'and a Team sign-in', 'declined', 'the digest of the text they saw'] as const)('asks once about Workflow files on another person\'s Machine and starts with that yes (%s)', async scenario => {
        await loadSyncSingletonForTests();
        const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
        const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
        const { computeSha256HexDigest } = await import('@happier-dev/protocol/crypto/canonicalDigest');
        const actionId = 'workflow.run.start';
        const homeId = `srv_workflow_files_${scenario.replaceAll(/\W/gu, '_')}`;
        const secret = new Uint8Array(32).fill(7);
        const credentials = { token: createAccountTokenForTests('bob', { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        const serverId = await addHomeWithMachineAccessClass({ name: 'Workflow file Home', serverUrl: `https://${homeId.replaceAll('_', '-')}.test`,
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: { ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials),
            accountScopedWriteV2At: 1 } });
        const sealing = { writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes: getRandomBytes,
            material: { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(secret) } };
        const folder = { id: 'own-folder', serverId: homeId, machineId: 'alice-machine', rootPath: '/project', projectKey: 'own-project', createdAtMs: 1 };
        const key = { kind: 'workspace-ref' as const, serverId: homeId, id: folder.id };
        harness.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
            rows: [{ key, revision: 0, content: createProjectAccountRowCipherV1({ mode: 'e2ee', ...sealing }).seal({ key, value: folder }) }] } });
        harness.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/list`, { body: { rows: [] } });
        const project = { serverId: homeId, projectId: 'own-project' };
        let saved: Readonly<{ status: 'absent' } | { status: 'present'; revision: number; content: unknown }> = { status: 'absent' };
        harness.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/read`, { select: body =>
            ({ body: (body as { purpose?: string }).purpose === 'workflows' ? saved : { status: 'absent' } }) });
        const written: unknown[] = [];
        harness.answer(serverId, `${PROJECT_TRUST_ROUTE_V1}/mutate`, { select: body => {
            const { content, ...write } = ProjectWorkflowTrustMutationRequestV1Schema.parse(body);
            written.push(write);
            saved = { status: 'present', revision: written.length, content };
            return { body: { status: 'updated', revision: written.length, cursor: 1 } };
        } });
        const [path, child] = ['.happier/workflows/review.yaml', '.happier/workflows/child.yaml'];
        const files: Record<string, string> = { [path]: computeSha256HexDigest('review'), [child]: computeSha256HexDigest('child') };
        const otherText = scenario === 'the digest of the text they saw';
        const shown: Record<string, string> = { [path]: otherText ? 'other' : 'review', [child]: 'child' };
        const document = { kind: 'happier.workflow', version: 1, definition: { version: 1, blocks: [{ kind: 'wait', id: 'check', document: { text: 'Check' } }] } };
        const teamCredentialSources = [{ teamId: 'team-a', resourceId: 'resource-a', teamName: 'Team A', accountName: 'Build account' }];
        const sent: unknown[] = [];
        const started: string[] = [];
        const boundary = await answerExternalActionAccountForHome(harness, serverId, { custodian: { accountId: 'alice', displayName: 'Alice' }, accessClass: 'full',
            sessionStart: 'scoped', machineId: 'alice-machine', installationId: 'alice-installation', actionId, tokenEpoch: 0,
            failure: result => ActionExecuteFailureSchema.safeParse(result).data ?? null,
            async execute(input, { target, invocation, authorization, requestId }) {
                const agreed = invocation.requesterPolicy?.projectRows?.setups?.[0]?.value.trustedWorkflows ?? {};
                sent.push(agreed);
                const open = Object.entries(files).filter(([name, digest]) => agreed[name] !== digest);
                const receiver = createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1('bob'),
                    prepareHostReviewedChildren: async () => ({ children: [], ...(open.length > 0 ? { requiredByPolicy: true, answeredByRequesterDevice: true } : {}),
                        approvalPreview: { ...(open.length > 0 ? { repositoryWorkflowReview: { files: Object.entries(files).map(([name, digest]) =>
                            ({ workflow: `repo:${name}`, path: name, digest, consent: 'review_required', document, yaml: shown[name] })) } } : {}),
                            ...(scenario === 'and a Team sign-in' ? { teamCredentialSources } : {}) } }),
                    workflowAction: async (args: { input: unknown }) => {
                        const { runId } = WorkflowRunStartRequestV1Schema.parse(args.input);
                        started.push(runId);
                        return { admission: 'created', run: createWorkflowRunSummaryFixture({ id: runId, machineId: 'alice-machine' }) };
                    } } as unknown as ActionExecutorDeps);
                const result = await receiver.execute(actionId, input, { surface: 'ui', authority: 'present_user', actionCaller: invocation.caller,
                    presentUserConfirmation: invocation.presentUserConfirmation, interactivePresentation: 'unavailable', serverId: homeId,
                    serverIdentityId: homeId, runtimeAccountId: 'bob', actionRequestId: requestId, externalActionTarget: target,
                    actionsSettings: { v: 1, actions: {} }, externalActionExecutionAuthorization: authorization });
                return result.ok ? result.result : result;
            } });
        answerMachineAccessClass(serverId, boundary.machine, () => 'full', () => true);
        harness.answer(serverId, 'GET /v1/machines/alice-machine/access', { body: { machineId: 'alice-machine', custodian: boundary.machine.access.custodian,
            access: { ...boundary.machine.access, effectiveAccessClass: 'full' }, canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [] } });
        const { t } = await import('@/text');
        choiceAnswer.text = [t('machines.sharing.accessClass.scopedStartContinue'), t('machines.sharing.accessClass.firstUseContinue')];
        answerAccountKvRows(serverId);
        const reviewed: unknown[] = [];
        let agrees = scenario !== 'declined';
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async ({ preview }) => {
            const review = (preview as { hostReviewedContent?: { repositoryWorkflowReview?: { files: unknown }; teamCredentialSources?: unknown } }).hostReviewedContent;
            reviewed.push(review?.repositoryWorkflowReview ? review.teamCredentialSources ? 'files and Team sign-in' : 'files' : 'sign-in');
            if (!review?.repositoryWorkflowReview) return true;
            const answer = agrees;
            if (otherText) agrees = false;
            return answer;
        } });
        const press = (runId: string) => createFrontDoorActionExecute(executor)(actionId, { runId, source: { kind: 'repo', workflow: `repo:${path}` } }, {
            surface: 'ui', serverId, actionRequestId: `press-${runId}`, externalActionTarget: { kind: 'machine', machineId: 'alice-machine',
                project: { machineId: 'alice-machine', directory: '/project', workspaceRefId: folder.id } } });
        const [first, second] = ['44444444-4444-4444-8444-444444444451', '44444444-4444-4444-8444-444444444452'] as const;
        const result = await press(first);
        const team = scenario === 'and a Team sign-in';
        const asked = ['sign-in', team ? 'files and Team sign-in' : 'files'];
        expect(reviewed, JSON.stringify({ result, sent })).toEqual(otherText ? [...asked, 'files'] : asked);
        if (otherText) {
            // Their yes is to the text they saw. That Machine would run another one, so it asks again, and nothing starts.
            const saw = computeSha256HexDigest('other');
            expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            expect(sent).toEqual([{}, { ...files, [path]: saw }]);
            sent.length = 0;
            await press(second);
            expect(sent[0]).toEqual({ [path]: saw });
            expect(started).toEqual([]);
            return;
        }
        if (scenario === 'declined') {
            expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            expect([written, started]).toEqual([[], []]);
            return;
        }
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { admission: 'created', run: { id: first } } });
        expect(sent).toEqual([{}, files]);
        expect(written).toEqual([{ purpose: 'workflows', project, expectedRevision: 'absent' }]);
        expect(JSON.stringify(saved)).not.toContain('child.yaml');

        // The next start brings the yes to the named file; the App answers for the one it starts, without asking again.
        reviewed.length = 0; sent.length = 0;
        expect(await press(second)).toMatchObject({ ok: true, result: { run: { id: second } } });
        // A Team sign-in is shown at every start.
        expect(reviewed).toEqual(team ? asked : ['sign-in']);
        expect(sent).toEqual([{ [path]: files[path] }, files]);
        expect(started).toEqual([first, second]);
        expect(written).toHaveLength(1);

        // A changed file is asked about again.
        files[child] = computeSha256HexDigest('changed');
        shown[child] = 'changed';
        reviewed.length = 0;
        expect(await press('44444444-4444-4444-8444-444444444453')).toMatchObject({ ok: true });
        expect(reviewed).toEqual(asked);
    });

    // Without encryption nothing is sealed either, and that Machine reads neither this person's rules nor their Action
    // settings. Both are applied here before the Home is asked to sign.
    it.each(['allowed', 'switched-off', 'crew-member', 'crew-member-with-memory'] as const)('applies the person\'s own rules and Action settings to a start without encryption and without a sign-in (%s)', async scenario => {
        await loadSyncSingletonForTests();
        const crew = scenario === 'crew-member' || scenario === 'crew-member-with-memory';
        const includesMemory = scenario === 'crew-member-with-memory';
        const homeId = `srv_plain_scoped_${scenario}`;
        const serverUrl = `https://plain-scoped-${scenario}.test`;
        const serverId = await harness.addHome({ name: 'Team Home', serverUrl,
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true });
        const features = createRootLayoutFeaturesResponse({
            features: { machines: { enabled: true, accessClassRead: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: homeId }, guestCli: { source: 'public-release', line: '0.3', channel: 'stable' } },
        });
        Reflect.set(features.features, 'workflows', { enabled: true });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        harness.answer(serverId, '/v1/features', { body: features });
        harness.answer(serverId, '/v1/features/authenticated', { body: features });
        answerNoDefaultAccounts(serverId);
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {
            memoryUseInNewSessions: !includesMemory,
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'session.spawn_new': ['ui'] },
                ...(scenario === 'switched-off' ? { actions: { 'session.spawn_new': { enabled: false } } } : {}) },
        } }, version: 1 } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        let ownRuleReads = 0;
        harness.answer(serverId, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1, { select: () => {
            ownRuleReads += 1;
            return { body: ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] }) };
        } });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(9));
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }), kind: 'persistent', active: true,
            installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } } as const;
        answerMachineAccessClass(serverId, machine, () => 'restricted', () => true);
        harness.answer(serverId, 'GET /v1/machines/alice-machine/access', { body: {
            machineId: 'alice-machine', custodian, canManage: false, grants: [], ownDirectGrant: false,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready', effectiveAccessClass: 'restricted', sessionStart: 'scoped' },
            ownAccessSources: [{ principal: { kind: 'team', teamId: 'team' }, displayName: 'Shared with Bob', accessClass: 'restricted', selfRestricted: false }],
        } });
        answerAccountKvRows(serverId);
        const leadId = 'crew-lead';
        const attachment = { id: 'crew-memory', ref: { kind: 'doc', artifactId: 'crew-memory', serverId },
            enabled: true, placement: 'system_append' } as const;
        const memoryFact = 'Keep coverage for the parser.';
        if (includesMemory) {
            await harness.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
                id: attachment.ref.artifactId,
                header: encodePlainArtifactStoredContent({ v: 1, kind: 'memory_doc.v1', title: 'Crew memory' }),
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(MemoryDocBodyV1Schema.parse({
                    v: 1, index: [{ id: 'fact', text: memoryFact, createdAtMs: 1, sourceSessionRef: null }], topics: [],
                })) }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            }) });
        }
        if (crew) {
            const metadata = { host: 'fixture', homeDir: '/home/user', path: '/lead', machineId: 'lead-machine', flavor: 'codex',
                work: { memoryEnabled: includesMemory, ...(includesMemory ? { promptStack: [attachment] } : {}),
                    sessionRolesV1: snapshotSessionRolesAtSpawnV1({ roles: {}, crew: {
                    source: { kind: 'account' }, rows: [{
                        rowId: 'worker', as: 'session', label: 'Worker', job: 'Read the diff',
                        setup: { kind: 'custom', setup: SessionSetupBodyV1Schema.parse({
                            placement: { fixed: { serverId, machineId: machine.id }, directory: '/workspace/project' },
                        }) },
                    }],
                } }) } };
            const session = createPlainSessionCurrentProjectionRecordFixture({ id: leadId, active: true, metadata });
            harness.answer(serverId, `GET /v2/sessions/${leadId}`, { body: { session } });
        }
        const minted: ReturnType<typeof ExternalActionExecutionAuthorizationRequestV1Schema.parse>['envelope'][] = [];
        harness.answer(serverId, '/v1/actions/session.spawn_new/execution-authorization', { select: body => {
            minted.push(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope);
            return { status: 403, body: { error: 'credential_scope_denied' } };
        } });
        const { t } = await import('@/text');
        choiceAnswer.text = t('machines.sharing.accessClass.scopedStartContinue');
        const executor = createDefaultActionExecutor();
        const creationKey = SessionCreationKeyV1Schema.parse('plain-scoped-' + scenario);
        const context = { surface: 'ui' as const, serverId, expectedAccountId: 'bob', actionRequestId: creationKey };
        const { executeSessionSpawnNewAction } = await import('./sessionSpawnNewAction');
        const result = crew
            ? await executeSessionSpawnNewAction({ creationKey, crewRowId: 'worker', manager: { sessionId: leadId } }, context, executor)
            : await createFrontDoorActionExecute(executor)('session.spawn_new', SessionSpawnNewInputV2Schema.parse({
            executionTarget: { serverId: homeId, machineId: 'alice-machine' },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        }), context);
        expect(minted.map(envelope => envelope.v), JSON.stringify(result)).toEqual(scenario === 'switched-off' ? [] : [1]);
        expect(result).toMatchObject({ ok: false, errorCode: scenario === 'switched-off' ? 'action_disabled' : 'credential_scope_denied' });
        expect(ownRuleReads).toBe(scenario === 'switched-off' ? 0 : 1);
        if (crew) {
            // The saved row takes the lead's Memory preference over the Account default.
            expect(minted[0]).toMatchObject({ target: { machineId: machine.id },
                startValues: { crewLeadMemoryEnabled: includesMemory } });
        }
        if (includesMemory) {
            const envelope = minted[0];
            if (envelope?.v !== 1) throw new Error('Expected the plain requester’s authorization envelope');
            expect(envelope.startValues?.prompts?.sessionBlocks).toEqual(expect.arrayContaining([expect.stringContaining(memoryFact)]));
            const input = SessionSpawnNewMachineActionInputV2Schema.parse(envelope.input);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-signed-spawn', binding: {
                actionId: 'session.spawn_new', authentication: { kind: 'account', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
                accountId: 'bob', custodianAccountId: custodian.accountId, serverIdentityId: homeId,
                machineId: machine.id, installationId: machine.installationId, requestId: envelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                target: envelope.target, restrictedTarget: true,
            } });
            const requesterHttpProjection = { accountId: 'bob', serverId: homeId, serverIdentityId: homeId,
                serverHttpBaseUrl: serverUrl, accountEncryptionMode: 'plain' as const,
                isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-test-action-proof': 'installed' }),
            };
            const { commitDaemonLaunchSession } = await import('../../../../../cli/src/daemon/spawn/commitDaemonLaunchSession');
            const { default: axios } = await import('axios');
            const post = vi.spyOn(axios, 'post').mockResolvedValue({
                status: 200, data: { created: true, session: { id: 'crew-child', encryptionMode: 'plain' } },
            });
            const committed = new Error('Stop after the child is committed, before the launch reads its grants');
            const onCommitted = vi.fn(() => { throw committed; });
            try {
                await expect(commitDaemonLaunchSession({
                    api: { getOrCreateSession: async () => { throw new Error('The receiving computer must use the signed Home POST'); } },
                    credentials: { token: createAccountTokenForTests(custodian.accountId), encryption: null },
                    directory: '/workspace/project', onCommitted,
                    options: { directory: '/workspace/project', promptStack: input.promptStack,
                        memoryEnabled: envelope.startValues?.crewLeadMemoryEnabled,
                        spawnActionContext: { externalActionExecutionAuthorization: { ...authorization, requesterHttpProjection } },
                    },
                })).rejects.toBe(committed);
                expect(onCommitted).toHaveBeenCalledWith({ sessionId: 'crew-child', created: true });
                expect(post).toHaveBeenCalledWith(`${serverUrl}/v1/sessions`, expect.objectContaining({
                    encryptionMode: 'plain', ownerMetadata: { t: 'plain', v: expect.objectContaining({
                        work: expect.objectContaining({ memoryEnabled: true, promptStack: [attachment] }),
                    }) },
                }), expect.anything());
            } finally {
                post.mockRestore();
            }
        }
    });

    // P03 R11 ruling: the rare review→confirm path re-dispatches as a fresh invocation and may re-read
    // Machine grants once; no per-invocation custody carrier is kept between the two presses.
    it.each(['full', 'restricted before the review'] as const)('confirms a carried daemon review with at most two Machine grants reads (P03 R11, %s)', async access => {
        let requesterDispatches = 0;
        const homeId = 'srv_requester_confirm';
        const serverId = await addHomeWithMachineAccessClass({ name: 'Original requester Home', serverUrl: 'https://requester-confirm.test',
            serverIdentityId: homeId, accountId: 'bob', currentAccount: true });
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const installation = installationKeyPairFixture(new Uint8Array(32).fill(5));
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }), kind: 'persistent', active: true,
            installationId: 'alice-installation', installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
            revokedAt: null, replacedByMachineId: null, dataEncryptionKey: null, runnerContentKeyBinding: null,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } } as const;
        answerMachineAccessClass(serverId, machine);
        // The review describes the access that holds when it is shown, not when the start was first pressed.
        harness.answer(serverId, '/v1/machines/alice-machine/access', { select: () => ({ body: {
            machineId: 'alice-machine', custodian,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready',
                ...(access !== 'full' && requesterDispatches > 0 ? { effectiveAccessClass: 'restricted' } : {}) },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } }) });
        harness.answer(serverId, '/v1/actions/session.spawn_new/execution-authorization', { select: body => {
            const mint = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            return { body: ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'requester-confirm-root', installationRecipient: installationRecipientAnswerFixture(installation, 'alice-installation'), binding: {
                accountId: 'bob', authentication: { kind: 'account', tokenEpoch: 0 }, serverIdentityId: homeId,
                machineId: 'alice-machine', installationId: 'alice-installation', custodianAccountId: 'alice',
                accountEncryptionMode: 'plain', actionId: 'session.spawn_new', requestId: mint.envelope.requestId,
                target: mint.envelope.target, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(mint.envelope),
            } }) };
        } });
        harness.answer(serverId, '/v1/actions/session.spawn_new', { select: body => {
            const carried = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            requesterDispatches += 1;
            // The receiving daemon (no presenter) carries its review back on the first press; the confirmed press executes.
            if (requesterDispatches === 1) return { body: { v: 1, actionId: 'session.spawn_new', requestId: carried.envelope.requestId,
                execution: { ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required',
                    effectAttempted: false, details: { review: { actionArgs: carried.envelope.v === 1 ? carried.envelope.input : undefined, preview: { summary: 'Start a Session' } },
                        reviewDigest: 'R'.repeat(43) } } } };
            return { body: { v: 1, actionId: 'session.spawn_new', requestId: carried.envelope.requestId,
                execution: { ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' } } } };
        } });
        const previews: unknown[] = [];
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async ({ preview }) => {
            previews.push(preview);
            return true;
        } });
        const result = await executor.execute('session.spawn_new', SessionSpawnNewInputV2Schema.parse({
            executionTarget: { serverId: homeId, machineId: 'alice-machine' },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        }), { surface: 'ui', authority: 'present_user', serverId, actionRequestId: 'requester-confirm', actionCaller: { kind: 'host' } });
        expect(result, JSON.stringify(result)).toEqual({ ok: true, result: SessionSpawnNewResultV1Schema.parse({
            type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted' }) });
        // The carried review is completed by the person's own preview builder, so the requester's custody is disclosed.
        expect(previews).toHaveLength(1);
        expect(previews[0]).toMatchObject({ requesterCredentialDisclosure: {
            disposition: 'ordinary_requester', accountId: 'bob', machineId: 'alice-machine', fullSignIn: access === 'full' } });
        const { t } = await import('@/text');
        expect(previews[0]).toMatchObject({ summary: expect.stringContaining(
            t(access === 'full' ? 'machineRequester.fullSignIn' : 'machineRequester.scopedSignIn', { machine: 'alice-machine' })) });
        expect(requesterDispatches).toBe(2);
        expect(harness.requestsFor('/v1/machines/alice-machine/access').length).toBeLessThanOrEqual(2);
    });

    it.each([
        { surface: 'ui', route: 'native', pendingReview: false }, { surface: 'ui', route: 'provider', pendingReview: false },
        { surface: 'ui', route: 'auth-free', pendingReview: false }, { surface: 'ui', route: 'native', pendingReview: true },
    ] as const)('discloses the original requester custody before a $surface $route Ask can launch (pending review=$pendingReview)', async ({ surface, route, pendingReview }) => {
        const serverId = await addHomeWithMachineAccessClass({ name: 'Original requester Home', serverUrl: 'https://requester-disclosure.test',
            serverIdentityId: 'srv_requester_disclosure', accountId: 'bob', currentAccount: true });
        const home = harness.findByServerUrl('https://requester-disclosure.test');
        if (!home?.token) throw new Error('Missing original requester credential');
        harness.answer(serverId, '/v1/home/governance/get', { body: { homeDefaults: null } });
        await harness.requireActionApproval(serverId, 'session.spawn_new', surface);
        const custodian = { accountId: 'alice', displayName: 'Alice' };
        const machine = { ...createPlainMachineRowFixture({ id: 'alice-machine', accountId: 'alice' }),
            installationId: 'alice-installation',
            installationMlDsa65PublicKey: encodeBase64(installationKeyPairFixture(new Uint8Array(32).fill(9)).publicKey, 'base64url'),
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } as const };
        answerMachineAccessClass(serverId, machine);
        harness.answer(serverId, '/v1/machines/alice-machine/access', { select: () => ({ body: {
            machineId: 'alice-machine', custodian,
            access: { custodian, role: 'use', resourceMode: 'plain', accessState: pendingReview && harness.requestsFor('/v1/actions/session.spawn_new').length > 0 ? 'key_pending' : 'ready' },
            canManage: false, grants: [], ownDirectGrant: true, ownAccessSources: [],
        } }) });
        answerDaemonCarriedReview(serverId, 'srv_requester_disclosure', 'session.spawn_new');
        const agentTargetKey = 'agent:happier.agent.claude/claude';
        if (route !== 'native') {
            const { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1,
                ProviderConnectionsCatalogV1Schema } = await import('@happier-dev/protocol/providers/connections/connectionRowsV1');
            const { DaemonProviderModelProjectionResponseV1Schema } = await import('@happier-dev/protocol/rpc');
            const connection = { v: 1, id: 'pc-selected', source: { kind: 'custom', template: {
                v: 1, name: 'Gateway', endpointTemplates: [{ id: 'api', protocol: 'anthropic',
                    baseUrl: 'https://private-provider-endpoint.test', capabilities: {
                        streaming: 'unknown', toolRoundTrips: 'unknown', statefulResponses: 'unknown', reasoningControls: 'unknown',
                    } }], catalog: { source: 'manual', manualModelPolicy: 'allowed' },
                ...(route === 'provider' ? { credential: { kind: 'apiKey', slotId: 'apiKey', required: true,
                    transports: [{ id: 'runtime-key', protocols: ['anthropic'], uses: ['runtime'], destination: {
                        kind: 'httpHeader', name: 'authorization', format: 'bearer',
                    } }] } } : {}),
            } }, role: 'named', displayName: 'Work', displayNameMode: 'custom', deployment: { kind: 'external' },
                revision: 1, createdAt: 1, updatedAt: 1 };
            const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1,
                connections: [connection, { ...connection, id: 'pc-unused', displayName: 'Unused neighbor' }],
                secretBindingsByConnectionId: { 'pc-selected': { account: { apiKey: 'happier:shared-secret:v1:private-selected-ref' } },
                    'pc-unused': { account: { apiKey: 'happier:shared-secret:v1:private-unused-ref' } } },
            });
            harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
            harness.answer(serverId, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { body: {
                status: 'present', revision: 1, content: { t: 'plain', v: catalog },
            } });
            const modelProjection = DaemonProviderModelProjectionResponseV1Schema.parse({ status: 'success', agentTargetKey,
                groups: [{ connectionId: 'pc-selected', providerName: 'Gateway', connectionName: 'Work',
                    connectionRole: 'named', connectionDisplayNameMode: 'custom', connectionRevision: 1,
                    modelLoadAction: 'descriptor_absent', authorization: { authorized: true }, manualModelPolicy: 'allowed',
                    supportsFreeformModelIds: true, suppressedConnectedServiceIds: ['anthropic', 'claude-subscription'], rows: [],
                }],
            });
            const preparationBoundary = machineDispatch.getMockImplementation()!;
            machineDispatch.mockImplementation(async request => request.method === 'daemon.providers.model.projection'
                ? modelProjection : preparationBoundary(request));
        }
        // A different focused Home must not become the preview's actor or target.
        await harness.addHome({ name: 'Other Home', serverUrl: 'https://requester-disclosure-other.test', accountId: 'carol' });
        const controller = new AbortController();
        const pending = createFrontDoorActionExecute(createDefaultActionExecutor())('session.spawn_new', {
            executionTarget: { serverId, machineId: 'alice-machine' },
            directory: { kind: 'path', path: '/workspace/project' },
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
            ...(route !== 'native' ? { modelSelection: { v: 1, ref: {
                agentTargetKey, providerConnectionId: 'pc-selected', modelId: 'selected-model',
            }, updatedAt: 1 } } : {}),
            connectedServices: { v: 2, bindingsByServiceId: {
                'happier.agent.claude/anthropic': { source: 'connected', selection: 'profile', profileId: 'private-selected-account' },
                'happier.agent.claude/claude-subscription': { source: 'native' },
            } },
        }, { surface, serverId, actionRequestId: `requester-disclosure-${surface}`, signal: controller.signal });
        try {
            // An own-UI Ask confirms in place with the person. A daemon carries its review back only to an own-UI press;
            // the Approval a daemon creates for another surface (voice) takes its disclosure from the daemon side
            // (UI SYSTEM ORCH correction, option 1), so it is not exercised through this fixture.
            const result = await pending;
            if (pendingReview) {
                expect(ActionExecuteFailureSchema.parse(result)).toMatchObject({ ok: false, errorCode: 'session_data_key_unavailable',
                    details: { type: 'error', code: 'session_data_key_unavailable', retryable: false } });
                const { Modal } = await import('@/modal');
                expect(vi.mocked(Modal.show).mock.calls.some(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal')).toBe(false);
                expect(harness.requestsFor('/v1/actions/session.spawn_new')).toHaveLength(1);
                expect(harness.requestsFor('/v1/actions/session.spawn_new/execution-authorization')).toHaveLength(1);
                expect(harness.artifacts(serverId).list()).toEqual([]);
                expect(machineDispatch.mock.calls.some(([request]) => request?.payload?.kind === 'requester_session_bootstrap_v1')).toBe(false);
                return;
            }
            expect(result, JSON.stringify(result) + ' requests: ' + harness.requests.map(request => request.path).join(' ')).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
            const { Modal } = await import('@/modal');
            const review = vi.mocked(Modal.show).mock.calls.find(([config]) => config.chrome?.testID === 'actions.confirmation-review.modal')?.[0];
            // The generic Modal boundary erases its component-specific props.
            const confirmation = review?.props as ActionConfirmationReviewInput | undefined;
            if (!confirmation) throw new Error('Missing native confirmation review');
            expect(confirmation).toMatchObject({ actionId: 'session.spawn_new', preview: {
                requesterCredentialDisclosure: {
                    disposition: 'ordinary_requester', accountId: 'bob', machineId: 'alice-machine',
                    fullSignIn: true, selectedPurposeRuntimeAuth: true, hostCanInspectLocalProcess: true,
                },
            } });
            expect(harness.artifacts(serverId).list()).toEqual([]);
            const preview = confirmation.preview;
            const serialized = JSON.stringify(confirmation);
            const { readApprovalPreviewSummary } = await import('@/components/approvals/actionApprovalPresentation');
            const { t } = await import('@/text');
            // Both the Approval detail and transcript prompt consume this
            // existing summary presenter; safe facts alone are not disclosure.
            const summary = readApprovalPreviewSummary(preview as Parameters<typeof readApprovalPreviewSummary>[0]);
            expect(summary).toContain(t('machineRequester.fullSignIn', { machine: 'alice-machine' }));
            expect(summary).toContain(t('machineRequester.osVisibility', { owner: 'Alice', machine: 'alice-machine' }));
            if (route === 'native') {
                expect(summary).toContain('Anthropic');
                expect(summary).toContain('Claude');
            } else {
                expect(summary).not.toContain('Anthropic');
                expect(summary).not.toContain('Claude');
                if (route === 'provider') expect(summary).toContain('Gateway · Work');
                else expect(summary).not.toContain('Gateway');
                expect(summary).not.toContain('Unused neighbor');
                expect(summary).not.toContain('private-selected-ref');
                expect(summary).not.toContain('private-provider-endpoint');
            }
            expect(summary).not.toContain('Linear');
            expect(summary).not.toContain('private-selected-account');
            expect(serialized).not.toContain(home.token);
            expect(serialized).not.toContain('requesterBootstrap');
            expect(machineDispatch.mock.calls.some(([request]) => request?.payload?.kind === 'requester_session_bootstrap_v1')).toBe(false);
            const reads = harness.requestsFor('/v1/machines/alice-machine/access');
            expect(reads.length).toBeGreaterThan(0);
            expect(reads.every(read => read.serverId === serverId && read.token === home.token)).toBe(true);
            expect(harness.artifacts(harness.findByServerUrl('https://requester-disclosure-other.test')!.serverId).list()).toEqual([]);
        } finally {
            controller.abort();
            await pending;
        }
    });
});
