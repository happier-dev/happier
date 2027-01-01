import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { Server } from 'socket.io';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { forwardRpcCall } from '@/app/api/socket/rpc/forwardRpcCall';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { evaluateAccountStoredContentSocketCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, buildAccountStoredContentCompatibilitySocketAuthV1 } from '@happier-dev/protocol';
import { resolveExternalActionExecutionMachineAdmissionInTx, verifyCurrentExternalActionPrincipal, verifyExternalActionDomainExecutionRequest, verifyWorkflowExternalActionRequesterAuthorization } from './externalActionExecutionAuthorization';
import { randomUUID } from 'node:crypto';
import { projectSessionSpawnNewApiRequest } from '@happier-dev/protocol/actions/specs/session/lifecycle';
import { admitSessionSpawnNewActionInputV2, SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { deriveSessionCreationTagV1, SessionCreationKeyV1Schema } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { BotTemplateInstantiateInputV1Schema } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { buildBotTemplateMachineSetupPlanInputV1, prepareBotTemplateSetupV1 } from '@happier-dev/protocol/bots/templates/templateSetupV1';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
  encodeReviewedActionChildHttpProofV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    EXTERNAL_ACTION_REVIEWED_CHILD_HEADER, ExternalActionExecutionAuthorizationV1Schema, bindExternalActionExecutionAuthorizationHttpPathV1,
    prepareExternalActionResponseEnvelopeV1, projectExternalActionDeploymentPreparationEnvelopeAdmissionV1, ExternalActionRequestEnvelopeSchema, type ExternalActionRequestEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { auth } from './auth';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedDiscussionHttpFixture } from '@/app/api/routes/actions/discussionExecutionAuthorization.testkit';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { MachineSetupApplyInputV1Schema, managedMachineActionEndpointPathV1, SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MACHINE_SETUP_APPLY_ACTION_ID_V1, MANAGED_LIST_ACTION_ID_V1, SESSION_AGENT_READINESS_CHILDREN_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { db } from '@/storage/db';
import { MachineOperationProtocolCapabilitiesV1Schema } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { inTx } from '@/storage/inTx';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { buildManagedSessionBirthProofPayloadV1, MANAGED_SESSION_BIRTH_HEADER_V1 } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import { deriveMachineSetupCombinedRunIdV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { admitWorkflowRun } from '@/app/workflows/workflowRunService';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { readActiveMachineAdmissionInTx, removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";

describe('spawn-reviewed Machine software setup HTTP authority', () => {
    const accountStoredContentCompatibility = evaluateAccountStoredContentSocketCompatibility(
        buildAccountStoredContentCompatibilitySocketAuthV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION)).evaluation;
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-spawn-setup-auth-', initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 480_000);
    afterAll(async () => { await harness?.close(); });

    it.each([true, false])('resolves an opaque preset for the nested Plan under its admitted Apply requester (person=%s)', async presentUser => {
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, undefined,
            { machineReads: true, allowedActionIds: ['machines.setup.apply'] });
        try {
            const homeId = await getOrCreateServerIdentityId();
            const sources = [{ kind: 'accountPresetOpaque' as const, presetId: randomUUID(),
                presetRevision: 0, setupRevision: 0, contentEncryptionMode: 'e2ee' as const },
                { kind: 'direct' as const, setup: {} }];
            const body = { homeId, machineId: f.machine.id, sources };
            const root = await f.mint('machines.setup.apply', MachineSetupApplyInputV1Schema.parse({
                homeId, machineId: f.machine.id, targets: [{ ...body, desiredRevision: 0, recipePlans: [], exclusions: [] }],
            }), presentUser);
            const request = { method: 'POST', path: '/v1/machines/setup/resolve', body };
            // Apply itself already owns this Home read; nested Plan must retain that admission.
            expect(await f.verify(root, request)).not.toBeNull();
            expect(await f.verify(root, { ...request, body: { ...body, homeId: 'another-home' } }, 'machines.setup.plan')).toBeNull();
            expect(await f.verify(root, { ...request, body: { ...body, machineId: randomUUID() } }, 'machines.setup.plan')).toBeNull();
            expect(await f.verify(root, { ...request, method: 'GET' }, 'machines.setup.plan')).toBeNull();
            expect(await f.verify(root, { ...request, path: '/v1/machines/setup/report' }, 'machines.setup.plan')).toBeNull();
            expect(await f.verify(root, request, 'machines.agents.install')).toBeNull();
            expect(await f.verify(root, request, 'machines.setup.plan')).toMatchObject({
                effectActionId: 'machines.setup.plan', binding: { accountId: f.account.id,
                    actionId: 'machines.setup.apply', admittedMachineRole: 'manage' },
            });
        } finally { await f.app.close(); }
    });

    it.each([true, false])('opens only the reviewed Agent install child codec under combined Setup Manage admission (person=%s)', async presentUser => {
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, undefined, { machineReads: true,
            ...(presentUser ? {} : { allowedActionIds: ['machines.setup.apply'] }) });
        try {
            const homeId = await getOrCreateServerIdentityId();
            const install = { machineId: f.machine.id, agentId: 'codex', intent: 'install',
                waitForTerminal: true, consent: { vendorRecipe: true } };
            const root = await f.mint('machines.setup.apply', MachineSetupApplyInputV1Schema.parse({ homeId, machineId: f.machine.id, targets: [{
                homeId, machineId: f.machine.id, desiredRevision: 0,
                sources: [{ kind: 'direct', setup: { items: [{ kind: 'agent', agentId: 'codex' }] } }],
                recipePlans: [], appChildren: [{ sourceIndex: 0, itemIndex: 0,
                    actionId: 'machines.agents.install', input: install }],
            }] }), presentUser);
            const reviewedChild = { actionId: 'machines.agents.install' as const, role: 'machine_setup_app',
                inputDigest: computeActionInputApprovalDigestV1('machines.agents.install', install) };
            const request = { method: 'GET', path: `/v1/machines/${f.machine.id}`, reviewedChild };
            // The same signed requester can already read its root Machine codec.
            expect(await f.verify(root, { method: 'GET', path: request.path })).not.toBeNull();
            expect(await f.verify(root, { method: 'GET', path: request.path }, reviewedChild.actionId)).toBeNull();
            expect(await f.verify(root, { ...request, path: `/v1/machines/${randomUUID()}` }, reviewedChild.actionId)).toBeNull();
            expect(await f.verify(root, { ...request, method: 'POST' }, reviewedChild.actionId)).toBeNull();
            expect(await f.verify(root, { ...request, body: {} }, reviewedChild.actionId)).toBeNull();
            const signature = signExternalActionMachineRequestV1({ authorizationToken: root.token,
                installationId: root.binding.installationId, requestId: root.binding.requestId,
                target: root.binding.target, effectActionId: reviewedChild.actionId,
                ...request, privateKey: f.keyPair.secretKey });
            // The native issuer admits role/input; HTTP verifies its signed proof.
            for (const tamperedChild of [{ ...reviewedChild, role: 'unreviewed' }, { ...reviewedChild,
                inputDigest: computeActionInputApprovalDigestV1(reviewedChild.actionId, { ...install, agentId: 'claude' }) }]) {
                expect(await verifyExternalActionDomainExecutionRequest({ ...request, body: undefined, reviewedChild: tamperedChild,
                    authorizationToken: root.token, effectActionId: reviewedChild.actionId,
                    encodedTarget: encodeExternalActionResolvedTargetV1(root.binding.target), machineSignature: signature })).toBeNull();
            }
            const verified = await f.verify(root, request, reviewedChild.actionId);
            if (!presentUser) {
                expect(verified).toBeNull();
                return;
            }
            expect(verified).toMatchObject({
                effectActionId: reviewedChild.actionId, reviewedChildAdmission: reviewedChild,
                binding: { actionId: 'machines.setup.apply', admittedMachineRole: 'manage' },
            });
        } finally { await f.app.close(); }
    });

    it('admits the real public PAT spawn projection before reviewing Machine setup', async () => {
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, undefined, {
            allowedActionIds: ['session.spawn_new', ...Object.values(SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1).map(child => child.action)],
        });
        try {
            const homeId = await getOrCreateServerIdentityId();
            const canonical = SessionSpawnNewActionInputV2Schema.parse({ creationKey: randomUUID(),
                executionTarget: { serverId: homeId, machineId: f.machine.id }, directory: { kind: 'managed' },
                memoryEnabled: false,
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                connectedServices: { v: 2, bindingsByServiceId: {} },
                organizationPlacement: { sectionId: 'leads', tagIds: ['inbound'] },
                machineSetupPlanInput: { homeId, machineId: f.machine.id, sources: [{ kind: 'direct', setup: {} }] },
            });
            const projected = projectSessionSpawnNewApiRequest(canonical);
            const envelope = { v: 1 as const, requestId: randomUUID(), ...projected };
            const mint = (envelope: unknown, token = f.pat.token) => f.app.inject({ method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new'),
                headers: { authorization: `Bearer ${token}` },
                payload: { v: 1, machineId: f.machine.id, envelope } });
            const response = await mint(envelope);
            expect(response.statusCode, response.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(response.json());
            expect(authorization.binding).toMatchObject({ accountId: f.account.id, credentialId: f.pat.tokenId,
                actionId: 'session.spawn_new', machineId: f.machine.id, target: projected.target,
                admittedMachineRole: 'manage', requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(ExternalActionRequestEnvelopeSchema.parse(envelope)) });
            expect(await auth.verifyExternalActionExecutionAuthorization(authorization.token)).toEqual(authorization.binding);
            expect(authorization.binding).toMatchObject({ grant: f.pat.grant });
            const creationGrant = ApiTokenGrantV1Schema.parse({ ...f.pat.grant, create: {
                machineId: f.machine.id, agentTargetKey: 'agent:happier.agent.codex/codex', directory: 'managed',
                placement: admitSessionSpawnNewActionInputV2(canonical).organizationPlacement, connectedServices: canonical.connectedServices,
            } });
            const constrained = await auth.createApiToken({ accountId: f.account.id, tokenId: randomUUID(),
                label: await preparePlainAccountApiTokenLabel(f.account.id, 'Public spawn creation ceiling'), grant: creationGrant,
                authenticationEvidence: [{ kind: 'home_method', methodId: 'email_password' }] });
            const publicConstrained = await mint({ ...envelope, requestId: randomUUID() }, constrained.token);
            expect(publicConstrained.statusCode, publicConstrained.body).toBe(200);
            expect(ExternalActionExecutionAuthorizationV1Schema.parse(publicConstrained.json()).binding)
                .toMatchObject({ credentialId: constrained.tokenId, grant: creationGrant });
            const internal = await mint({ ...envelope, requestId: randomUUID(), input: canonical }, constrained.token);
            expect(internal.statusCode, internal.body).toBe(200);
            expect(ExternalActionExecutionAuthorizationV1Schema.parse(internal.json()).binding)
                .toMatchObject({ credentialId: constrained.tokenId, grant: creationGrant });
            const changedPlacement = await mint({ ...envelope, requestId: randomUUID(), input: {
                ...projected.input, organizationPlacement: { sectionId: 'other', tagIds: ['inbound'] },
            } }, constrained.token);
            expect(changedPlacement.statusCode, changedPlacement.body).toBe(403);
            expect(changedPlacement.json()).toMatchObject({ error: 'credential_scope_denied' });
            const mismatchedTarget = await mint({ ...envelope, target: { kind: 'machine', machineId: randomUUID() } });
            expect(mismatchedTarget.statusCode, mismatchedTarget.body).toBe(400);
            expect(mismatchedTarget.json()).toMatchObject({ code: 'invalid_envelope' });
            const malformed = await mint({ ...envelope, input: { ...projected.input, requesterAccountId: 'another-account' } });
            expect(malformed.statusCode, malformed.body).toBe(409);
            expect(malformed.json()).toMatchObject({ code: 'target_unavailable' });
        } finally { await f.app.close(); }
    });

    it('binds the signed first-input identity only to a Start by the present person', async () => {
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, undefined, { allowedActionIds: ['session.spawn_new'] });
        try {
            const terminalToken = await auth.createToken(f.account.id, undefined,
                { signIn: 'new', kind: 'terminal', authority: 'account_automation' });
            const terminalSignInId = (await auth.verifyToken(terminalToken))?.signIn?.id;
            if (!terminalSignInId) throw new Error('Expected the signed terminal installation');
            await db.machine.update({ where: { id: f.machine.id }, data: { signInId: terminalSignInId } });

            const homeId = await getOrCreateServerIdentityId();
            const creationKey = SessionCreationKeyV1Schema.parse(randomUUID());
            const target = { kind: 'machine', machineId: f.machine.id };
            const input = {
                creationKey,
                executionTarget: { serverId: homeId, machineId: f.machine.id },
                directory: { kind: 'path', path: '/repo' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                initialInput: { text: 'Start the first turn' },
            };
            const mint = async (label: string, token: string, extra: {
                authorityCeiling?: 'account_automation';
                pluginInvocation?: ExternalActionRequestEnvelopeV1['pluginInvocation'];
                callerSessionId?: string;
            } = {}) => {
                const requestId = randomUUID();
                const envelope = ExternalActionRequestEnvelopeSchema.parse({ v: 1, requestId, target, input,
                    ...(extra.pluginInvocation ? { pluginInvocation: extra.pluginInvocation } : {}) });
                const installedSource = extra.callerSessionId ? (() => {
                    const installationId = f.machine.installationId;
                    if (!installationId) throw new Error('Expected the Agent caller installation');
                    const sessionActionSource = { machineId: f.machine.id, installationId };
                    const sessionActionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1, requestId, sourceTurnId: randomUUID(),
                        callerPermissionMode: 'default', caller: { kind: 'session', sessionId: extra.callerSessionId, starterDepth: 0, turnDepth: 0 } });
                    const installationProof = signMachineInstallationProof({ privateKey: f.keyPair.secretKey,
                        payload: { version: 1, accountId: f.account.id, ...sessionActionSource,
                            externalActionOrigin: { homeId, actionId: 'session.spawn_new', requestId,
                                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin: sessionActionOrigin } } });
                    return { installationProof, sessionActionOrigin, sessionActionSource };
                })() : undefined;
                const response = await f.app.inject({ method: 'POST',
                    url: bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new'),
                    headers: { authorization: `Bearer ${token}`,
                        ...(extra.authorityCeiling ? { [AUTHORITY_CEILING_HEADER_V1]: extra.authorityCeiling } : {}) },
                    payload: { v: 1, machineId: f.machine.id, envelope, ...installedSource } });
                expect(response.statusCode, label).toBe(200);
                const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(response.json());
                return auth.verifyExternalActionExecutionAuthorization(authorization.token);
            };
            const expected = deriveSessionCreationTagV1({ callerCreationNamespace: 'user', creationKey });
            const response = await mint('original Account', f.presentUserToken);
            expect(response).toMatchObject({ accountId: f.account.id, target, verifiedPresentSessionSpawnCreationTag: expected });
            const pat = await mint('PAT', f.pat.token);
            expect(pat).toMatchObject({ credentialId: f.pat.tokenId });
            expect(pat).not.toHaveProperty('verifiedPresentSessionSpawnCreationTag');
            const automation = await mint('Account with automation ceiling', f.presentUserToken, { authorityCeiling: 'account_automation' });
            expect(automation).toMatchObject({ authentication: { kind: 'account' } });
            expect(automation).not.toHaveProperty('verifiedPresentSessionSpawnCreationTag');
            const terminal = await mint('enrolled terminal', terminalToken, { authorityCeiling: 'account_automation' });
            expect(terminal).toMatchObject({ authentication: { kind: 'terminal' } });
            expect(terminal).not.toHaveProperty('verifiedPresentSessionSpawnCreationTag');
            // The person's own CLI login, without an agent's automation ceiling, is the present person.
            const person = await mint('signed-in terminal', terminalToken);
            expect(person).toMatchObject({ authentication: { kind: 'terminal' }, verifiedPresentSessionSpawnCreationTag: expected });
            const plugin = await mint('plugin contributor', f.presentUserToken, { pluginInvocation: {
                kind: 'clientPluginAction', clientActionBinding: { pluginId: 'happier.fixture', contributionLocalId: 'start', occurrenceId: randomUUID() },
            } });
            expect(plugin).toMatchObject({ authentication: { kind: 'account' } });
            expect(plugin).not.toHaveProperty('verifiedPresentSessionSpawnCreationTag');
            const caller = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
            await db.accessKey.create({ data: { accountId: f.account.id, machineId: f.machine.id, sessionId: caller.id, data: 'test-source' } });
            const agent = await mint('installed Session', f.presentUserToken, { callerSessionId: caller.id });
            expect(agent).toMatchObject({ sessionActionOrigin: { caller: { sessionId: caller.id } } });
            expect(agent).not.toHaveProperty('verifiedPresentSessionSpawnCreationTag');
        } finally { await f.app.close(); }
    });

    // 802b527fbc4 made executionTarget optional in the Action schema, which routed
    // public input with an omitted destination past the API binding owner. The
    // destination is the signed root's own Machine target; Machine admission still decides.
    it('binds an omitted spawn destination to the signed Machine target and refuses other Accounts and unbound roots', async () => {
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, undefined, { allowedActionIds: ['session.spawn_new'] });
        try {
            const input = { creationKey: randomUUID(), directory: { kind: 'managed' }, memoryEnabled: false,
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                connectedServices: { v: 2, bindingsByServiceId: {} } };
            const target = { kind: 'machine' as const, machineId: f.machine.id };
            const mint = (envelope: unknown, token = f.pat.token) => f.app.inject({ method: 'POST',
                url: bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new'),
                headers: { authorization: `Bearer ${token}` }, payload: { v: 1, machineId: f.machine.id, envelope } });
            const envelope = { v: 1 as const, requestId: randomUUID(), target, input };
            const admitted = await mint(envelope);
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(ExternalActionExecutionAuthorizationV1Schema.parse(admitted.json()).binding).toMatchObject({
                accountId: f.account.id, actionId: 'session.spawn_new', machineId: f.machine.id, target });
            const foreign = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
            const foreignToken = await auth.createToken(foreign.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const foreignMint = await mint({ ...envelope, requestId: randomUUID() }, foreignToken);
            expect(foreignMint.statusCode, foreignMint.body).not.toBe(200);
            expect(foreignMint.json()).not.toHaveProperty('token');
            const { target: _target, ...unbound } = envelope;
            const unboundMint = await mint({ ...unbound, requestId: randomUUID() });
            expect(unboundMint.statusCode, unboundMint.body).not.toBe(200);
            expect(unboundMint.json()).not.toHaveProperty('token');
        } finally { await f.app.close(); }
    });

    it.each<{ credential: string; presentUser: boolean; allowedSetupActions?: readonly ActionId[] }>([
        { credential: 'Account', presentUser: true },
        { credential: 'unrestricted PAT', presentUser: false },
        { credential: 'spawn-only PAT', presentUser: false, allowedSetupActions: [] },
        { credential: 'spawn and Plan PAT', presentUser: false, allowedSetupActions: [SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.plan.action] },
        { credential: 'spawn and Apply PAT', presentUser: false, allowedSetupActions: [SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.apply.action] },
    ])('spends signed Manage spawn admission only within the credential ceiling ($credential)', async ({ presentUser, allowedSetupActions }) => {
        const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, custodian.id, { machineReads: true,
            ...(allowedSetupActions === undefined ? {} : { allowedActionIds: ['session.spawn_new', ...allowedSetupActions] }),
            dispatch: async request => ({
                kind: 'response', prepared: prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId: request.actionId, requestId: request.envelope.requestId,
                    execution: { ok: true, result: { type: 'success', sessionId: 'admitted-session' } },
                }),
            }),
        });
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    requesterExecutionIsolation: { protocolVersions: [1] } }) } });
            const homeId = await getOrCreateServerIdentityId();
            const target = { kind: 'machine' as const, machineId: f.machine.id };
            const sources = [{ kind: 'direct' as const, setup: {} }];
            const plan = { homeId, machineId: f.machine.id, sources };
            const envelope = { v: 1 as const, requestId: randomUUID(), target, input: {
                executionTarget: { serverId: homeId, machineId: f.machine.id }, directory: { kind: 'path', path: '/workspace' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } }, machineSetupPlanInput: plan } };
            const principal = (await auth.verifyToken(f.pat.token))?.apiTokenPrincipal;
            if (!principal) throw new Error('Expected the real API credential');
            if (allowedSetupActions !== undefined) {
                expect(principal.grant.actions).toEqual({ families: [], ids: ['session.spawn_new', ...allowedSetupActions] });
            }
            const mint = (admittedMachineRole: 'use' | 'manage') => auth.mintExternalActionExecutionAuthorization({
                accountId: f.account.id, principalId: principal.principalId,
                credentialId: principal.credentialId, grant: principal.grant,
                serverIdentityId: homeId, actionId: 'session.spawn_new', machineId: f.machine.id, target,
                requestId: envelope.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                admittedMachineRole });
            const authorization = await f.mint('session.spawn_new', envelope.input, presentUser);
            expect(authorization.binding.admittedMachineRole).toBe('manage');
            expect(await auth.verifyExternalActionExecutionAuthorization(authorization.token)).toEqual(authorization.binding);
            if (presentUser) {
                await db.machine.update({ where: { id: f.machine.id }, data: { operationProtocolCapabilities:
                    MachineOperationProtocolCapabilitiesV1Schema.parse({ requesterExecutionIsolation: { protocolVersions: [1] },
                        externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
                const actionId = 'session.spawn_new';
                const headers = { authorization: `Bearer ${f.presentUserToken}` };
                const payload = { v: 1, machineId: f.machine.id, envelope };
                const minted = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                    headers, payload });
                expect(minted.statusCode).toBe(200);
                const signedRelay = { ...payload, executionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse(minted.json()) };
                const relay = (request: typeof envelope) => f.app.inject({
                    method: 'POST', url: EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1 + actionId, headers,
                    payload: { ...signedRelay, envelope: request },
                });
                const tampered = await relay({ ...envelope, input: { ...envelope.input, directory: { kind: 'path', path: '/tampered' } } });
                expect(tampered.statusCode).toBe(403);
                expect(tampered.json()).toMatchObject({ error: 'credential_scope_denied', authorizationRefusal: 'proof_shape' });
                // Dispatch starts wake and delivery, so an unchanged count proves both were refused.
                expect(f.dispatchPrincipals).toHaveLength(0);
                const exact = await relay(envelope);
                expect(exact.statusCode, exact.body).toBe(200);
                expect(exact.json()).toMatchObject({ execution: { ok: true, result: { sessionId: 'admitted-session' } } });
                expect(f.dispatchPrincipals).toHaveLength(1);
                const principal = await verifyCurrentExternalActionPrincipal(authorization.binding);
                if (!principal) throw new Error('Expected signed Account requester');
                let capturedAuthorization: ReturnType<typeof ExternalActionExecutionAuthorizationV1Schema.parse> | undefined;
                let admittedMachine: Parameters<ReturnType<typeof createExternalActionDaemonDispatcher>>[0]['admittedMachine'];
                let admittedDaemonReachable = false;
                const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
                    if (!request.callParams || typeof request.callParams !== 'object') throw new Error('Expected daemon request');
                    capturedAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse(Reflect.get(request.callParams, 'executionAuthorization'));
                    admittedMachine = request.machineAdmission;
                    expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
                        machineId: f.machine.id, principal: { kind: 'account', accountId: f.account.id } }))).toMatchObject({ kind: 'removed' });
                    const target = { id: 'admitted-daemon', data: { clientType: 'machine-scoped', userId: custodian.id,
                        machineId: f.machine.id, verifiedMachineInstallationId: f.machine.installationId, accountStoredContentCompatibility },
                        timeout: () => ({ emitWithAck: async () => { admittedDaemonReachable = true; return {}; } }) };
                    let selectedTarget = target;
                    const io = createSocketRoomDiscoveryHarness(async room => room === selectedTarget.id
                        || room === `rpc:${custodian.id}:${request.method}` ? [selectedTarget] : []);
                    expect(await forwardRpcCall({ ...request, io })).toMatchObject({ ok: true });
                    admittedDaemonReachable = false;
                    selectedTarget = { ...target, data: { ...target.data, machineId: randomUUID() } };
                    expect(await forwardRpcCall({ ...request, io })).toMatchObject({ ok: false });
                    expect(admittedDaemonReachable).toBe(false);
                    selectedTarget = { ...target, data: { ...target.data, verifiedMachineInstallationId: randomUUID() } };
                    expect(await forwardRpcCall({ ...request, io })).toMatchObject({ ok: false });
                    expect(admittedDaemonReachable).toBe(false);
                    selectedTarget = target;
                    expect(await forwardRpcCall({ ...request, io })).toMatchObject({ ok: true });
                    return { ok: false, error: 'Boundary observation complete' };
                } });
                await dispatch({ actionId: 'session.spawn_new', principal, envelope });
                expect(capturedAuthorization?.binding.admittedMachineRole).toBe('manage');
                expect(admittedDaemonReachable).toBe(true);
                if (!capturedAuthorization || !admittedMachine) throw new Error('Expected outgoing signed root and Machine admission');
                // The admitted root delivers only to its own Machine: redirecting it to another target is refused.
                const elsewhere = { kind: 'machine' as const, machineId: randomUUID() };
                expect(await dispatch({ actionId: 'session.spawn_new', principal, executionAuthorization: capturedAuthorization, admittedMachine,
                    envelope: { ...envelope, target: elsewhere, input: { ...envelope.input,
                        executionTarget: { serverId: homeId, machineId: elsewhere.machineId } } } }))
                    .toMatchObject({ kind: 'placement_error' });
            } else {
                expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
                    machineId: f.machine.id, principal: { kind: 'account', accountId: f.account.id } }))).toMatchObject({ kind: 'removed' });
            }
            const fresh = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new'),
                headers: { authorization: `Bearer ${presentUser ? f.presentUserToken : f.pat.token}` },
                payload: { v: 1, machineId: f.machine.id, envelope: { ...envelope, requestId: randomUUID() } } });
            expect(fresh.statusCode).not.toBe(200);
            const resolve = { homeId, machineId: f.machine.id, sources };
            const report = { homeId, machineId: f.machine.id, managedId: randomUUID(), presetId: randomUUID(), presetRevision: 1,
                state: 'running' as const, operation: { operationId: randomUUID() } };
            for (const { action: effectActionId, role } of Object.values(SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1)) {
                const reviewedChild = { actionId: effectActionId, role,
                    inputDigest: computeActionInputApprovalDigestV1(effectActionId, effectActionId === SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.plan.action ? { ...plan, mode: 'effects' }
                        : { homeId, machineId: f.machine.id, sources, recipePlans: [] }) };
                const request = { method: 'POST', path: '/v1/machines/setup/resolve', body: resolve, reviewedChild };
                const verified = await f.verify(authorization, request, effectActionId);
                const headers = { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
                    [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, installationId: f.machine.installationId!, requestId: authorization.binding.requestId,
                        target, effectActionId, method: request.method, path: request.path, body: resolve, reviewedChild,
                        privateKey: f.keyPair.secretKey }) };
                const response = await f.app.inject({ method: 'POST', url: request.path, payload: resolve, headers });
                const allowedEffect = allowedSetupActions === undefined || allowedSetupActions.includes(effectActionId);
                expect(response.statusCode, response.body).toBe(allowedEffect ? 200 : 401);
                if (!allowedEffect) {
                    expect(response.json()).toMatchObject({ error: 'invalid_token' });
                    expect(verified).toBeNull();
                    continue;
                }
                expect(verified).toMatchObject({
                    binding: { actionId: 'session.spawn_new', admittedMachineRole: 'manage' },
                    effectActionId, reviewedChildAdmission: reviewedChild });
                expect(response.json()).toEqual({ sources });
                const unsigned = await f.app.inject({ method: 'POST', url: request.path, payload: resolve,
                    headers: { ...headers, [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: 'A'.repeat(4412) } });
                expect(unsigned.statusCode).toBe(401);
                expect(unsigned.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'machine_signature' });
                // The generic reviewed-child owner binds the signed child action; role labels are descriptive.
                for (const changedRole of ['unreviewed', effectActionId === SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.plan.action
                    ? SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.apply.role : SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.plan.role]) {
                    const child = { ...reviewedChild, role: changedRole };
                    await expect(f.verify(authorization, { ...request, reviewedChild: child }, effectActionId))
                        .resolves.toMatchObject({ effectActionId, reviewedChildAdmission: child });
                    const tampered = await f.app.inject({ method: 'POST', url: request.path, payload: resolve,
                        headers: { ...headers, [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(child) } });
                    expect(tampered.statusCode).toBe(401);
                    expect(tampered.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'machine_signature' });
                }
                for (const changed of [
                    { ...request, reviewedChild: undefined },
                    { ...request, reviewedChild: { ...reviewedChild, actionId: effectActionId === SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.plan.action
                        ? SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.apply.action : SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.plan.action } },
                    { ...request, body: { ...resolve, machineId: randomUUID() } },
                    { ...request, body: { ...resolve, homeId: randomUUID() } },
                    { ...request, path: '/v1/machines/managed/controller/context' },
                ]) await expect(f.verify(authorization, changed, effectActionId)).resolves.toBeNull();
                await expect(f.verify(await mint('use'), request, effectActionId)).resolves.toBeNull();
                for (const path of ['/v1/account/encryption/currentness', `/v1/machines/${f.machine.id}`]) {
                    await expect(f.verify(authorization, { method: 'GET', path, reviewedChild }, effectActionId)).resolves.not.toBeNull();
                }
                await expect(f.verify(authorization, { method: 'GET', path: '/v1/machines', reviewedChild }, effectActionId)).resolves.toBeNull();
                await expect(f.verify(authorization, { method: 'GET', path: `/v1/machines/${randomUUID()}`, reviewedChild }, effectActionId)).resolves.toBeNull();
                const verifiedReport = await f.verify(authorization, { method: 'POST', path: '/v1/machines/setup/report',
                    body: report, reviewedChild }, effectActionId);
                expect(verifiedReport !== null).toBe(effectActionId === SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.apply.action);
            }
        } finally { await f.app.close(); }
    });

    it('refuses Use spawn with setup at admission and explains the Manage remedy', async () => {
        const custodian = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, custodian.id);
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
            expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
                machineId: f.machine.id, principal: { kind: 'account', accountId: f.account.id }, level: 'view' })))
                .toMatchObject({ kind: 'saved' });
            const homeId = await getOrCreateServerIdentityId();
            const input = { executionTarget: { serverId: homeId, machineId: f.machine.id },
                directory: { kind: 'path', path: '/workspace' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } };
            const ordinary = await f.mint('session.spawn_new', input, true);
            expect(ordinary.binding.admittedMachineRole).toBe('use');
            const response = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new'),
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: { v: 1, machineId: f.machine.id,
                    envelope: { v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: f.machine.id },
                        input: { ...input, machineSetupPlanInput: { homeId, machineId: f.machine.id,
                            sources: [{ kind: 'direct', setup: {} }] } } } } });
            expect(response.statusCode).toBe(409);
            expect(response.json()).toMatchObject({ error: 'invalid_request', code: 'target_unavailable', diagnostic: {
                reason: 'machine_setup_requires_manage', requiredFact: 'machine_manage_role', remedy: 'request_machine_manage_access' } });
            const principal = await verifyCurrentExternalActionPrincipal(ordinary.binding);
            if (!principal) throw new Error('Expected ordinary signed Account principal');
            expect(await resolveExternalActionExecutionMachineAdmissionInTx(db, { actorAccountId: f.account.id, machineId: f.machine.id,
                actionId: 'session.spawn_new', callerAuthority: principal.authority, envelope: { v: 1, requestId: randomUUID(),
                    target: { kind: 'machine', machineId: f.machine.id }, input: { ...input, machineSetupPlanInput: { homeId, machineId: f.machine.id,
                        sources: [{ kind: 'direct', setup: {} }] } } } }))
                .toMatchObject({ kind: 'denied', diagnostic: { reason: 'machine_setup_requires_manage' } });
            const dispatch = createExternalActionDaemonDispatcher({ io: new Server(),
                forwardRpc: async () => { throw new Error('Use setup reached the daemon transport'); } });
            expect(await dispatch({ actionId: 'session.spawn_new', principal, envelope: { v: 1, requestId: randomUUID(),
                target: { kind: 'machine', machineId: f.machine.id }, input: { ...input,
                    machineSetupPlanInput: { homeId, machineId: f.machine.id, sources: [{ kind: 'direct', setup: {} }] } } } }))
                .toMatchObject({ kind: 'placement_error', code: 'target_unavailable', machineAvailabilityDiagnostic: {
                    reason: 'machine_setup_requires_manage', requiredFact: 'machine_manage_role', remedy: 'request_machine_manage_access' } });
        } finally { await f.app.close(); }
    });

    it.each(['spawn setup', 'declared Agent', 'catalog App'] as const)('retains admitted Manage for an installed Run %s without lending the grant', async kind => {
        const sharedCustodian = kind === 'catalog App' ? undefined
            : await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, sharedCustodian?.id);
        const custodian = sharedCustodian ?? f.account;
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
            const homeId = await getOrCreateServerIdentityId();
            const target = { kind: 'machine' as const, machineId: f.machine.id };
            const sources = [{ kind: 'direct' as const, setup: {} }];
            const agentAction = SESSION_AGENT_READINESS_CHILDREN_V1.acquire.action;
            const install = { machineId: f.machine.id, agentId: 'codex', intent: 'install',
                waitForTerminal: true, consent: { vendorRecipe: true } };
            const setupTarget = { homeId, machineId: f.machine.id, desiredRevision: 0, sources, recipePlans: [] };
            const appAction = 'deployments.templates.instantiate' as const;
            const templateRef = { sourceId: 'apps', itemId: 'redis', version: '1',
                ref: { kind: 'content' as const, digest: `sha256:${'c'.repeat(64)}` } };
            const app = { serverId: homeId, machineId: f.machine.id, mode: 'apply' as const, templateRef, bindings: [],
                newProject: { name: 'Redis', requestKey: randomUUID(), owner: { kind: 'account' as const, accountId: f.account.id } },
                environment: { kind: 'create' as const, name: 'Redis', requestKey: randomUUID(), protection: 'nonProduction' as const,
                    purpose: 'standard' as const, deployerMode: 'managers' as const, controllerMachineId: f.machine.id },
                target: { kind: 'new' as const, installationId: f.machine.installationId! },
                destination: { kind: 'stored' as const }, deploy: { requestKey: randomUUID() } };
            const parent = kind === 'catalog App'
                ? await f.mint(MACHINE_SETUP_APPLY_ACTION_ID_V1, { homeId, machineId: f.machine.id, targets: [{ ...setupTarget,
                    sources: [{ kind: 'direct', setup: { items: [{ kind: 'app', definition: { name: 'Redis',
                        project: { kind: 'create' }, definition: { from: 'catalogApp', templateRef }, bindings: [] } }] } }],
                    appChildren: [{ sourceIndex: 0, itemIndex: 0, actionId: appAction, input: app }] }] }, true)
                : kind === 'declared Agent'
                ? await f.mint(MACHINE_SETUP_APPLY_ACTION_ID_V1, { homeId, machineId: f.machine.id, targets: [{ ...setupTarget,
                    sources: [{ kind: 'direct', setup: { items: [{ kind: 'agent', agentId: 'codex' }] } }],
                    appChildren: [{ sourceIndex: 0, itemIndex: 0, actionId: agentAction, input: install }] }] }, true)
                : await f.mint('session.spawn_new', { executionTarget: { serverId: homeId, machineId: f.machine.id },
                    directory: { kind: 'path', path: '/workspace' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    machineSetupPlanInput: { homeId, machineId: f.machine.id, sources } }, true);
            expect(parent.binding).toMatchObject({ accountId: f.account.id, custodianAccountId: custodian.id, admittedMachineRole: 'manage' });
            const actionId = kind === 'catalog App' ? appAction : kind === 'declared Agent' ? agentAction : MACHINE_SETUP_APPLY_ACTION_ID_V1;
            const reviewedChild = kind === 'catalog App' ? undefined : kind === 'declared Agent'
                ? { actionId, role: 'machine_setup_app', inputDigest: computeActionInputApprovalDigestV1(actionId, install) }
                : { actionId, role: SESSION_SPAWN_MACHINE_SETUP_CHILDREN_V1.apply.role,
                    inputDigest: computeActionInputApprovalDigestV1(actionId, { homeId, machineId: f.machine.id, sources, recipePlans: [] }) };
            const runId = deriveMachineSetupCombinedRunIdV1({ homeId, accountId: f.account.id,
                requestId: parent.binding.requestId, ...(kind === 'spawn setup' ? { reviewedChild } : {}) });
            const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
                definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
                    document: { text: 'Review', references: [], attachments: [] }, result: { kind: 'text' } }] },
                context: { source: { kind: 'inline' }, inputs: {}, machineId: f.machine.id, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId: f.machine.id, directory: '/workspace', checkoutRootPath: '/workspace' } },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
            });
            const accountCurrentness = await fetchAutomationAccountCurrentnessWitnessTx(db, f.account.id);
            if (!accountCurrentness) throw new Error('Expected Account currentness');
            await admitWorkflowRun({ accountId: f.account.id, machineId: f.machine.id, runId, accountCurrentness,
                origin: { kind: 'direct' }, acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                    mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: f.account.id, runId }, acceptedSnapshot: snapshot })) });
            expect((await claimAutomationRun({ accountId: f.account.id, machineId: f.machine.id,
                leaseDurationMs: 30_000, scope: 'workflow', claimRequest: { machineInstallationId: f.machine.installationId!,
                    nonce: randomUUID(), expiresAt: new Date(Date.now() + 30_000) } })).run?.id).toBe(runId);
            const admittedMachine = await inTx(tx => readActiveMachineAdmissionInTx(tx, { actorAccountId: f.account.id, machineId: f.machine.id }));
            if (!admittedMachine) throw new Error('Expected admitted Workflow Machine');
            if (sharedCustodian) expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
                machineId: f.machine.id, principal: { kind: 'account', accountId: f.account.id } }))).toMatchObject({ kind: 'removed' });
            const requestId = `${runId}/${randomUUID()}/0`;
            const envelope = { v: 1 as const, requestId, target, input: kind === 'declared Agent' ? install
                : kind === 'catalog App' ? app : { homeId, machineId: f.machine.id, targets: [setupTarget] } };
            const workflowActionOrigin = { runId, requestId, ...(reviewedChild ? { reviewedChild } : {}) };
            const buildRequest = (accountId: string, origin = workflowActionOrigin, installationId = f.machine.installationId!,
                leafEnvelope = envelope) => ({ v: 1, machineId: f.machine.id, envelope: leafEnvelope,
                executionAuthorization: parent, workflowActionOrigin: origin,
                installationProof: signMachineInstallationProof({ privateKey: f.keyPair.secretKey,
                    payload: { version: 1, accountId, machineId: f.machine.id, installationId,
                        externalActionOrigin: { homeId, actionId, requestId,
                            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(leafEnvelope), origin } } }) });
            const path = bindExternalActionExecutionAuthorizationHttpPathV1(actionId);
            const foreign = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
            const foreignToken = await auth.createToken(foreign.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
            const refused = await f.app.inject({ method: 'POST', url: path, headers: { authorization: `Bearer ${foreignToken}` },
                payload: buildRequest(foreign.id) });
            expect(refused.statusCode).toBe(403);
            const invalidProof = await f.app.inject({ method: 'POST', url: path,
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: { ...buildRequest(f.account.id),
                    installationProof: { ...buildRequest(f.account.id).installationProof, signature: 'A'.repeat(4412) } } });
            expect(invalidProof.statusCode).not.toBe(200);
            for (const payload of [
                buildRequest(f.account.id, { ...workflowActionOrigin, runId: randomUUID() }),
                buildRequest(f.account.id, workflowActionOrigin, randomUUID()),
                buildRequest(f.account.id, workflowActionOrigin, f.machine.installationId!,
                    { ...envelope, target: { kind: 'machine', machineId: randomUUID() } }),
                { ...buildRequest(f.account.id), executionAuthorization: { ...parent,
                    binding: { ...parent.binding, admittedMachineRole: 'use' } } },
            ]) {
                const refused = await f.app.inject({ method: 'POST', url: path,
                    headers: { authorization: `Bearer ${f.presentUserToken}` }, payload });
                expect(refused.statusCode, refused.body).toBe(403);
            }
            if (kind === 'declared Agent' && reviewedChild) {
                const unreviewed = { ...install, agentId: 'pi' };
                const origin = { ...workflowActionOrigin, reviewedChild: { ...reviewedChild,
                    inputDigest: computeActionInputApprovalDigestV1(agentAction, unreviewed) } };
                const response = await f.app.inject({ method: 'POST', url: path,
                    headers: { authorization: `Bearer ${f.presentUserToken}` },
                    payload: buildRequest(f.account.id, origin, f.machine.installationId!, { ...envelope, input: unreviewed }) });
                expect(response.statusCode).toBe(403);
            }
            if (kind === 'catalog App') {
                const changedApp = { ...app, newProject: { ...app.newProject, requestKey: randomUUID() } };
                const response = await f.app.inject({ method: 'POST', url: path,
                    headers: { authorization: `Bearer ${f.presentUserToken}` },
                    payload: buildRequest(f.account.id, workflowActionOrigin, f.machine.installationId!, { ...envelope, input: changedApp }) });
                expect(response.statusCode).toBe(403);
            }
            const response = await f.app.inject({ method: 'POST', url: path,
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: buildRequest(f.account.id) });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ binding: { accountId: f.account.id, custodianAccountId: custodian.id,
                machineId: f.machine.id, admittedMachineRole: 'manage', workflowActionOrigin } });
            const leaf = ExternalActionExecutionAuthorizationV1Schema.parse(response.json());
            if (kind === 'catalog App') {
                const allocatedTargetRead = { method: 'POST', path: managedMachineActionEndpointPathV1(MANAGED_LIST_ACTION_ID_V1),
                    body: { homeId, enrolledMachineId: f.machine.id } };
                expect(await f.verify(parent, allocatedTargetRead, MANAGED_LIST_ACTION_ID_V1)).toBeNull();
                expect(await f.verify(leaf, allocatedTargetRead, MANAGED_LIST_ACTION_ID_V1))
                    .toMatchObject({ deploymentTargetRetentionAdmission: { kind: 'preparation-read' } });
            }
            if (kind === 'declared Agent') {
                await f.app.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                    headers: { authorization: `Bearer ${f.presentUserToken}` },
                    payload: { v: 1, machineId: f.machine.id, envelope, executionAuthorization: leaf } });
                expect(f.dispatchPrincipals).toContainEqual(expect.objectContaining({ accountId: f.account.id, workflowActionOrigin }));
            }
            const principal = await verifyCurrentExternalActionPrincipal(leaf.binding);
            const workflowAdmission = await verifyWorkflowExternalActionRequesterAuthorization({ authorization: parent,
                actionId, origin: workflowActionOrigin, publisherAccountId: f.account.id, publisherCustodianAccountId: custodian.id,
                publisherMachineId: f.machine.id, publisherInstallationId: f.machine.installationId!, target,
                // The route spends the child's exact Setup operands against the parent scope (72105c7511a).
                preparationAdmission: projectExternalActionDeploymentPreparationEnvelopeAdmissionV1({ actionId, envelope }) });
            if (!principal || !workflowAdmission) throw new Error('Expected verified retained Workflow requester');
            let guardedTarget = false;
            const dispatch = createExternalActionDaemonDispatcher({ io: new Server(), forwardRpc: async request => {
                const target = { id: 'admitted-daemon', data: { clientType: 'machine-scoped', userId: custodian.id,
                    machineId: f.machine.id, verifiedMachineInstallationId: f.machine.installationId, accountStoredContentCompatibility },
                    timeout: () => ({ emitWithAck: async () => { guardedTarget = true; return {}; } }) };
                const io = createSocketRoomDiscoveryHarness(async room => room === target.id
                    || room === `rpc:${custodian.id}:${request.method}` ? [target] : []);
                expect(await forwardRpcCall({ ...request, io })).toMatchObject({ ok: true });
                return { ok: false, error: 'Boundary observation complete' };
            } });
            await dispatch({ actionId, principal, envelope, executionAuthorization: leaf, admittedMachine, workflowAdmission });
            expect(guardedTarget).toBe(true);
            await db.automationRun.update({ where: { id: runId }, data: { state: 'cancelled' } });
            const completed = await f.app.inject({ method: 'POST', url: path,
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: buildRequest(f.account.id) });
            expect(completed.statusCode).toBe(403);
            expect(await db.machine.findUniqueOrThrow({ where: { id: f.machine.id }, select: { accountId: true } }))
                .toEqual({ accountId: custodian.id });
        } finally { await f.app.close(); }
    });

    it('reads only the active Session-bound creation context through its original spawn admission', async () => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, custodian.id,
            { machineReads: true, allowedActionIds: ['session.spawn_new'] });
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true,
                operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities:
                    MachineOperationProtocolCapabilitiesV1Schema.parse({ requesterExecutionIsolation: { protocolVersions: [1] } }) } });
            const homeId = await getOrCreateServerIdentityId();
            const controller = { machineId: f.machine.id, installationId: f.machine.installationId! };
            const createRow = () => db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
                controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
                admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: f.account.id, acquisitionMode: 'resource-bound' },
                launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Session guest', choices: {} },
                resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
                allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
            const row = await createRow();
            const otherRow = await createRow();
            const session = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(), metadata: '{}',
                encryptionMode: 'plain', managedCreationId: row.id } });
            const authorization = await f.mint('session.spawn_new', {
                executionTarget: { serverId: homeId, machineId: f.machine.id }, directory: { kind: 'managed' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            });
            const path = '/v1/machines/managed/controller/context';
            const input = { homeId, managedId: row.id, sessionId: session.id, expectedIntentRevision: 0, controller };
            type ContextInput = Omit<typeof input, 'sessionId'> & Partial<Pick<typeof input, 'sessionId'>>;
            const context = (body: ContextInput = input) => f.app.inject({ method: 'POST', url: path, payload: body,
                headers: { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'session.spawn_new',
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, installationId: controller.installationId,
                        requestId: authorization.binding.requestId, target: authorization.binding.target,
                        effectActionId: 'session.spawn_new', method: 'POST', path, body, privateKey: f.keyPair.secretKey }) } });
            // The admitted spawn continues after access changes; this read is not another admission.
            expect(await inTx(tx => removeMachineAccessGrantInTx(tx, { actorAccountId: custodian.id,
                machineId: f.machine.id, principal: { kind: 'account', accountId: f.account.id } })))
                .toMatchObject({ kind: 'removed' });
            const response = await context();
            expect(response.statusCode, response.body).toBe(200);
            expect(authorization.binding.requestId).not.toBe(row.admittedActionRequestId);
            expect(response.json()).toMatchObject({ requestId: row.admittedActionRequestId, machine: { id: row.id } });
            const expectRefused = async (body: ContextInput = input) => {
                const response = await context(body);
                expect(response.statusCode, response.body).toBe(401);
                expect(response.json()).toMatchObject({ error: 'invalid_token', authorizationRefusal: 'managed_bound_session_setup' });
            };
            for (const body of [
                { ...input, managedId: otherRow.id },
                { ...input, sessionId: randomUUID() },
                { ...input, controller: { ...controller, machineId: randomUUID() } },
                { ...input, controller: { ...controller, installationId: randomUUID() } },
                { ...input, homeId: 'srv_another_home' },
                { homeId, managedId: row.id, expectedIntentRevision: 0, controller },
            ]) await expectRefused(body);
            const otherController = await db.machine.create({ data: { id: randomUUID(), accountId: custodian.id,
                installationId: randomUUID(), metadata: '{}' } });
            for (const data of [
                { controllerMachineId: otherController.id },
                { controllerInstallationId: otherController.installationId },
                { custodianAccountId: f.account.id },
                { homeId: 'srv_another_home' },
            ]) {
                await db.managedMachine.update({ where: { id: row.id }, data });
                await expectRefused();
                await db.managedMachine.update({ where: { id: row.id }, data: { homeId, custodianAccountId: custodian.id,
                    controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId } });
            }
            await db.session.update({ where: { id: session.id }, data: { accountId: custodian.id } });
            await expectRefused();
            await db.session.update({ where: { id: session.id }, data: { accountId: f.account.id, archivedAt: new Date() } });
            await expectRefused();
        } finally { await f.app.close(); }
    });

    it.each([false, true])('opens bound setup for a second Session in the retained workspace (enrolled=%s)', async enrolled => {
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, custodian.id,
            { machineReads: true, allowedActionIds: ['session.spawn_new'] });
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true,
                operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities:
                    MachineOperationProtocolCapabilitiesV1Schema.parse({ requesterExecutionIsolation: { protocolVersions: [1] } }) } });
            const homeId = await getOrCreateServerIdentityId();
            const controller = { machineId: f.machine.id, installationId: f.machine.installationId! };
            const guest = enrolled ? await db.machine.create({ data: { id: randomUUID(), accountId: f.account.id,
                installationId: randomUUID(), metadata: '{}' } }) : null;
            const createRow = (enrolledMachineId?: string) => db.managedMachine.create({ data: { homeId, custodianAccountId: custodian.id,
                controllerMachineId: controller.machineId, controllerInstallationId: controller.installationId,
                admittedActionRequestId: randomUUID(), admittedInput: { enrollmentAccountId: f.account.id,
                    ...(enrolledMachineId ? {} : { acquisitionMode: 'resource-bound' }) }, enrolledMachineId,
                launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Warm guest', choices: {} },
                resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: {} },
                allocation: 'bound', retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false } });
            const row = await createRow(guest?.id);
            const otherRow = await createRow();
            const birth = (managedCreation: { homeId: string; managedId: string; controller: typeof controller; inPlace?: true },
                { accountId = f.account.id, token = f.presentUserToken, signed = true, tag = randomUUID() } = {}) => {
                const payload = { tag, metadataLayoutVersion: 1, encryptionMode: 'plain',
                    sharedMetadata: { ciphertext: '{"v":1}' }, ownerMetadata: { t: 'plain', v: { v: 1 } },
                    dataEncryptionKey: null, managedCreation };
                const proof = signMachineInstallationProof({ privateKey: f.keyPair.secretKey,
                    payload: buildManagedSessionBirthProofPayloadV1({ accountId, ...controller, body: payload }) });
                return f.app.inject({ method: 'POST', url: '/v1/sessions', payload,
                    headers: { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4',
                        ...(signed ? { [MANAGED_SESSION_BIRTH_HEADER_V1]: JSON.stringify({ machineId: controller.machineId, proof }) } : {}) } });
            };
            const original = await birth({ homeId, managedId: row.id, controller });
            expect(original.statusCode, original.body).toBe(200);
            const inPlace = { homeId, managedId: row.id, controller, inPlace: true as const };
            const tag = randomUUID();
            const placed = await birth(inPlace, { tag });
            expect(placed.statusCode, placed.body).toBe(200);
            const sessionId: string = placed.json().session.id;
            expect(sessionId).not.toBe(original.json().session.id);
            expect(await db.session.findUnique({ where: { id: sessionId }, select: { managedCreationId: true } }))
                .toEqual({ managedCreationId: row.id });
            const rejoined = await birth(inPlace, { tag });
            expect(rejoined.statusCode, rejoined.body).toBe(200);
            expect(rejoined.json().session.id).toBe(sessionId);
            expect((await birth({ ...inPlace, managedId: otherRow.id }, { tag })).statusCode).toBe(403);
            expect((await birth(inPlace, { signed: false })).statusCode).toBe(403);
            const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
            const strangerToken = await auth.createToken(stranger.id, undefined,
                { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
            expect((await birth(inPlace, { accountId: stranger.id, token: strangerToken })).statusCode).toBe(403);
            const authorization = await f.mint('session.spawn_new', {
                executionTarget: { serverId: homeId, machineId: f.machine.id }, directory: { kind: 'managed' },
                sessionPlacement: { kind: 'in_place', workspace: { v: 2, kind: 'managed', serverId: homeId,
                    workspaceId: randomUUID(), managedId: row.id, controller, rootPath: '/guest/project' } },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            }, true);
            const path = '/v1/machines/managed/controller/context';
            const input = { homeId, managedId: row.id, sessionId, expectedIntentRevision: 0, controller };
            const context = (body = input) => f.app.inject({ method: 'POST', url: path, payload: body,
                headers: { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: 'session.spawn_new',
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                        authorizationToken: authorization.token, installationId: controller.installationId,
                        requestId: authorization.binding.requestId, target: authorization.binding.target,
                        effectActionId: 'session.spawn_new', method: 'POST', path, body, privateKey: f.keyPair.secretKey }) } });
            const response = await context();
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ requestId: row.admittedActionRequestId, machine: { id: row.id } });
            const originalBirth = await f.app.inject({ method: 'POST', url: '/v1/machines/managed/actions/birth.get',
                payload: { homeId, managedId: row.id }, headers: { authorization: `Bearer ${f.presentUserToken}` } });
            expect(originalBirth.statusCode, originalBirth.body).toBe(200);
            expect(originalBirth.json()).toEqual({ source: { kind: 'session', sessionId: original.json().session.id } });
            const expectRefused = async (body = input) => {
                const response = await context(body);
                expect(response.statusCode, response.body).toBe(401);
                expect(response.json()).toMatchObject({ authorizationRefusal: 'managed_bound_session_setup' });
            };
            await expectRefused({ ...input, managedId: otherRow.id });
            const strangerSession = await db.session.create({ data: { accountId: stranger.id, tag: randomUUID(),
                metadata: '{}', encryptionMode: 'plain', managedCreationId: row.id } });
            await expectRefused({ ...input, sessionId: strangerSession.id });
            for (const data of [{ controllerMachineId: randomUUID() }, { desired: 'delete' },
                { archivedAt: new Date() }, { creationState: 'cancelled' }, { allocation: 'confirmed-absent' }]) {
                await db.managedMachine.update({ where: { id: row.id }, data });
                await expectRefused();
                await db.managedMachine.update({ where: { id: row.id }, data: { controllerMachineId: controller.machineId,
                    desired: 'start', archivedAt: null, creationState: 'active', allocation: 'bound' } });
            }
            if (guest) {
                await db.machine.update({ where: { id: guest.id }, data: { revokedAt: new Date() } });
                await expectRefused();
                await db.machine.delete({ where: { id: guest.id } });
                await expectRefused();
            }
            await db.managedMachine.delete({ where: { id: row.id } });
            await expectRefused();
        } finally { await f.app.close(); }
    });

    it('resolves the generic reviewed setup Plan used by template instantiation', async () => {
        const f = await createSignedDiscussionHttpFixture(undefined, [], false, undefined, { machineReads: true });
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true, operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                    requesterExecutionIsolation: { protocolVersions: [1] } }) } });
            const homeId = await getOrCreateServerIdentityId();
            const input = BotTemplateInstantiateInputV1Schema.parse({
                source: { kind: 'artifact', serverId: homeId, artifactId: randomUUID() }, expectedVersion: '1.0.0',
                expectedRevision: { headerVersion: 1, bodyVersion: 1 },
                creation: { creationKey: randomUUID(), executionTarget: { serverId: homeId, machineId: f.machine.id },
                    directory: { kind: 'path', path: '/workspace' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
                setup: { software: [{ key: 'git', selection: { action: 'install', inputs: {} } }], accounts: [], mcpServers: [] },
            });
            const setup = prepareBotTemplateSetupV1({ software: [{ key: 'git', name: 'Git', requirement: 'required',
                purpose: 'Read changes', skipConsequence: '', recipe: { pluginId: 'test.tools', recipeId: 'git', revision: '1' } }],
                connectedAccounts: [], mcpServers: [] }, input.setup);
            if (!setup.machineSetup) throw new Error('Expected the selected template software');
            const plan = buildBotTemplateMachineSetupPlanInputV1({ homeId, machineId: f.machine.id }, setup.machineSetup);
            const authorization = await f.mint('template.instantiate', input);
            expect(authorization.binding.admittedMachineRole).toBe('manage');
            const effectActionId = 'machines.setup.plan' as const;
            const reviewedChild = { actionId: effectActionId, role: 'template_setup_plan',
                inputDigest: computeActionInputApprovalDigestV1(effectActionId, plan) };
            const body = { homeId, machineId: f.machine.id, sources: plan.sources };
            const path = '/v1/machines/setup/resolve';
            await expect(f.verify(authorization, { method: 'POST', path, body, reviewedChild }, effectActionId))
                .resolves.toMatchObject({ effectActionId, reviewedChildAdmission: reviewedChild });
            const headers = { [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: authorization.token,
                [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                [EXTERNAL_ACTION_REVIEWED_CHILD_HEADER]: encodeReviewedActionChildHttpProofV1(reviewedChild),
                [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({
                    authorizationToken: authorization.token, installationId: f.machine.installationId!, requestId: authorization.binding.requestId,
                    target: authorization.binding.target, effectActionId, method: 'POST', path, body, reviewedChild,
                    privateKey: f.keyPair.secretKey }) };
            const response = await f.app.inject({ method: 'POST', url: path, payload: body, headers });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ sources: plan.sources });
        } finally { await f.app.close(); }
    });
});
