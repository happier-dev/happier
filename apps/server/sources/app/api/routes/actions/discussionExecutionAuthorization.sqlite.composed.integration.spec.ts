import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationProof';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { createHash, randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { z } from 'zod/mini';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { ActionExecutorDeps, ActionExecutorContext } from '@happier-dev/protocol';

import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema, ExternalActionDaemonDispatchRequestSchema,
    createExternalActionDaemonDispatchResponse, prepareExternalActionResponseEnvelopeV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { bindHomeDomainHttpRequestV1 } from '@happier-dev/protocol/actions/homeDomainHttpBinding';
import { bindDiscussionActionHttpRequestV1, discussionActionHttpWireInputSchemaV1, type DiscussionActionIdV1 } from '@happier-dev/protocol/actions/discussionActionFamily';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { buildDiscussionMutationRequestBodyV1, DISCUSSION_HTTP_PATHS_V1, DiscussionCreateRequestV1Schema,
    DiscussionCreateResponseV1Schema, DiscussionDetailsResponseV1Schema, type DiscussionCreateRequestV1 } from '@happier-dev/protocol/discussions/api';
import { SESSION_DATA_KEY_ENVELOPE_BYTES_V1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { DOC_EDIT_PROPOSAL_HTTP_PATHS_V1, DocEditAcceptTransportInputV1Schema, DocEditDeclineTransportInputV1Schema } from '@happier-dev/protocol/artifacts/artifactCollaborationActionsV1';
import { DiscussionMessageRefV1Schema } from '@happier-dev/protocol/discussions/messageRefs';
import { buildItemSharesKvKeyV1, type ItemShareKindV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1 } from '@happier-dev/protocol/discussions/secondOpinion';
import { ArtifactAccessGrantSetInputV1Schema, ArtifactRecipientKeyEnvelopeCommitInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/socketRpc';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';

import { auth } from '@/app/auth/auth';
import { resolveFeaturesFromEnvReadOnly } from '@/app/features/registry';
import type { FeaturesResponse } from '@/app/features/types';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createDiscussion, postDiscussionMessage } from '@/app/discussions/mutations';
import { prepareDiscussionAttachmentWrite } from '@/app/discussions/attachmentService';
import { DiscussionMessageContentV1Schema } from '@happier-dev/protocol/discussions/content';
import { inviteDiscussionParticipant, setDiscussionGrant } from '@/app/discussions/accessService';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createExternalActionDaemonDispatcher } from '@/app/api/socket/externalActionDispatcher';
import { registerExternalActionRoutes } from './registerExternalActionRoutes';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { DiscussionListInputV1Schema, DiscussionReadResultV1Schema } from '@happier-dev/protocol/discussions/actions';
import { COMPOSER_EXPRESSION_ATTACHMENT_V1 } from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { MCP_PROTOCOL_VERSION_2025_11_25 } from '@happier-dev/protocol/mcp/protocol2026V1';
import { registerRemoteMcpRoutes, REMOTE_MCP_HTTP_PATH } from '../mcp/registerRemoteMcpRoutes';
import { readRemoteMcpTestResponse, remoteMcpTestRequest } from '../mcp/remoteMcpTestWire';
import { createSignedDiscussionHttpFixture as fixture, createSignedDiscussionModelBirthFixture } from './discussionExecutionAuthorization.testkit';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1, resolveVerifiedResourceRecipientV1,
    sealResourceRecipientKeyEnvelopesV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { DiscussionAccessRecipientCensusResponseV1Schema } from '@happier-dev/protocol/discussions/access';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { prepareCurrentE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import tweetnacl from 'tweetnacl';
import { sealExternalActionRequestV2, openExternalActionRequestV2, prepareExternalActionResponseV2,
    openExternalActionResponseV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { createExternalActionAuthorizedRequestHeaders } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { createMachineDataEncryptionKeyV1, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import { sealSessionStoredContent } from '../../../../../../cli/src/session/transport/encryption/sessionStoredContentCodec';
import { buildSessionSpawnNewArgs, materializeSessionCreationActionInput } from '../../../../../../../packages/protocol/src/actions/executor/sessionSpawn';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SESSION_CREATION_AUTHORIZATION_HEADER_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '../../../../../../cli/src/testkit/actionTransportDeps';
import { DEPLOYMENT_PREPARE_SESSION_CHILD_ROLE_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { computeActionInputApprovalDigestV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { DeploymentPrepareInputV1Schema, buildDeploymentPreparationBriefV1, deriveDeploymentPrepareSessionSpawnInputV1 } from '@happier-dev/protocol/deployments/deploymentPreparationV1';
import { deriveDeploymentPrepareSessionCreationIdentityV1, buildSessionActionChildCreationProofPayloadV1,
    type SessionActionChildCreationProofV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SessionSpawnNewMachineActionInputV2Schema, admitSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { inTx } from '@/storage/inTx';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { admitWorkflowRun } from '@/app/workflows/workflowRunService';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';

// Runtime composition uses the CLI Vitest resolver, not the Server compiler's
// rootDir/aliases. Both composed flows retain the shared typed Action port.
const { createDiscussionActionDeps } = await vi.importActual<{
    createDiscussionActionDeps(options: Readonly<{
        credentials: { token: string; encryption: null }; serverId: string; serverHttpBaseUrl: string;
        serverIdentityId: string; externalActionMachineInstallationId: string;
        resolveServerFeaturesSnapshot?: () => Readonly<{ status: 'ready'; features: FeaturesResponse }>;
        externalActionMachineRequestPrivateKey: Uint8Array;
        postAgentMessage?: (request: unknown) => Promise<Readonly<{ v: 1; ok: false; error: 'discussion_access_forbidden' }>>;
    }>): Pick<ActionExecutorDeps, 'discussionAction'>;
}>('../../../../../../cli/src/discussions/discussionActionDeps');

describe('signed Account Discussion HTTP admission', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-discussion-execution-auth-',
            initAuth: true,
            initEncrypt: true,
            initFiles: true,
            env: {
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
                HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: 'true',
                HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1',
                HAPPIER_FEATURE_DEPLOYMENTS__ENABLED: '1',
                HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            },
        });
    }, 300_000);

    afterAll(async () => { await harness?.close(); });

    it('executes a signed post to its exact Task and refuses substitution of an accessible Task', async () => {
        const actionId = 'discussion.post';
        const f = await fixture(undefined, [], false, undefined, { taskResources: true });
        try {
            const createTask = async () => {
                const taskId = randomUUID();
                const ref = { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, f.account.id) };
                await db.userKVStore.create({ data: { accountId: f.account.id, key: `todo.${taskId}`,
                    value: new TextEncoder().encode(JSON.stringify({ t: 'plain',
                        v: { id: taskId, title: 'Task', done: false, createdAt: 1, updatedAt: 1 } })) } });
                return ref;
            };
            const createTaskThread = async () => {
                const ref = await createTask();
                const result = await createDiscussion({ actorAccountId: f.account.id,
                    authentication: createPresentUserSessionAccessAuthentication(), request: buildDiscussionMutationRequestBodyV1({
                        kind: 'create', creationLocalId: randomUUID(), anchor: { kind: 'task', entry: ref },
                        titleContent: { t: 'plain', v: { v: 1, title: 'Task comments' } },
                        firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content },
                            authoredContent: content, mentionedAccountIds: [] },
                    }) });
                if (!result.ok) throw new Error(result.error);
                return { ref, discussionId: result.value.discussion.id };
            };
            const admitted = await createTaskThread();
            const other = await createTaskThread();
            const newTask = await createTask();
            const authorization = await f.mint(actionId, { anchorTask: admitted.ref, content }, true);
            const firstAuthorization = await f.mint(actionId, { anchorTask: newTask, content }, true);
            const lookup = bindDiscussionActionHttpRequestV1('discussion.list', { anchorTask: admitted.ref });
            const signedLookup = await f.app.inject({ method: 'GET', url: lookup.path,
                headers: createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId: actionId,
                    target: authorization.binding.target, installationId: f.machine.installationId!,
                    method: 'GET', path: lookup.path, privateKey: f.keyPair.secretKey }) });
            expect(signedLookup.statusCode, signedLookup.body).toBe(200);
            expect(signedLookup.json()).toMatchObject({ discussions: [{ id: admitted.discussionId }] });
            const serverId = await getOrCreateServerIdentityId();
            const deps = createDiscussionActionDeps({ credentials: { token: f.presentUserToken, encryption: null }, serverId,
                serverHttpBaseUrl: await f.app.listen({ port: 0, host: '127.0.0.1' }), serverIdentityId: serverId,
                externalActionMachineInstallationId: f.machine.installationId!, externalActionMachineRequestPrivateKey: f.keyPair.secretKey });
            const run = (anchorTask: typeof admitted.ref, proof = authorization) => deps.discussionAction!({ actionId,
                input: { anchorTask, content }, context: { serverId, surface: 'cli', authority: 'present_user',
                    externalActionExecutionAuthorization: proof, externalActionTarget: proof.binding.target } });
            expect(await run(admitted.ref)).toMatchObject({ messageSeq: 2, message: { discussionId: admitted.discussionId, content } });
            expect(await run(newTask, firstAuthorization)).toMatchObject({ messageSeq: 1, message: { content } });
            expect(await run(other.ref)).toMatchObject({ ok: false });
            const tamperedLookup = bindDiscussionActionHttpRequestV1('discussion.list', { anchorTask: other.ref });
            expect(await f.verify(authorization, { method: 'GET', path: tamperedLookup.path, routeInput: { anchorTask: other.ref } })).toBeNull();
            const forged = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: randomUUID(),
                content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] });
            const otherPost = DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', other.discussionId);
            expect(await f.verify(authorization, { method: 'POST', path: otherPost, body: forged,
                routeInput: { ...forged, discussionId: other.discussionId } })).toBeNull();
            expect(await db.discussionMessage.count({ where: { discussionId: other.discussionId } })).toBe(1);
        } finally { await f.app.close(); }
    });

    it.each([
        [1, 'discussion.read'], [2, 'discussion.read'],
        [1, 'discussion.attachment.read'], [2, 'discussion.attachment.read'],
    ] as const)('reads browser-visible content through public Action relay V%s %s and signed native HTTP', async (version, actionId) => {
        const f = await fixture();
        const rootApp = createAuthenticatedTestApp({ authentication: 'real' });
        try {
            await db.machine.update({ where: { id: f.machine.id }, data: { active: true,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
            const bytes = Uint8Array.from({ length: 36 }, (_, index) => index);
            const blobId = actionId === 'discussion.attachment.read' ? randomUUID() : undefined;
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            const readContent = blobId === undefined ? content : DiscussionMessageContentV1Schema.parse({ v: 1,
                parts: [{ t: 'attachment', attachment: { kind: 'file', id: blobId, name: 'read.bin',
                    file: { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length, sha256 } } }] });
            const prepared = blobId === undefined ? [] : [await prepareDiscussionAttachmentWrite({
                accountId: f.account.id, blobId, content: { t: 'plain', v: encodeBase64(bytes) } })];
            const created = await createDiscussion({ authentication: createPresentUserSessionAccessAuthentication(),
                actorAccountId: f.account.id, request: buildDiscussionMutationRequestBodyV1({ kind: 'create',
                    creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Read parity' } },
                    firstMessage: { localId: randomUUID(), content: { t: 'plain', v: readContent },
                        authoredContent: readContent, mentionedAccountIds: [],
                        ...(blobId === undefined ? {} : { attachments: [{ blobId, t: 'plain' }] }) } }),
                preparedAttachments: prepared });
            if (!created.ok) throw new Error(created.error);
            const discussionId = created.value.discussion.id;
            const messageId = created.value.firstMessage.id;
            const input = { discussionId, messageId, throughSeq: 1, ...(blobId === undefined ? {} : { blobId }) };
            const browser = await f.app.inject({ method: 'GET',
                url: bindDiscussionActionHttpRequestV1(actionId, input).path,
                headers: { authorization: `Bearer ${f.presentUserToken}` } });
            expect(browser.statusCode, browser.body).toBe(200);
            expect(browser.json()).toMatchObject(blobId === undefined ? { messages: [{ id: messageId }] }
                : { blobId, content: { t: 'plain', v: encodeBase64(bytes) } });
            const serverId = await getOrCreateServerIdentityId();
            const target = { kind: 'machine' as const, machineId: f.machine.id };
            const contentKeys = tweetnacl.box.keyPair();
            const binding = { serverIdentityId: serverId, accountId: f.account.id, actionId,
                requestId: randomUUID(), target, authentication: { kind: 'account' as const, tokenEpoch: 0 } };
            const material = { type: 'dataKey' as const, machineKey: contentKeys.secretKey };
            const envelope = version === 1
                ? ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: binding.requestId, target, input })
                : sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding, input, material, randomBytes: tweetnacl.randomBytes });
            const deps = createDiscussionActionDeps({ credentials: { token: f.presentUserToken, encryption: null }, serverId,
                serverHttpBaseUrl: await f.app.listen({ port: 0, host: '127.0.0.1' }), serverIdentityId: serverId,
                externalActionMachineInstallationId: f.machine.installationId!, externalActionMachineRequestPrivateKey: f.keyPair.secretKey });
            const dispatch = createExternalActionDaemonDispatcher({ io: new Server(),
                // Replace only the daemon RPC network. Home admission/issuance,
                // envelope opening and the native signed Discussion HTTP remain real.
                forwardRpc: async call => {
                    const packet = ExternalActionDaemonDispatchRequestSchema.parse(call.callParams);
                    const nativeInput = packet.envelope.v === 1 ? packet.envelope.input
                        : openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope: packet.envelope, binding, material })?.input;
                    const value = await deps.discussionAction!({ actionId, input: nativeInput, context: {
                        serverId, surface: 'cli', authority: packet.principal.authority,
                        externalActionExecutionAuthorization: packet.executionAuthorization,
                        externalActionTarget: packet.placement.target,
                    } });
                    const failure = ActionExecuteFailureSchema.safeParse(value);
                    const execution = failure.success ? failure.data : { ok: true, result: value };
                    const prepared = packet.envelope.v === 1
                        ? prepareExternalActionResponseEnvelopeV1({ v: 1, actionId: packet.actionId,
                            requestId: packet.envelope.requestId, execution })
                        : prepareExternalActionResponseV2({ binding, request: packet.envelope,
                            executedMachineId: f.machine.id, execution, material, randomBytes: tweetnacl.randomBytes });
                    return { ok: true, result: createExternalActionDaemonDispatchResponse(prepared) };
                } });
            registerExternalActionRoutes(rootApp, { dispatch });
            const response = await rootApp.inject({ method: 'POST', url: `/v1/actions/${actionId}`,
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: envelope });
            expect(response.statusCode, response.body).toBe(200);
            const execution = envelope.v === 1 ? response.json().execution
                : openExternalActionResponseV2({ envelope: response.json(), binding, request: envelope, material });
            expect(execution).toMatchObject({ ok: true, result: blobId === undefined
                ? { messages: [{ id: messageId, content }], incomplete: false }
                : { blobId, bytesBase64: encodeBase64(bytes), mime: 'application/octet-stream', sizeBytes: bytes.length, sha256 } });
        } finally { await rootApp.close(); await f.app.close(); }
    });

    it('opens the exact archived Plain Discussion message through the named HTTPS MCP tool', async () => {
        const f = await fixture();
        const rootApp = createAuthenticatedTestApp({ authentication: 'real' });
        try {
            const actionId = 'discussion.read';
            const namedTool = 'discussion_read';
            const machineId = f.machine.id;
            const ownerToken = await auth.createToken(f.account.id, undefined, {
                signIn: 'new', kind: 'account', authority: 'present_user',
            });
            const headers = { authorization: `Bearer ${ownerToken}` };
            await db.machine.update({ where: { id: machineId }, data: { active: true,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] } } } });
            const pinnedExpression = { kind: 'pack_asset', packId: randomUUID(), assetId: 'sticker', version: '1', label: 'Sticker' };
            const authoredContent = DiscussionMessageContentV1Schema.parse({ v: 1, parts: [{ t: 'expression', attachment: {
                v: 1, instanceId: randomUUID(), attachment: COMPOSER_EXPRESSION_ATTACHMENT_V1, key: 'expression:sticker',
                value: pinnedExpression, presentation: { label: 'Sticker', typeLabel: 'Sticker' },
            } }] });
            const created = await f.app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection, headers,
                payload: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: randomUUID(),
                    titleContent: { t: 'plain', v: { v: 1, title: 'Archived sticker' } },
                    firstMessage: { localId: randomUUID(), content: { t: 'plain', v: authoredContent },
                        authoredContent, mentionedAccountIds: [] },
                }) });
            expect(created.statusCode, created.body).toBe(200);
            const { discussion, firstMessage } = DiscussionCreateResponseV1Schema.parse(created.json());
            const input = { discussionId: discussion.id, messageId: firstMessage.id, throughSeq: firstMessage.seq };
            const archived = await f.app.inject({ method: 'POST', headers,
                url: DISCUSSION_HTTP_PATHS_V1.archive.replace(':discussionId', discussion.id) });
            expect(archived.statusCode, archived.body).toBe(200);
            expect(DiscussionDetailsResponseV1Schema.parse(archived.json()).discussion.archivedAt).toEqual(expect.any(Number));

            // Substitute feature discovery transport with the fixture Home's real feature projection.
            const features = resolveFeaturesFromEnvReadOnly(process.env);
            const serverId = await getOrCreateServerIdentityId();
            const deps = createDiscussionActionDeps({ credentials: { token: ownerToken, encryption: null }, serverId,
                serverHttpBaseUrl: await f.app.listen({ port: 0, host: '127.0.0.1' }), serverIdentityId: serverId,
                resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }),
                externalActionMachineInstallationId: f.machine.installationId!, externalActionMachineRequestPrivateKey: f.keyPair.secretKey });
            const dispatch = createExternalActionDaemonDispatcher({ io: new Server(),
                // Substitute the RPC network. The selected receiver opens the
                // actual signed HTTP read against the same SQLite Discussion.
                forwardRpc: async call => {
                    const packet = ExternalActionDaemonDispatchRequestSchema.parse(call.callParams);
                    if (packet.actionId !== actionId || packet.envelope.v !== 1) {
                        throw new Error('Expected the Plain Discussion read request');
                    }
                    const value = await deps.discussionAction!({ actionId, input: packet.envelope.input, context: {
                        serverId, surface: 'mcp', authority: packet.principal.authority,
                        externalActionExecutionAuthorization: packet.executionAuthorization, externalActionTarget: packet.placement.target,
                    } });
                    const failure = ActionExecuteFailureSchema.safeParse(value);
                    const execution = failure.success ? failure.data : { ok: true, result: value };
                    return { ok: true, result: createExternalActionDaemonDispatchResponse(prepareExternalActionResponseEnvelopeV1({
                        v: 1, actionId: packet.actionId, requestId: packet.envelope.requestId, execution,
                    })) };
                } });
            registerRemoteMcpRoutes(rootApp, { dispatch });
            const rpc = (method: string, params: Record<string, unknown> = {}, token = ownerToken) => rootApp.inject(remoteMcpTestRequest({
                method: 'POST', url: REMOTE_MCP_HTTP_PATH, headers: { authorization: `Bearer ${token}`,
                    'mcp-protocol-version': MCP_PROTOCOL_VERSION_2025_11_25 },
                payload: { jsonrpc: '2.0', id: method, method, params },
            }));
            const call = async (name: string, args: Record<string, unknown>, token?: string) => {
                const response = await rpc('tools/call', { name, arguments: args }, token);
                expect(response.statusCode).toBe(200);
                const { result } = z.object({ result: z.object({ isError: z.optional(z.boolean()),
                    content: z.array(z.object({ type: z.literal('text'), text: z.string() })) }) }).parse(readRemoteMcpTestResponse(response));
                const block = result.content[0];
                if (!block) throw new Error('Missing MCP Action result');
                return { isError: result.isError ?? false, value: JSON.parse(block.text) as unknown };
            };
            const generic = await call('action_execute', { actionId, input, machineId });
            expect(generic, JSON.stringify(generic.value)).toMatchObject({ isError: false });
            expect(DiscussionReadResultV1Schema.parse(generic.value)).toMatchObject({
                discussionId: input.discussionId, incomplete: false, messages: [{ id: input.messageId,
                    discussionId: input.discussionId, authorAccountId: f.account.id, seq: 1, content: authoredContent }],
            });
            expect.soft(await call(namedTool, { ...input, machineId }),
                'Named and generic tools open the same exact message on the selected Machine').toEqual(generic);
            const targetRequired = z.strictObject({
                error: z.literal('target_required'), errorCode: z.literal('target_required'),
                retryWith: z.literal('machineId'), requestId: z.uuid(),
            });
            const genericRefusal = await call('action_execute', { actionId, input });
            const namedRefusal = await call(namedTool, input);
            expect(genericRefusal.isError).toBe(true);
            expect(namedRefusal.isError).toBe(true);
            expect(targetRequired.parse(namedRefusal.value).requestId)
                .not.toBe(targetRequired.parse(genericRefusal.value).requestId);

            const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
            const outsiderToken = await auth.createToken(outsider.id, undefined, {
                signIn: 'new', kind: 'account', authority: 'present_user',
            });
            const refused = await call(namedTool, { ...input, machineId }, outsiderToken);
            expect.soft(refused).toMatchObject({ isError: true, value: { errorCode: 'target_not_local' } });
            expect.soft(refused.value).not.toHaveProperty('messages');

            const discovered = await rpc('tools/list', { query: namedTool });
            expect(discovered.statusCode).toBe(200);
            const catalog = z.object({ result: z.object({ tools: z.array(z.object({
                name: z.string(), inputSchema: z.unknown(),
            })) }) }).parse(readRemoteMcpTestResponse(discovered));
            const namedSchema = catalog.result.tools.find(tool => tool.name === namedTool)?.inputSchema;
            expect(namedSchema).toMatchObject({
                properties: { machineId: { type: 'string' } },
                anyOf: [
                    { properties: { discussionId: expect.any(Object), machineId: { type: 'string' } } },
                    { properties: { anchorTask: expect.any(Object), machineId: { type: 'string' } } },
                ],
            });
        } finally { await rootApp.close(); await f.app.close(); }
    });

    it('admits only exact attachment codec preparation under its original signed root', async () => {
        const f = await fixture('discussion.attachment.read');
        try {
            const input = { discussionId: 'cmvattachmentread', messageId: 'cmvattachmentmessage', blobId: randomUUID(), throughSeq: 1 };
            const authorization = await f.mint('discussion.attachment.read', input);
            expect(authorization.binding.discussionId).toBe(input.discussionId);
            const read = (actionId: 'discussion.get' | 'discussion.read' | 'discussion.attachment.read', routeInput: unknown) =>
                f.verify(authorization, { method: 'GET', path: bindDiscussionActionHttpRequestV1(actionId, routeInput).path, routeInput });
            await expect(read('discussion.get', { discussionId: input.discussionId })).resolves.not.toBeNull();
            await expect(read('discussion.read', { discussionId: input.discussionId, messageId: input.messageId, throughSeq: 1 })).resolves.not.toBeNull();
            await expect(read('discussion.attachment.read', input)).resolves.not.toBeNull();
            await expect(read('discussion.get', { discussionId: 'cmvanotherdiscussion' })).resolves.toBeNull();
            await expect(read('discussion.read', { discussionId: 'cmvanotherdiscussion', messageId: input.messageId })).resolves.toBeNull();
            await expect(read('discussion.read', { discussionId: input.discussionId })).resolves.toBeNull();
            await expect(read('discussion.read', { discussionId: input.discussionId, localId: 'another-local-id' })).resolves.toBeNull();
            await expect(read('discussion.read', { discussionId: input.discussionId, beforeSeq: 2, limit: 5 })).resolves.toBeNull();
            await expect(f.verify(authorization, { method: 'GET',
                path: DISCUSSION_HTTP_PATHS_V1.participants.replace(':discussionId', input.discussionId),
                routeInput: { discussionId: input.discussionId } })).resolves.toBeNull();
            await expect(f.verify(authorization, { method: 'POST',
                path: DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', input.discussionId), body: {} })).resolves.toBeNull();
        } finally { await f.app.close(); }
    });

    it('admits a signed Artifact grant-list root only to its read-only roster route', async () => {
        const f = await fixture();
        try {
            const artifactId = randomUUID();
            const authorization = await f.mint('artifact.access.grants.list', { artifactId });
            const path = `/v1/artifacts/${artifactId}/access/grants`;
            await expect(f.verify(authorization, { method: 'GET', path, routeInput: { id: artifactId } })).resolves.not.toBeNull();
            await expect(f.verify(authorization, { method: 'GET', path, routeInput: { id: randomUUID() } })).resolves.toBeNull();
            await expect(f.verify(authorization, { method: 'GET', path, body: {} })).resolves.toBeNull();
            await expect(f.verify(authorization, { method: 'GET', path: `${path}?extra=1` })).resolves.toBeNull();
            await expect(f.verify(authorization, { method: 'GET', path: `${path}/recipients` })).resolves.toBeNull();
            await expect(f.verify(authorization, { method: 'PUT', path, body: { artifactId,
                principal: { kind: 'account', accountId: f.account.id }, accessLevel: 'edit' } })).resolves.toBeNull();
            await expect(f.verify(authorization, { method: 'GET', path: `/v1/artifacts/${artifactId}` })).resolves.toBeNull();
        } finally { await f.app.close(); }
    });

    it('admits only the existing read-only candidate directory and Session page under an Account-wide signed root', async () => {
        const f = await fixture();
        const scoped = await fixture('discussion.candidates.list');
        try {
            const authorization = await f.mint('discussion.candidates.list', { source: 'people', query: 'bob' });
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/user/search?query=bob&purpose=collaboration' })).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/user/search?query=bob&purpose=collaboration&cursor=native-page' })).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/features/authenticated' })).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/user/search?query=bob' })).toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/user/search?query=bob&purpose=collaboration&purpose=other' })).toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/user/bob' })).toBeNull();
            expect(await f.verify(authorization, { method: 'POST', path: '/v1/user/search', body: { query: 'bob', purpose: 'collaboration' } })).toBeNull();
            const query = { v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
                audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: false };
            const sessions = await f.mint('discussion.candidates.list', { source: 'sessions' });
            expect(await f.verify(sessions, { method: 'POST', path: '/v2/sessions/query', body: query })).not.toBeNull();
            expect(await f.verify(sessions, { method: 'POST', path: '/v2/sessions/query', body: { ...query, includeAttention: true } })).toBeNull();
            expect(await f.verify(sessions, { method: 'GET', path: '/v2/sessions' })).toBeNull();
            expect(await f.verify(sessions, { method: 'GET', path: '/v2/account/settings' })).toBeNull();
            expect(await f.verify(sessions, { method: 'GET', path: '/v2/sessions/private-session',
                sessionRouteTarget: { kind: 'session', sessionId: 'private-session', actionId: 'session.transcript.get' } })).toBeNull();
            expect(await f.verify(sessions, { method: 'GET', path: '/v1/sessions/private-session/messages',
                sessionRouteTarget: { kind: 'session', sessionId: 'private-session', actionId: 'session.transcript.get' } })).toBeNull();
            expect(await f.verify(sessions, { method: 'GET', path: '/v1/discussions/selected-discussion/participants',
                routeInput: { discussionId: 'selected-discussion' } })).not.toBeNull();
            expect(await f.verify(sessions, { method: 'GET', path: '/v1/discussions/selected-discussion/participants',
                routeInput: { discussionId: 'another-discussion' } })).toBeNull();
            // A token limited to chosen targets can't list what the whole Account sees.
            await expect(scoped.mint('discussion.candidates.list', { source: 'sessions' })).rejects.toThrow('credential_scope_denied');
        } finally {
            await f.app.close();
            await scoped.app.close();
        }
    });

    it('reads and saves Discussion settings through the signed CLI transport', async () => {
        const f = await fixture(undefined, [], false);
        try {
            const created = await createDiscussion({ actorAccountId: f.account.id,
                authentication: createPresentUserSessionAccessAuthentication(), request: buildDiscussionMutationRequestBodyV1({
                    kind: 'create', creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Settings' } },
                    firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] },
                }) });
            if (!created.ok) throw new Error(created.error);
            const discussionId = created.value.discussion.id;
            const serverId = await getOrCreateServerIdentityId();
            const deps = createDiscussionActionDeps({ credentials: { token: f.presentUserToken, encryption: null }, serverId,
                serverHttpBaseUrl: await f.app.listen({ port: 0, host: '127.0.0.1' }), serverIdentityId: serverId,
                externalActionMachineInstallationId: f.machine.installationId!, externalActionMachineRequestPrivateKey: f.keyPair.secretKey });
            const settings = { coordination: { autonomousCheckIn: { afterTurns: 9 } } };
            for (const [actionId, input] of [['discussion.settings.set', { discussionId, settings }],
                ['discussion.settings.get', { discussionId }]] as const) {
                const authorization = await f.mint(actionId, input, true);
                expect(await deps.discussionAction!({ actionId, input, context: { serverId, surface: 'cli', authority: 'present_user',
                    externalActionExecutionAuthorization: authorization, externalActionTarget: authorization.binding.target } }))
                    .toMatchObject({ discussionId, settings });
            }
        } finally { await f.app.close(); }
    });

    it('executes candidate reads through the signed CLI transport and existing directory owners', async () => {
        const f = await fixture(undefined, [], true);
        const person = await db.account.create({ data: { encryptionMode: 'plain', name: 'Candidate Bob', username: randomUUID() } });
        await db.userRelationship.create({ data: { fromUserId: f.account.id, toUserId: person.id, status: 'friend' } });
        const session = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(),
            encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }) } });
        const serverId = await getOrCreateServerIdentityId();
        const serverHttpBaseUrl = await f.app.listen({ port: 0, host: '127.0.0.1' });
        const deps = createDiscussionActionDeps({ credentials: { token: f.presentUserToken, encryption: null }, serverId,
            serverHttpBaseUrl, serverIdentityId: serverId, externalActionMachineInstallationId: f.machine.installationId!,
            externalActionMachineRequestPrivateKey: f.keyPair.secretKey });
        const read = async (input: { source: 'people'; query: string } | { source: 'sessions' }) => {
            const authorization = await f.mint('discussion.candidates.list', input);
            return deps.discussionAction!({ actionId: 'discussion.candidates.list', input, context: { surface: 'cli', serverId,
                authority: 'account_automation', externalActionExecutionAuthorization: authorization,
                externalActionTarget: authorization.binding.target } });
        };
        try {
            expect(await read({ source: 'people', query: 'Candidate Bob' })).toMatchObject({ source: 'people', candidates: [
                { kind: 'account', participant: { kind: 'account', accountId: person.id } },
            ] });
            expect(await read({ source: 'sessions' })).toMatchObject({ source: 'sessions', candidates: [
                { kind: 'session', selection: { kind: 'session', session: { serverId, sessionId: session.id } } },
            ] });
        } finally { await f.app.close(); }
    });

    it.each([
        { sourceKind: 'doc', sharedBeforeInvite: true },
        { sourceKind: 'doc', sharedBeforeInvite: false },
        { sourceKind: 'session', sharedBeforeInvite: false },
    ] as const)('withholds executable $sourceKind roots and inherited replies from a broader participant Session (shared before invite: $sharedBeforeInvite)', async ({ sourceKind, sharedBeforeInvite }) => {
        const f = await fixture();
        const authentication = createPresentUserSessionAccessAuthentication();
        const bob = await db.account.create({ data: { encryptionMode: 'plain' } });
        const receiver = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: f.account.id, machineId: f.machine.id, sessionId: receiver.id, data: 'source' } });
        const shareReceiver = () => db.sessionGrant.create({ data: { principalKind: 'account', sessionId: receiver.id,
            createdByAccountId: f.account.id, accountId: bob.id, accessLevel: 'view' } });
        const privateText = 'Alice-only source passage';
        const text = (value: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text: value }] });
        let sourceSessionId: string | undefined;
        let artifactId: string | undefined;
        let request: DiscussionCreateRequestV1;
        if (sourceKind === 'doc') {
            const created = await createArtifact({ actorUserId: f.account.id, artifactId: randomUUID(),
                header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'markdown', title: 'Private source' })),
                body: decodeBase64(encodePlainArtifactStoredContent({ body: privateText })),
                dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
            if (!created.ok) throw new Error(created.error);
            artifactId = created.artifact.id;
            const doc = { ref: { kind: 'doc' as const, artifactId, serverId: 'home' },
                revision: { headerVersion: created.artifact.headerVersion, bodyVersion: created.artifact.bodyVersion } };
            request = DiscussionCreateRequestV1Schema.parse({ creationLocalId: randomUUID(),
                titleContent: { t: 'plain', v: { v: 1, title: 'Source discussion' } }, firstMessage: { localId: randomUUID(),
                    content: { t: 'plain', v: { kind: 'doc_passage_comment', passage: { ...doc,
                        range: { start: 0, end: privateText.length }, quote: privateText, prefix: '', suffix: '' }, content: text('Root') } },
                    mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc } } });
        } else {
            const source = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
            sourceSessionId = source.id;
            const answer = await db.sessionMessage.create({ data: { sessionId: source.id, seq: 1, messageRole: 'agent', content: { t: 'plain', v: { text: privateText } } } });
            request = buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: randomUUID(),
                anchor: { kind: 'session', sessionId: source.id, messageId: answer.id },
                titleContent: { t: 'plain', v: { v: 1, title: 'Source discussion' } }, firstMessage: { localId: randomUUID(),
                    content: { t: 'plain', v: text(privateText) }, authoredContent: text(privateText), mentionedAccountIds: [] } });
        }
        const created = await createDiscussion({ authentication, actorAccountId: f.account.id, request });
        if (!created.ok) throw new Error(created.error);
        const discussionId = created.value.discussion.id;
        const inherited = await postDiscussionMessage({ authentication, actorAccountId: f.account.id, discussionId,
            request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: randomUUID(),
                content: { t: 'plain', v: text(privateText) }, authoredContent: text(privateText), mentionedAccountIds: [],
                replyTarget: { kind: 'message', messageId: created.value.firstMessage.id } }) });
        if (!inherited.ok) throw new Error(inherited.error);
        // Doc Discussion grants do not themselves confer Doc access.
        if (sourceKind === 'doc') await db.userRelationship.create({ data: { fromUserId: f.account.id, toUserId: bob.id, status: 'friend' } });
        if (sourceKind === 'doc') expect(await setDiscussionGrant({ authentication, actorAccountId: f.account.id, discussionId,
            request: { principal: { kind: 'account', accountId: bob.id }, accessLevel: 'view' } })).toMatchObject({ ok: true });
        if (sharedBeforeInvite) await shareReceiver();
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: f.account.id, discussionId,
            request: { participant: { kind: 'session', sessionId: receiver.id } } })).toMatchObject({ ok: true });
        let readAddress = { messageId: inherited.value.message.id, throughSeq: inherited.value.message.seq };
        const target = { kind: 'machine' as const, machineId: f.machine.id };
        const serverId = await getOrCreateServerIdentityId();
        const serverHttpBaseUrl = await f.app.listen({ port: 0, host: '127.0.0.1' });
        const deps = createDiscussionActionDeps({ credentials: { token: f.presentUserToken, encryption: null }, serverId,
            serverHttpBaseUrl, serverIdentityId: serverId, externalActionMachineInstallationId: f.machine.installationId!,
            externalActionMachineRequestPrivateKey: f.keyPair.secretKey });
        const execute = async (actionId: 'discussion.read' | 'discussion.get', afterSeq?: number) => {
            const origin = SessionActionRpcOriginV1Schema.parse({ v: 1, caller: { kind: 'session', sessionId: receiver.id,
                starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'reading-turn', callerPermissionMode: 'default',
                // The owner's own turn reads what the owner may read; this one is Bob's.
                actionRequestAttributionV1: { requestRef: 'input', requester: { serverId, accountId: bob.id },
                    persona: { serverId, sessionId: receiver.id }, origin: null },
                causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' }, requestId: randomUUID() });
            const input = { discussionId, ...(afterSeq === undefined ? {} : { afterSeq }),
                ...(actionId === 'discussion.read' ? { throughSeq: readAddress.throughSeq } : {}) };
            const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: origin.requestId, target, input });
            const source = { machineId: f.machine.id, installationId: f.machine.installationId! };
            const minted = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: { v: 1, machineId: f.machine.id, envelope,
                    sessionActionOrigin: origin, sessionActionSource: source,
                    installationProof: signMachineInstallationProof({ privateKey: f.keyPair.secretKey, payload: { version: 1,
                        accountId: f.account.id, ...source, externalActionOrigin: { homeId: serverId, actionId,
                            requestId: origin.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } }) } });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            return deps.discussionAction!({ actionId, input, context: { surface: 'agent', serverId, authority: 'account_automation',
                defaultSessionId: receiver.id, actionCaller: origin.caller,
                externalActionExecutionAuthorization: authorization, externalActionTarget: target,
                ...(actionId === 'discussion.read' ? { sessionInputSource: { sourceSessionId: receiver.id,
                    sourceTurnId: origin.sourceTurnId, via: 'action', discussionAddressing: {
                        discussionId, ...readAddress, participantSessionId: receiver.id } } } : {}) } });
        };
        try {
            // No client-side protected-summary suppression: Home itself must
            // withhold the latest inherited quote from a broader Session.
            const latest = await execute('discussion.get');
            expect(latest).toMatchObject({ discussion: { id: discussionId } });
            if (sharedBeforeInvite) expect(JSON.stringify(latest)).not.toContain(privateText);
            else expect(JSON.stringify(latest)).toContain(privateText);
            // A standalone mention has no Doc/source reply target of its own.
            const mentioned = { v: 1 as const, parts: [{ t: 'mention' as const, participant: { kind: 'session' as const, sessionId: receiver.id } }] };
            const question = await postDiscussionMessage({ authentication, actorAccountId: f.account.id, discussionId,
                request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: randomUUID(), content: { t: 'plain', v: mentioned },
                    authoredContent: mentioned, mentionedAccountIds: [], mentionedSessionIds: [receiver.id] }) });
            if (!question.ok) throw new Error(question.error);
            readAddress = { messageId: question.value.message.id, throughSeq: question.value.message.seq };
            if (!sharedBeforeInvite) {
                expect(await execute('discussion.read')).toMatchObject({ messages: expect.arrayContaining([
                    expect.objectContaining({ id: created.value.firstMessage.id })]) });
                await shareReceiver();
            }
            // The result is refused before returning opened content to the Agent's Session.
            expect(await execute('discussion.read')).toMatchObject({ ok: false, errorCode: 'discussion_access_forbidden' });
            expect(await execute('discussion.read', 1)).toMatchObject({ ok: false, errorCode: 'discussion_access_forbidden' });
            if (sourceKind === 'doc') expect(await execute('discussion.read', inherited.value.message.seq))
                .toMatchObject({ messages: [expect.objectContaining({ id: question.value.message.id })] });
            const metadata = await execute('discussion.get');
            expect(metadata).toMatchObject({ discussion: { id: discussionId } });
            expect(JSON.stringify(metadata)).not.toContain(privateText);
            const direct = await f.app.inject({ method: 'GET', url: DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', discussionId),
                headers: { authorization: `Bearer ${f.presentUserToken}` } });
            expect(direct.statusCode, direct.body).toBe(200);
            expect(direct.body).toContain(privateText);
            if (artifactId) await db.artifactGrant.create({ data: { principalKind: 'account' as const, artifactId, accountId: bob.id,
                accessLevel: 'view', createdByAccountId: f.account.id } });
            if (sourceSessionId) await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: sourceSessionId,
                createdByAccountId: f.account.id, accountId: bob.id, accessLevel: 'view' } });
            expect(await execute('discussion.read', 1)).toMatchObject({ messages: expect.arrayContaining([
                expect.objectContaining({ id: inherited.value.message.id })]) });
        } finally { await f.app.close(); }
    });

    it.each(['Host', 'E2EE Host', 'Session', 'Workflow', 'Session-origin Workflow', 'E2EE Session'] as const)('creates exactly the Prepare child at the real Session birth boundary using the unchanged admitted root (%s)', async callerKind => {
        const f = await fixture();
        try {
            const encrypted = callerKind === 'E2EE Session' || callerKind === 'E2EE Host';
            const host = callerKind === 'Host' || callerKind === 'E2EE Host';
            const workflow = callerKind === 'Workflow' || callerKind === 'Session-origin Workflow';
            const contentKeys = tweetnacl.box.keyPair();
            const contentKey = encrypted ? createMachineDataEncryptionKeyV1({ material: { type: 'dataKey', machineKey: contentKeys.secretKey },
                dataKeyPublicKey: contentKeys.publicKey, randomBytes: tweetnacl.randomBytes }) : undefined;
            if (contentKey) {
                await db.account.update({ where: { id: f.account.id }, data: {
                    encryptionMode: 'e2ee', ...createSignedAccountContentBinding(contentKeys.publicKey),
                } });
                const metadata = sealSessionStoredContent({ mode: 'e2ee',
                    ctx: { encryptionKey: contentKey.encryptionKey, encryptionVariant: 'dataKey' },
                    payload: decodePlainMachineStoredContent(f.machine.metadata) });
                if (metadata.t !== 'encrypted') throw new Error('Expected encrypted Prepare Machine');
                await db.machine.update({ where: { id: f.machine.id }, data: {
                    metadata: metadata.c, dataEncryptionKey: new Uint8Array(contentKey.dataEncryptionKey),
                } });
            }
            const serverId = await getOrCreateServerIdentityId();
            const created = await inTx(tx => createProjectSourceInTx(tx, f.account.id, { serverId,
                requestKey: randomUUID(), name: 'Prepare birth',
                repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                    repository: { nameWithOwner: 'example/prepare', cloneUrl: 'https://github.com/example/prepare.git' }, protocol: 'https' } }));
            if (!created.ok) throw new Error(created.error);
            const input = DeploymentPrepareInputV1Schema.parse({ projectSourceId: created.source.id, sourceRevision: created.source.revision,
                repository: { kind: 'github', deployment: 'https://github.com', repository: 'example/prepare' },
                baseCommit: 'a'.repeat(40), workspace: { kind: 'workspace-ref', serverId, id: 'prepare-workspace' },
                sessionDraft: { executionTarget: { serverId, machineId: f.machine.id },
                    directory: { kind: 'path', path: '/prepare' },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    title: 'Reviewed Prepare recipe', memoryEnabled: false,
                    modelSelection: { v: 1, ref: { agentTargetKey: 'prepare-codex', providerConnectionId: null, modelId: 'reviewed-model' }, updatedAt: 0 },
                    connectedServices: { v: 2, bindingsByServiceId: {
                        [buildQualifiedPluginContributionKey({ pluginId: 'happier.provider.openai', localId: 'openai' })]: {
                            source: 'connected', selection: 'profile', profileId: 'reviewed-profile',
                        },
                    } },
                    organizationPlacement: { folderId: null, tagIds: [] },
                    transcriptStorage: 'persisted', permissionMode: 'default' } });
            const caller = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
            await db.accessKey.create({ data: { accountId: f.account.id, machineId: f.machine.id, sessionId: caller.id, data: 'source' } });
            const sessionOrigin = SessionActionRpcOriginV1Schema.parse({ v: 1, caller: { kind: 'session', sessionId: caller.id,
                starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'prepare-turn', callerPermissionMode: 'default',
                causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' }, requestId: randomUUID() });
            let actionCaller: ActionExecutorContext['actionCaller'] = host ? { kind: 'host' } : sessionOrigin.caller;
            let workflowActionOrigin: { runId: string; requestId: string } | undefined;
            if (workflow) {
                const runId = randomUUID();
                const snapshot = await materializeWorkflowAcceptedSnapshotFixture({
                    definition: { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'wait', id: 'review',
                        document: { text: 'Prepare source', references: [], attachments: [] }, result: { kind: 'text' } }] },
                    context: { source: { kind: 'inline' }, inputs: {}, machineId: f.machine.id, executionTarget: { kind: 'session' },
                        workspaceTarget: { project: { machineId: f.machine.id, directory: '/prepare', checkoutRootPath: '/prepare' } },
                        origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
                });
                const accountCurrentness = await fetchAutomationAccountCurrentnessWitnessTx(db, f.account.id);
                if (!accountCurrentness) throw new Error('prepare_workflow_currentness_unavailable');
                await admitWorkflowRun({ accountId: f.account.id, machineId: f.machine.id, runId,
                    accountCurrentness, origin: { kind: 'direct',
                        ...(callerKind === 'Session-origin Workflow' ? { originSessionId: caller.id } : {}) },
                    acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
                        binding: { v: 1, purpose: 'accepted_snapshot', accountId: f.account.id, runId }, acceptedSnapshot: snapshot })) });
                const claim = await claimAutomationRun({ accountId: f.account.id, machineId: f.machine.id, leaseDurationMs: 30_000, scope: 'workflow' });
                expect(claim.run?.id).toBe(runId);
                workflowActionOrigin = { runId, requestId: sessionOrigin.requestId };
                actionCaller = { kind: 'workflowRun', runId, authorization: snapshot.authorization };
            }
            const origin = workflowActionOrigin ?? sessionOrigin;
            const buildEnvelope = (rootInput: typeof input) => encrypted
                ? sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: { serverIdentityId: serverId, accountId: f.account.id,
                    actionId: 'deployments.prepare', requestId: origin.requestId,
                    target: { kind: 'machine', machineId: f.machine.id }, authentication: { kind: 'account', tokenEpoch: 0 } },
                    input: rootInput, material: { type: 'dataKey', machineKey: contentKeys.secretKey }, randomBytes: tweetnacl.randomBytes })
                : ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: origin.requestId,
                    target: { kind: 'machine', machineId: f.machine.id }, input: rootInput });
            const envelope = buildEnvelope(input);
            const source = { machineId: f.machine.id, installationId: f.machine.installationId! };
            const minted = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('deployments.prepare'),
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: { v: 1, machineId: f.machine.id, envelope,
                    ...(host ? {} : workflowActionOrigin ? { workflowActionOrigin } : { sessionActionOrigin: sessionOrigin, sessionActionSource: source }),
                    ...(!host ? { installationProof: signMachineInstallationProof({ privateKey: f.keyPair.secretKey, payload: { version: 1,
                        accountId: f.account.id, ...source, externalActionOrigin: { homeId: serverId, actionId: 'deployments.prepare',
                            requestId: origin.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } }) } : {}) } });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            const identity = deriveDeploymentPrepareSessionCreationIdentityV1(authorization.binding);
            if (!identity) throw new Error('missing_prepare_child_identity');
            if (workflowActionOrigin) {
                for (const foreign of [
                    { ...workflowActionOrigin, runId: randomUUID() },
                    { ...workflowActionOrigin, requestId: randomUUID() },
                ]) {
                    const refused = await f.app.inject({ method: 'POST',
                        url: bindExternalActionExecutionAuthorizationHttpPathV1('deployments.prepare'),
                        headers: { authorization: `Bearer ${f.presentUserToken}` },
                        payload: { v: 1, machineId: f.machine.id, envelope, workflowActionOrigin: foreign,
                            installationProof: signMachineInstallationProof({ privateKey: f.keyPair.secretKey,
                                payload: { version: 1, accountId: f.account.id, ...source, externalActionOrigin: {
                                    homeId: serverId, actionId: 'deployments.prepare', requestId: envelope.requestId!,
                                    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                                    origin: foreign.requestId === envelope.requestId ? foreign : workflowActionOrigin } } }) } });
                    if (foreign.requestId !== envelope.requestId) {
                        expect(refused.statusCode, refused.body).toBe(400);
                        expect(refused.json()).toMatchObject({ error: 'invalid_request', code: 'invalid_envelope' });
                    } else {
                        expect(refused.statusCode, refused.body).toBe(403);
                        expect(refused.json()).toMatchObject({ error: 'credential_scope_denied' });
                    }
                }
            }
            const spawn = SessionSpawnNewMachineActionInputV2Schema.parse(materializeSessionCreationActionInput('session.spawn_new',
                deriveDeploymentPrepareSessionSpawnInputV1(input), { actionRequestId: identity.requestId }));
            const prepared = buildSessionSpawnNewArgs(admitSessionSpawnNewActionInputV2(spawn), { serverId, runtimeAccountId: f.account.id,
                authority: host ? 'present_user' : 'account_automation', surface: host ? 'ui' : 'agent',
                defaultSessionId: !host && callerKind !== 'Workflow' ? caller.id : null,
                actionRequestId: identity.requestId, ...(!host ? { agentStartWorkDepth: 1 } : {}),
                actionCaller, externalActionExecutionAuthorization: authorization });
            if (!prepared.ok) throw new Error('missing_real_spawn_arguments');
            const { args } = prepared;
            const sessionContent = contentKey ? sealSessionStoredContent({ mode: 'e2ee',
                ctx: { encryptionKey: contentKey.encryptionKey, encryptionVariant: 'dataKey' }, payload: { v: 1 } })
                : { t: 'plain' as const, v: { v: 1 } };
            expect(args.sessionCreationTag).toBe(identity.sessionCreationTag);
            const body = { tag: args.sessionCreationTag, metadataLayoutVersion: 1, encryptionMode: encrypted ? 'e2ee' : 'plain',
                sharedMetadata: { ciphertext: sessionContent.t === 'encrypted' ? sessionContent.c : JSON.stringify(sessionContent.v) },
                ownerMetadata: encrypted ? sealSessionOwnerMetadataEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: { type: 'dataKey', machineKey: contentKeys.secretKey }, ownerMetadata: { v: 1 },
                    randomBytes: tweetnacl.randomBytes }) : sessionContent,
                dataEncryptionKey: contentKey ? encodeBase64(contentKey.dataEncryptionKey, 'base64') : null,
                ...(args.originKind === undefined ? {} : { originKind: args.originKind }),
                ...(args.originSessionId === undefined ? {} : { originSessionId: args.originSessionId }),
                ...(args.originRunId === undefined ? {} : { originRunId: args.originRunId }),
                ...(args.workDepth === undefined ? {} : { workDepth: args.workDepth }) };
            const machineAdmission = { machineId: f.machine.id, installationId: f.machine.installationId!, actorAccountId: f.account.id,
                custodianAccountId: f.machine.accountId, role: 'manage' as const, encryptionMode: encrypted ? 'e2ee' as const : 'plain' as const };
            const method = `${f.machine.id}:${RPC_METHODS.SESSION_SPAWN_NEW}`;
            const reviewedChild = { actionId: 'session.spawn_new' as const, role: DEPLOYMENT_PREPARE_SESSION_CHILD_ROLE_V1,
                inputDigest: computeActionInputApprovalDigestV1('session.spawn_new', spawn) };
            const makeProof = (requestBody: Readonly<Record<string, unknown>>, params: SessionActionChildCreationProofV1['sourceExecution']['params'] = encrypted ? undefined : spawn,
                admission = machineAdmission, requestId = identity.requestId, originalActionEnvelope = envelope): SessionActionChildCreationProofV1 => {
                const sourceExecution = { method, requestId, ...(params === undefined ? {} : { params }), originalActionEnvelope,
                    externalActionExecution: { v: 1 as const, authorization, effectActionId: 'session.spawn_new', reviewedChild,
                        target: authorization.binding.target, installationId: f.machine.installationId!,
                        machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: authorization.token,
                            effectActionId: 'session.spawn_new', target: authorization.binding.target, reviewedChild,
                            installationId: f.machine.installationId!, method, requestId, ...(params === undefined ? {} : { params }),
                            privateKey: f.keyPair.secretKey }) } };
                return { v: 1, machineAdmission: admission, sourceExecution, proof: signMachineInstallationProof({
                    privateKey: f.keyPair.secretKey,
                    payload: buildSessionActionChildCreationProofPayloadV1({ machineAdmission: admission, sourceExecution, body: requestBody }) }) };
            };
            const send = (payload: unknown) => f.app.inject({ method: 'POST', url: '/v1/sessions',
                headers: { authorization: `Bearer ${f.presentUserToken}`, 'content-type': 'application/json', 'x-happier-account-stored-content-protocol': '2',
                    [SESSION_CREATION_AUTHORIZATION_HEADER_V1]: authorization.token }, payload: JSON.stringify(payload) });
            const rootOnly = await send(body);
            expect(rootOnly.statusCode, rootOnly.body).toBe(401);
            expect(rootOnly.json()).toMatchObject({ error: 'invalid_token' });
            const foreignOrigin = !workflow ? { ...body, ...(host ? { originKind: 'session' } : {}), originSessionId: 'cmvforeignparent' }
                : { ...body, originRunId: randomUUID() };
            const secondChild = { ...body, tag: randomUUID() };
            const { executionTarget: _omittedExecutionTarget, ...spawnWithoutExecutionTarget } = spawn;
            if (!encrypted) {
                const omittedTarget = await send({ ...body, creationAuthorizationProof: makeProof(body, spawnWithoutExecutionTarget) });
                expect(omittedTarget.statusCode, omittedTarget.body).toBe(401);
            }
            const forged = makeProof(body);
            forged.proof = signMachineInstallationProof({ privateKey: installationKeyPairFixture().secretKey,
                payload: buildSessionActionChildCreationProofPayloadV1({ machineAdmission, sourceExecution: forged.sourceExecution, body }) });
            const own = makeProof(body), otherComputer = installationKeyPairFixture();
            const fromOtherComputer = (installationId: string): SessionActionChildCreationProofV1['sourceExecution'] => {
                const { method, requestId, params, externalActionExecution } = own.sourceExecution;
                return { ...own.sourceExecution, externalActionExecution: { ...externalActionExecution, installationId,
                    machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: authorization.token,
                        effectActionId: 'session.spawn_new', target: externalActionExecution.target, reviewedChild, installationId,
                        method, requestId, ...(params === undefined ? {} : { params }), privateKey: otherComputer.secretKey }) } };
            };
            // Another computer's source execution, even when this computer signs the creation over it.
            const foreignSource = fromOtherComputer(randomUUID());
            const foreign = await send({ ...body, creationAuthorizationProof: { ...own, sourceExecution: foreignSource,
                proof: signMachineInstallationProof({ privateKey: f.keyPair.secretKey,
                    payload: buildSessionActionChildCreationProofPayloadV1({ machineAdmission, sourceExecution: foreignSource, body }) }) } });
            expect(foreign.statusCode, foreign.body).toBe(400);
            for (const payload of [
                { ...body, creationAuthorizationProof: forged },
                // A source execution exchanged after the creation was signed.
                { ...body, creationAuthorizationProof: { ...own, sourceExecution: fromOtherComputer(f.machine.installationId!) } },
                { ...foreignOrigin, creationAuthorizationProof: makeProof(foreignOrigin) },
                ...(workflowActionOrigin ? [{ ...body, originSessionId: 'cmvforeignparent',
                    creationAuthorizationProof: makeProof({ ...body, originSessionId: 'cmvforeignparent' }) }] : []),
                { ...secondChild, creationAuthorizationProof: makeProof(secondChild) },
                { ...body, creationAuthorizationProof: makeProof(body, spawn, { ...machineAdmission, custodianAccountId: randomUUID() }) },
                { ...body, creationAuthorizationProof: makeProof(body, spawn, { ...machineAdmission, installationId: randomUUID() }) },
                { ...body, creationAuthorizationProof: makeProof(body, { ...spawn, executionTarget: { ...spawn.executionTarget, serverId: 'foreign-home' } }) },
                { ...body, creationAuthorizationProof: makeProof(body, spawn, machineAdmission, identity.requestId,
                    buildEnvelope({ ...input, workspace: { ...input.workspace, id: 'foreign-workspace' } })) },
                { ...body, creationAuthorizationProof: makeProof(body, spawn, machineAdmission, randomUUID()) },
                ...(!encrypted ? [{ ...body, creationAuthorizationProof: makeProof(body, 'opaque-child-input') }] : []),
                { ...body, creationAuthorizationProof: makeProof(body, { ...spawn, initialInput: { text: 'different brief' } }) },
                ...(!encrypted ? [{ ...body, creationAuthorizationProof: makeProof(body, { ...spawn, memoryEnabled: true }) }] : []),
                ...(!encrypted ? [{ ...body, creationAuthorizationProof: makeProof(body, { ...spawn,
                    modelSelection: { ...spawn.modelSelection!, ref: { ...spawn.modelSelection!.ref, modelId: 'different-model' } } }) }] : []),
            ]) {
                const refused = await send(payload);
                expect(refused.statusCode, refused.body).toBe(401);
            }
            expect(await db.session.count({ where: { accountId: f.account.id } })).toBe(1);
            const proof = makeProof(body);
            if (encrypted) {
                expect(envelope).not.toHaveProperty('input');
                expect(proof.sourceExecution).not.toHaveProperty('params');
                expect(JSON.stringify(proof)).not.toContain(buildDeploymentPreparationBriefV1(input));
            }
            const response = await send({ ...body, creationAuthorizationProof: proof });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ created: true });
            const retry = await send({ ...body, creationAuthorizationProof: proof });
            expect(retry.statusCode, retry.body).toBe(200);
            expect(retry.json().session.id).toBe(response.json().session.id);
            expect(await db.session.count({ where: { accountId: f.account.id } })).toBe(2);
        } finally { await f.app.close(); }
    });

    it.each(['Person', 'Session', 'Encrypted Session'] as const)('creates only the reserved model Session using the original root and receiver proof (%s)', async caller => {
        const f = await fixture(undefined, [], false, undefined, { sessionDetail: true });
        try {
            const { body, proof, machineAdmission, sourceExecution, ref, send, sourceSession } =
                await createSignedDiscussionModelBirthFixture(f, caller !== 'Person', caller === 'Encrypted Session');
            expect((await send(body)).statusCode).toBe(401);
            for (const tampered of [
                { ...body, tag: 'unreviewed-session', creationAuthorizationProof: proof },
                { ...body, creationAuthorizationProof: { ...proof, machineAdmission: { ...machineAdmission, machineId: randomUUID() } } },
                { ...body, creationAuthorizationProof: { ...proof, sourceExecution: { ...sourceExecution, requestId: randomUUID() } } },
                { ...body, discussionParticipant: { ...ref, participantSlotId: 'other-slot' }, creationAuthorizationProof: proof },
            ]) expect([400, 401]).toContain((await send(tampered)).statusCode);
            expect(await db.session.count({ where: { accountId: f.account.id } })).toBe(sourceSession ? 1 : 0);
            const response = await send({ ...body, creationAuthorizationProof: proof });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ created: true });
            const row = await db.discussionParticipant.findUniqueOrThrow({ where: { discussionId_participantSlotId: ref } });
            expect(row.sessionId).toBeTruthy();
            expect(await db.session.findUniqueOrThrow({ where: { id: row.sessionId! } })).toMatchObject({
                accountId: f.account.id, originKind: 'discussion', originDiscussionId: ref.discussionId,
                originDiscussionParticipantSlotId: ref.participantSlotId });
            const reopen = await f.app.inject({ method: 'GET', url: `/v2/sessions/${row.sessionId}`,
                headers: { authorization: `Bearer ${f.presentUserToken}`, 'x-happier-account-stored-content-protocol': '2' } });
            expect(reopen.statusCode, reopen.body).toBe(200);
            expect(reopen.json()).toMatchObject({ session: { id: row.sessionId, origin: { kind: 'discussion', discussionParticipant: ref } } });
            await db.discussionParticipant.update({ where: { discussionId_participantSlotId: ref }, data: { removedAt: new Date() } });
            expect((await send({ ...body, creationAuthorizationProof: proof })).statusCode).toBe(401);
        } finally { await f.app.close(); }
    });

    const discussionId = 'independent-discussion';
    const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Independent resource' }] };
    const grant = { principal: { kind: 'account' as const, accountId: 'chosen-person' }, accessLevel: 'view' as const };

    it.each(['discussion.post', 'discussion.reply'] as const)('commits verified scoped %s once through the native writer', async actionId => {
        const f = await fixture(actionId, [], false, undefined, { accountScopedToken: true });
        try {
            const createThread = async (accountId: string) => {
                const created = await createDiscussion({ actorAccountId: accountId,
                    authentication: createPresentUserSessionAccessAuthentication(), request: buildDiscussionMutationRequestBodyV1({
                        kind: 'create', creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Scoped message' } },
                        firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] },
                    }) });
                if (!created.ok) throw new Error(created.error);
                return created.value;
            };
            const own = await createThread(f.account.id);
            const stranger = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
            const foreign = await createThread(stranger.id);
            const localId = randomUUID();
            const destination = own.discussion.id;
            const replyTarget = actionId === 'discussion.reply' ? { kind: 'message' as const, messageId: own.firstMessage.id } : undefined;
            const input = { discussionId: destination, localId, content, ...(replyTarget ? { replyTarget } : {}) };
            const authorization = await f.mint(actionId, input);
            const { method, path, body } = bindHomeDomainHttpRequestV1({ transport: getActionSpec(actionId).serverTransport!,
                inputSchema: discussionActionHttpWireInputSchemaV1(actionId), input: {
                    discussionId: destination, ...buildDiscussionMutationRequestBodyV1({ kind: 'post', localId,
                        content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [],
                        ...(replyTarget ? { replyTarget } : {}) }),
                } });
            const signedPost = (url: string, signedPath = url) => f.app.inject({ method, url, payload: JSON.stringify(body), headers: {
                'content-type': 'application/json', 'x-happier-account-stored-content-protocol': '2',
                ...createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId: actionId, target: authorization.binding.target,
                    installationId: f.machine.installationId!, method, path: signedPath, body, privateKey: f.keyPair.secretKey }),
            } });
            const raw = await f.app.inject({ method, url: path, payload: JSON.stringify(body), headers: {
                authorization: `Bearer ${f.pat.token}`, 'content-type': 'application/json', 'x-happier-account-stored-content-protocol': '2',
            } });
            expect(raw.statusCode).toBe(403);
            expect(await db.discussionMessage.count({ where: { discussionId: destination, localId } })).toBe(0);

            const foreignPath = DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', foreign.discussion.id);
            const denied = await signedPost(foreignPath, path);
            expect(denied.statusCode, denied.body).toBe(401);
            const foreignOwner = await signedPost(foreignPath);
            expect(foreignOwner.statusCode, foreignOwner.body).toBe(400);
            expect(foreignOwner.json()).toEqual({ error: 'discussion_publication_context_unavailable' });
            expect(await db.discussionMessage.count({ where: { discussionId: foreign.discussion.id, localId } })).toBe(0);

            const posted = await signedPost(path);
            expect(posted.statusCode, posted.body).toBe(200);
            const message = posted.json().message;
            expect(message).toMatchObject({ discussionId: destination, authorAccountId: f.account.id, producerV1: null });
            if (replyTarget) expect(message.replyTarget).toEqual(replyTarget);
            const replayed = await signedPost(path);
            expect(replayed.statusCode, replayed.body).toBe(200);
            expect(replayed.json().message.id).toBe(message.id);
            expect(await db.discussionMessage.count({ where: { discussionId: destination, localId } })).toBe(1);
        } finally { await f.app.close(); }
    });

    it('lets a Second opinion read the record of whom the person shares with, for the item it shares alone', async () => {
        const f = await fixture('discussion.second_opinion.start');
        const source = { kind: 'session' as const, message: { kind: 'session' as const,
            session: { serverId: 'home-1', sessionId: 'cmv3sourceopinion' }, messageId: 'answer-1' } };
        const read = (kind: ItemShareKindV1) => ({ method: 'GET', path: `/v1/kv/${encodeURIComponent(buildItemSharesKvKeyV1(kind))}` });
        try {
            const authorization = await f.mint('discussion.second_opinion.start', { intent: 'preview', source, title: 'Review', question: 'Please check',
                reviewers: [], retry: { creationLocalId: 'create-opinion', quoteLocalId: 'quote-opinion', questionLocalId: 'ask-opinion' } }, true);
            for (const effect of ['discussion.create', 'discussion.invite'] as const) {
                expect(await f.verify(authorization, read('discussion'), effect), effect).not.toBeNull();
                expect(await f.verify(authorization, read('artifact'), effect), effect).toBeNull();
            }
            expect(await f.verify(authorization, read('artifact'), 'artifact.access.grants.set')).not.toBeNull();
            expect(await f.verify(authorization, read('discussion'), 'discussion.post')).toBeNull();
            expect(await f.verify(authorization, read('discussion'))).toBeNull();
        } finally { await f.app.close(); }
    });

    it('lets a change of who can see a Project keep the record of that choice, and nothing else', async () => {
        const f = await fixture('projects.sources.update');
        const path = (kind: ItemShareKindV1) => `/v1/kv/${encodeURIComponent(buildItemSharesKvKeyV1(kind))}`;
        const write = (kind: ItemShareKindV1) => ({ method: 'POST', path: '/v1/kv', body: { mutations: [{ key: buildItemSharesKvKeyV1(kind), value: 'sealed', version: -1 }] } });
        try {
            const authorization = await f.mint('projects.sources.update', { serverId: await getOrCreateServerIdentityId(), sourceId: 'project-1', expectedRevision: 1,
                patch: { audience: [{ principal: { kind: 'account', accountId: 'chosen-person' }, level: 'view' }] } }, true);
            expect(await f.verify(authorization, { method: 'GET', path: path('artifact') })).not.toBeNull();
            expect(await f.verify(authorization, write('artifact'))).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: path('task') })).toBeNull();
            expect(await f.verify(authorization, write('task'))).toBeNull();
        } finally { await f.app.close(); }
    });

    it('lets a change of who may deploy an Environment keep the record of that choice, and nothing else', async () => {
        const f = await fixture('deployments.environments.update');
        const path = (kind: ItemShareKindV1) => `/v1/kv/${encodeURIComponent(buildItemSharesKvKeyV1(kind))}`;
        const write = (kind: ItemShareKindV1) => ({ method: 'POST', path: '/v1/kv', body: { mutations: [{ key: buildItemSharesKvKeyV1(kind), value: 'sealed', version: -1 }] } });
        try {
            const authorization = await f.mint('deployments.environments.update', { serverId: await getOrCreateServerIdentityId(),
                environmentId: 'environment-1', expectedRevision: 1,
                contentArtifactId: 'environment-content-1', contentHeaderVersion: 1, contentBodyVersion: 1,
                patch: { deployerMode: 'chosen', deployerPrincipals: [{ kind: 'account', accountId: 'chosen-person' }] } }, true);
            expect(await f.verify(authorization, { method: 'GET', path: path('artifact') })).not.toBeNull();
            expect(await f.verify(authorization, write('artifact'))).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: path('task') })).toBeNull();
            expect(await f.verify(authorization, write('task'))).toBeNull();
        } finally { await f.app.close(); }
    });

    it('admits signed participant preparation only for the selected Discussion', async () => {
        const f = await fixture(undefined, [], false, undefined, { accountScopedToken: true });
        try {
            const invite = await f.mint('discussion.invite', { discussionId,
                participant: { kind: 'session', sessionId: 'invited-session' } }, true);
            const list = await f.mint('discussion.participants.list', { discussionId });
            const detail = bindDiscussionActionHttpRequestV1('discussion.get', { discussionId }).path;
            const roster = bindDiscussionActionHttpRequestV1('discussion.participants.list', { discussionId }).path;
            for (const authorization of [invite, list]) {
                expect(await f.verify(authorization, { method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 })).not.toBeNull();
                expect(await f.verify(authorization, { method: 'GET', path: detail, routeInput: { discussionId } })).not.toBeNull();
                expect(await f.verify(authorization, { method: 'GET', path: detail,
                    routeInput: { discussionId: 'another-discussion' } })).toBeNull();
                expect(await f.verify(authorization, { method: 'GET', path:
                    bindDiscussionActionHttpRequestV1('discussion.get', { discussionId: 'another-discussion' }).path })).toBeNull();
                expect(await f.verify(authorization, { method: 'GET', path: '/v2/account/settings' })).toBeNull();
            }
            expect(await f.verify(invite, { method: 'GET', path: roster, routeInput: { discussionId } })).not.toBeNull();
            expect(await f.verify(invite, { method: 'GET', path: `${roster}?extra=1`, routeInput: { discussionId } })).toBeNull();
            expect(await f.verify(invite, { method: 'GET', path: roster,
                routeInput: { discussionId: 'another-discussion' } })).toBeNull();
        } finally { await f.app.close(); }
    });

    it('admits a colleague-hosted reviewer only for the Session that signed the encrypted Account preview', async () => {
        const f = await fixture();
        try {
            const { sourceSession, sourceExecution } = await createSignedDiscussionModelBirthFixture(f, true, true);
            if (!sourceSession) throw new Error('Expected the signed asking Session');
            const { authorization } = sourceExecution.externalActionExecution;
            const homeId = authorization.binding.serverIdentityId;
            const coworker = await db.account.create({ data: { encryptionMode: 'plain' } });
            await makeShareEligibleForTest(f.account.id, coworker.id);
            const reviewerMachine = await db.machine.create({ data: { ...f.machine, id: randomUUID(),
                accountId: coworker.id, installationId: randomUUID(), active: true,
                operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1 } });
            expect(await inTx(tx => setMachineAccessGrantInTx(tx, { actorAccountId: coworker.id, machineId: reviewerMachine.id,
                principal: { kind: 'account', accountId: f.account.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
            const sibling = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(),
                encryptionMode: 'plain', metadata: '{}' } });
            await db.accessKey.create({ data: { accountId: f.account.id, machineId: f.machine.id, sessionId: sibling.id, data: 'source' } });
            for (const sessionId of [sourceSession.id, sibling.id]) {
                await db.session.update({ where: { id: sessionId }, data: { runtimeMachineTarget: {
                    homeId, accountId: f.account.id, sessionId, machineId: f.machine.id, installationId: f.machine.installationId!,
                } } });
            }
            const answer = await db.sessionMessage.create({ data: { sessionId: sourceSession.id, seq: 1, messageRole: 'agent',
                content: { t: 'plain', v: { role: 'agent', content: { type: 'text', text: 'Original source' } } } } });
            const preview = (publisherSessionId: string) => {
                const method = 'POST';
                const path = DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1;
                const body = { publisherSessionId, source: { kind: 'session', message: { kind: 'session',
                    session: { serverId: homeId, sessionId: sourceSession.id }, messageId: answer.id } },
                    reviewers: [{ participantSlotId: 'approved-seat', selection: { kind: 'model', launch: {
                        executionTarget: { serverId: homeId, machineId: reviewerMachine.id }, directory: { kind: 'path', path: '/review' },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    } } }] };
                return f.app.inject({ method, url: path, payload: JSON.stringify(body), headers: {
                    'content-type': 'application/json', 'x-happier-account-stored-content-protocol': '2',
                    ...createExternalActionAuthorizedRequestHeaders({ authorization, effectActionId: 'discussion.second_opinion.start',
                        target: authorization.binding.target, installationId: f.machine.installationId!, method, path, body,
                        privateKey: f.keyPair.secretKey }),
                } });
            };
            const original = await preview(sourceSession.id);
            expect(original.statusCode, original.body).toBe(200);
            expect(original.json()).toMatchObject({ ok: true, value: { requesterAppStartsReviewers: true,
                publisher: { sessionId: sourceSession.id }, reviewers: [{ disclosure: { ok: true } }] } });
            const substituted = await preview(sibling.id);
            expect(substituted.statusCode, substituted.body).toBe(200);
            expect(substituted.json()).toMatchObject({ ok: true, value: {
                reviewers: [{ disclosure: { ok: false, reason: 'destination_runtime_not_allowed' } }] } });
            expect(substituted.json().value).not.toHaveProperty('requesterAppStartsReviewers');
        } finally { await f.app.close(); }
    });

    it('spends a Second opinion root only on its consumed preview and Discussion effects', async () => {
        const f = await fixture('discussion.second_opinion.start', ['cmv3sourceopinion']);
        const source = { kind: 'session' as const, message: { kind: 'session' as const,
            session: { serverId: 'home-1', sessionId: 'cmv3sourceopinion' }, messageId: 'answer-1' } };
        const input = { intent: 'preview', source, title: 'Review', question: 'Please check', reviewers: [],
            retry: { creationLocalId: 'create-opinion', quoteLocalId: 'quote-opinion', questionLocalId: 'ask-opinion' } };
        const creation = buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: 'create-opinion',
            titleContent: { t: 'plain', v: { v: 1, title: 'Review' } },
            firstMessage: { localId: 'quote-opinion', content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] } });
        const post = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: 'ask-opinion',
            content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] });
        try {
            const authorization = await f.mint('discussion.second_opinion.start', input, true);
            const previewBody = { source, reviewers: [] };
            expect(await f.verify(authorization, { method: 'POST', path: DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1,
                body: previewBody, routeInput: previewBody })).not.toBeNull();
            expect(await f.verify(authorization, { method: 'POST', path: DISCUSSION_SECOND_OPINION_PREVIEW_HTTP_PATH_V1,
                body: { ...previewBody, quote: 'private source' } })).toBeNull();
            for (const c of [
                { effect: 'discussion.create', wire: creation },
                { effect: 'discussion.post', wire: { discussionId, ...post } },
                { effect: 'discussion.invite', wire: { discussionId,
                    participant: { kind: 'session', sessionId: 'cmv3revieweropinion' }, answerPolicy: 'when_addressed' } },
                { effect: 'discussion.participants.list', wire: { discussionId } },
            ] as const) {
                const request = bindHomeDomainHttpRequestV1({ transport: getActionSpec(c.effect).serverTransport!,
                    inputSchema: discussionActionHttpWireInputSchemaV1(c.effect), input: c.wire });
                expect(await f.verify(authorization, { ...request, routeInput: c.wire }, c.effect), c.effect).not.toBeNull();
                expect(await f.verify(authorization, { ...request, method: 'DELETE', routeInput: c.wire }, c.effect), c.effect).toBeNull();
            }
            const detail = DISCUSSION_HTTP_PATHS_V1.discussion.replace(':discussionId', discussionId);
            for (const effect of ['discussion.invite', 'discussion.participants.list']) {
                expect(await f.verify(authorization, { method: 'GET', path: detail, routeInput: { discussionId } }, effect)).not.toBeNull();
                expect(await f.verify(authorization, { method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 }, effect)).not.toBeNull();
            }
            const roster = bindDiscussionActionHttpRequestV1('discussion.participants.list', { discussionId }).path;
            expect(await f.verify(authorization, { method: 'GET', path: roster, routeInput: { discussionId } }, 'discussion.invite')).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: roster,
                routeInput: { discussionId: 'another-discussion' } }, 'discussion.invite')).toBeNull();
            for (const effect of ['discussion.rename', 'discussion.access.grants.set', 'discussion.reply', 'artifact.update', 'doc.edit.accept']) {
                expect(await f.verify(authorization, { method: 'GET', path: detail }, effect), effect).toBeNull();
            }
            expect(await f.verify(authorization, { method: 'GET', path: '/v2/account/settings' })).toBeNull();
            const sourceGrant = { sessionId: source.message.session.sessionId, subject: { kind: 'account', accountId: 'chosen-person' },
                accessLevel: 'view', canApprovePermissions: false };
            const spec = getActionSpec('session.access.grant.set');
            const grantRequest = bindHomeDomainHttpRequestV1({ transport: spec.serverTransport!, inputSchema: spec.inputSchema, input: sourceGrant });
            expect(await f.verify(authorization, { ...grantRequest, routeInput: sourceGrant,
                sessionRouteTarget: { kind: 'session', sessionId: sourceGrant.sessionId, actionId: 'session.access.grant.set' } },
                'session.access.grant.set')).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: `/v2/sessions/${sourceGrant.sessionId}`,
                sessionRouteTarget: { kind: 'session', sessionId: sourceGrant.sessionId, actionId: 'session.transcript.get' } })).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: `/v1/sessions/${sourceGrant.sessionId}/messages?scope=main&roles=agent&limit=100`,
                sessionRouteTarget: { kind: 'session', sessionId: sourceGrant.sessionId, actionId: 'session.transcript.get' } })).not.toBeNull();
            for (const denied of [
                { path: `/v2/sessions/${sourceGrant.sessionId}/messages/replies/pending`, actionId: 'session.transcript.get' },
                { path: `/v1/sessions/${sourceGrant.sessionId}/access/grants`, actionId: 'session.access.grants.list' },
            ] as const) {
                expect(await f.verify(authorization, { method: 'GET', path: denied.path,
                    sessionRouteTarget: { kind: 'session', sessionId: sourceGrant.sessionId, actionId: denied.actionId } })).toBeNull();
            }
        } finally { await f.app.close(); }
    });

    it('retains a Second opinion Doc grant under its original signed root and exact Artifact codecs', async () => {
        const f = await fixture('discussion.second_opinion.start');
        const artifactId = 'source-doc';
        const source = { kind: 'doc_passage', passage: { ref: { kind: 'doc', artifactId, serverId: 'home-1' },
            revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 7 }, quote: 'Passage' } };
        const input = { intent: 'preview', source, title: 'Review', question: 'Check this', reviewers: [],
            retry: { creationLocalId: 'create-doc-opinion', quoteLocalId: 'quote-doc-opinion', questionLocalId: 'ask-doc-opinion' } };
        const grantBody = ArtifactAccessGrantSetInputV1Schema.parse({ artifactId,
            principal: { kind: 'account', accountId: 'chosen-person' }, accessLevel: 'view' });
        const commit = ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse({ artifactId,
            expectedDataEncryptionKey: encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1)), recipientKeyEnvelopes: [] });
        try {
            const authorization = await f.mint('discussion.second_opinion.start', input, true);
            for (const effect of ['artifact.get', 'artifact.access.grants.set']) {
                for (const request of [
                    { method: 'GET', path: `/v1/artifacts/${artifactId}`, routeInput: { id: artifactId } },
                    { method: 'GET', path: '/v1/account/encryption/currentness', routeInput: {} },
                    { method: 'GET', path: `/v1/artifacts/${artifactId}/access/recipients`, routeInput: { id: artifactId } },
                    { method: 'POST', path: `/v1/artifacts/${artifactId}/access/key-envelopes`, body: commit, routeInput: { id: artifactId, ...commit } },
                ]) expect(await f.verify(authorization, request, effect), `${effect}: ${request.path}`).not.toBeNull();
            }
            const grant = { method: 'PUT', path: `/v1/artifacts/${artifactId}/access/grants`, body: grantBody,
                routeInput: { id: artifactId, ...grantBody } };
            expect(await f.verify(authorization, grant, 'artifact.access.grants.set')).not.toBeNull();
            expect(await f.verify(authorization, grant, 'artifact.get')).toBeNull();
            expect(await f.verify(authorization, { ...grant, body: { ...grantBody, artifactId: 'another-doc' } }, 'artifact.access.grants.set')).toBeNull();
            expect(await f.verify(authorization, { ...grant, body: { ...grantBody, unreviewed: true } }, 'artifact.access.grants.set')).toBeNull();
            expect(await f.verify(authorization, { ...grant, method: 'DELETE' }, 'artifact.access.grants.remove')).toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/artifacts' }, 'artifact.get')).toBeNull();
        } finally { await f.app.close(); }
    });

    it.each(['doc.comment.reply', 'doc.edit.propose'] as const)(
        'spends only the %s root credential on its consumed Discussion effects', async actionId => {
        const f = await fixture(actionId, [], false, undefined, { accountScopedToken: true });
        const target = { ref: { kind: 'doc', artifactId: 'doc-1' }, revision: { headerVersion: 1, bodyVersion: 1 },
            range: { start: 0, end: 7 }, quote: 'Passage' };
        const input = actionId === 'doc.comment.reply' ? { target, localId: 'comment-1', content }
            : { target, discussionRef: { serverId: 'home-1', discussionId }, localId: 'proposal-1',
                baseRevision: target.revision, before: target.quote, after: 'Replacement', reason: 'Clarify' };
        const post = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: 'post-retry',
            content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] });
        const creation = buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: 'doc-comment-retry',
            titleContent: { t: 'plain', v: { v: 1, title: 'Document comments' } },
            firstMessage: { localId: 'post-retry', content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] } });
        const cases = [
            { effect: 'discussion.read', wire: { discussionId, beforeSeq: 12 } },
            { effect: 'discussion.participants.list', wire: { discussionId } },
            { effect: 'discussion.post', wire: { discussionId, ...post } },
            { effect: 'discussion.reply', wire: { discussionId, ...post,
                replyTarget: { kind: 'message', messageId: 'parent-1' } } },
            ...(actionId === 'doc.comment.reply' ? [{ effect: 'discussion.create', wire: creation } as const] : []),
        ] as const;
        try {
            const authorization = await f.mint(actionId, input);
            const accountAuthorization = await f.mint(actionId, input, true);
            for (const c of cases) {
                const effect = c.effect as DiscussionActionIdV1;
                const request = bindHomeDomainHttpRequestV1({ transport: getActionSpec(effect).serverTransport!,
                    inputSchema: discussionActionHttpWireInputSchemaV1(effect), input: c.wire });
                expect(await f.verify(authorization, { ...request, routeInput: c.wire }, effect), effect).not.toBeNull();
                expect(await f.verify(accountAuthorization, { ...request, routeInput: c.wire }, effect), effect).not.toBeNull();
                expect(await f.verify(authorization, { ...request, method: 'DELETE', routeInput: c.wire }, effect), effect).toBeNull();
                expect(await f.verify(authorization, { ...request, path: `${request.path}?extra=true`, routeInput: c.wire }, effect), effect).toBeNull();
                expect(await f.verify(authorization, { method: 'GET', path: '/v1/features/authenticated' }, effect)).not.toBeNull();
            }
            const detail = DISCUSSION_HTTP_PATHS_V1.discussion.replace(':discussionId', discussionId);
            expect(await f.verify(authorization, { method: 'GET', path: detail }, 'discussion.post')).not.toBeNull();
            if (actionId === 'doc.comment.reply') {
                expect(await f.verify(authorization, { method: 'GET', path: '/v1/account/encryption/currentness' }, 'discussion.create')).not.toBeNull();
                expect(await f.verify(authorization, { method: 'GET', path:
                    `${DISCUSSION_HTTP_PATHS_V1.collection}?creationLocalId=doc-comment-retry&state=active` }, 'discussion.create')).not.toBeNull();
            } else {
                expect(await f.verify(authorization, { method: 'POST', path: DISCUSSION_HTTP_PATHS_V1.collection,
                    body: creation, routeInput: creation }, 'discussion.create')).toBeNull();
            }
            for (const effect of ['discussion.get', 'discussion.rename', 'discussion.access.grants.set',
                'artifact.update', 'doc.edit.accept', 'doc.edit.decline']) {
                expect(await f.verify(authorization, { method: 'GET', path: detail }, effect), effect).toBeNull();
            }
            expect(await f.verify(authorization, { method: 'GET', path: '/v2/account/settings' }, 'discussion.read')).toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path:
                DISCUSSION_HTTP_PATHS_V1.recipientCensus.replace(':discussionId', discussionId) }, 'discussion.create')).toBeNull();
            // Current root permissions and selected execution target are rechecked for every child spend.
            await auth.updateApiToken({ accountId: f.account.id, tokenId: f.pat.tokenId,
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] },
                    targets: { sessions: [], machines: ['another-machine'] } } });
            expect(await f.verify(authorization, { method: 'GET', path: detail }, 'discussion.read')).toBeNull();
            await auth.updateApiToken({ accountId: f.account.id, tokenId: f.pat.tokenId,
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['discussion.read'] },
                    targets: { sessions: [], machines: [f.machine.id] } } });
            expect(await f.verify(authorization, { method: 'GET', path: detail }, 'discussion.read')).toBeNull();
        } finally { await f.app.close(); }
    });

    it.each([['when_addressed', false], ['drafts_for_approval', true]] as const)(
        "an Agent's suggested edit of a document it was asked about, taking part as %s, asks its person first: %s", async (answerPolicy, asks) => {
        const f = await fixture();
        const authentication = createPresentUserSessionAccessAuthentication();
        const agent = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.accessKey.create({ data: { accountId: f.account.id, machineId: f.machine.id, sessionId: agent.id, data: 'source' } });
        const before = 'Check the log at 04:15.';
        const text = (value: string) => ({ v: 1 as const, parts: [{ t: 'text' as const, text: value }] });
        const doc = await createArtifact({ actorUserId: f.account.id, artifactId: randomUUID(),
            header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'markdown', title: 'Runbook' })),
            body: decodeBase64(encodePlainArtifactStoredContent({ body: before })),
            dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!doc.ok) throw new Error(doc.error);
        const serverId = await getOrCreateServerIdentityId();
        const revision = { headerVersion: doc.artifact.headerVersion, bodyVersion: doc.artifact.bodyVersion };
        const passage = { ref: { kind: 'doc' as const, artifactId: doc.artifact.id, serverId }, revision,
            range: { start: 0, end: before.length }, quote: before };
        const thread = await createDiscussion({ authentication, actorAccountId: f.account.id, request: DiscussionCreateRequestV1Schema.parse({
            creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Runbook' } }, firstMessage: { localId: randomUUID(),
                content: { t: 'plain', v: { kind: 'doc_passage_comment', passage, content: text('Please suggest 04:45') } },
                mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc: { ref: passage.ref, revision } } } }) });
        if (!thread.ok) throw new Error(thread.error);
        const discussionId = thread.value.discussion.id;
        expect(await inviteDiscussionParticipant({ authentication, actorAccountId: f.account.id, discussionId,
            request: { participant: { kind: 'session', sessionId: agent.id }, answerPolicy } })).toMatchObject({ ok: true });
        const target = { kind: 'machine' as const, machineId: f.machine.id };
        const origin = SessionActionRpcOriginV1Schema.parse({ v: 1, caller: { kind: 'session', sessionId: agent.id,
            starterDepth: 0, turnDepth: 0 }, sourceTurnId: 'asked-turn', callerPermissionMode: 'default',
            causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' }, requestId: randomUUID() });
        const input = { target: passage, discussionRef: { serverId, discussionId }, localId: 'suggested-edit',
            baseRevision: revision, before, after: 'Check the log at 04:45.', reason: 'Asked for' };
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId: origin.requestId, target, input });
        const source = { machineId: f.machine.id, installationId: f.machine.installationId! };
        const serverHttpBaseUrl = await f.app.listen({ port: 0, host: '127.0.0.1' });
        try {
            const minted = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1('doc.edit.propose'),
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: { v: 1, machineId: f.machine.id, envelope,
                    sessionActionOrigin: origin, sessionActionSource: source,
                    installationProof: signMachineInstallationProof({ privateKey: f.keyPair.secretKey, payload: { version: 1,
                        accountId: f.account.id, ...source, externalActionOrigin: { homeId: serverId, actionId: 'doc.edit.propose',
                            requestId: origin.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } }) } });
            expect(minted.statusCode, minted.body).toBe(200);
            const published: unknown[] = [];
            const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), actionAutomations: createEmptyActionAutomationPort(),
                ...createDiscussionActionDeps({ credentials: { token: f.presentUserToken, encryption: null }, serverId,
                    serverHttpBaseUrl, serverIdentityId: serverId, externalActionMachineInstallationId: f.machine.installationId!,
                    externalActionMachineRequestPrivateKey: f.keyPair.secretKey,
                    // The Session host's publisher is the next hop; here only whether the suggestion reaches it counts.
                    postAgentMessage: async request => { published.push(request); return { v: 1, ok: false, error: 'discussion_access_forbidden' }; } }) });
            const result = await executor.execute('doc.edit.propose', input, { surface: 'agent', serverId, serverIdentityId: serverId,
                runtimeAccountId: f.account.id, authority: 'account_automation', defaultSessionId: agent.id, defaultSessionMachineId: f.machine.id,
                actionCaller: origin.caller, actionRequestId: origin.requestId, approvalProfileId: null, callerPermissionMode: 'default',
                externalActionExecutionAuthorization: ExternalActionExecutionAuthorizationV1Schema.parse(minted.json()), externalActionTarget: target });
            expect(published, JSON.stringify(result)).toHaveLength(asks ? 0 : 1);
            // This host stores no approval request, so asking first ends exactly there.
            expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode: asks ? 'approvals_not_supported' : 'discussion_access_forbidden' });
        } finally { await f.app.close(); }
    }, 60_000);

    it('spends a signed doc.read root on its read-only Artifact codec without sibling authority', async () => {
        const f = await fixture('doc.read');
        try {
            const authorization = await f.mint('doc.read', { ref: { kind: 'doc', artifactId: 'doc-1', serverId: 'home-1' } });
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/features/authenticated' }), 'current original root').not.toBeNull();
            for (const request of [
                { method: 'GET', path: '/v1/artifacts/doc-1', routeInput: { id: 'doc-1' } },
                { method: 'GET', path: '/v1/account/encryption/currentness', routeInput: {} },
                { method: 'GET', path: '/v1/features/authenticated' },
            ]) {
                expect(await f.verify(authorization, request, 'artifact.get'), request.path).not.toBeNull();
            }
            for (const request of [
                { method: 'GET', path: '/v1/artifacts' },
                { method: 'GET', path: '/v1/artifacts/doc-1?extra=true' },
                { method: 'GET', path: '/v1/artifacts/doc-1/access/recipients' },
                { method: 'POST', path: '/v1/artifacts/doc-1', body: {} },
                { method: 'GET', path: '/v1/artifacts/doc-1', routeInput: { id: 'doc-2' } },
            ]) expect(await f.verify(authorization, request, 'artifact.get'), request.path).toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/artifacts/doc-1' }, 'artifact.update')).toBeNull();
            await auth.updateApiToken({ accountId: f.account.id, tokenId: f.pat.tokenId,
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['artifact.get'] },
                    targets: { sessions: [], machines: [f.machine.id] } } });
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/artifacts/doc-1' }, 'artifact.get')).toBeNull();
        } finally { await f.app.close(); }
    });

    it('bounds signed doc.read counts to active Doc-filtered lists without Discussion read authority', async () => {
        const f = await fixture('doc.read');
        try {
            const input = { ref: { kind: 'doc', artifactId: 'doc-1', serverId: 'home-1' } };
            const list = DiscussionListInputV1Schema.parse({ state: 'active', anchorDocArtifactId: 'doc-1' });
            const bind = (actionId: DiscussionActionIdV1, wire: unknown) => ({
                ...bindHomeDomainHttpRequestV1({ transport: getActionSpec(actionId).serverTransport!,
                    inputSchema: discussionActionHttpWireInputSchemaV1(actionId), input: wire }), routeInput: wire,
            });
            const authorization = await f.mint('doc.read', input);
            for (const request of [
                { effect: 'discussion.list', ...bind('discussion.list', list) },
                { effect: 'discussion.list', ...bind('discussion.list', { ...list, cursor: 'next-page' }) },
                { effect: 'discussion.list', method: 'GET', path: '/v1/features/authenticated' },
            ]) expect(await f.verify(authorization, request, request.effect), request.path).not.toBeNull();
            for (const request of [
                { effect: 'discussion.list', ...bind('discussion.list', { state: 'active' }) },
                { effect: 'discussion.list', method: 'GET', path: bind('discussion.list', list).path.replace('state=active', 'state=archived'),
                    routeInput: { ...list, state: 'archived' } },
                { effect: 'discussion.list', ...bind('discussion.list', { ...list, creationLocalId: 'unrelated-create' }) },
                { effect: 'discussion.list', ...bind('discussion.list', { ...list, anchorSessionId: 'unrelated-session' }) },
                { effect: 'discussion.list', ...bind('discussion.list', { ...list, limit: 1 }) },
                { effect: 'discussion.list', ...bind('discussion.list', list), method: 'POST', body: {} },
                { effect: 'discussion.read', ...bind('discussion.get', { discussionId }) },
                { effect: 'discussion.read', ...bind('discussion.read', { discussionId, afterSeq: 0, throughSeq: 1, limit: 1 }) },
                { effect: 'discussion.get', ...bind('discussion.get', { discussionId }) },
                { effect: 'discussion.read', method: 'GET', path: `${DISCUSSION_HTTP_PATHS_V1.discussion.replace(':discussionId', discussionId)}?anchorDocArtifactId=doc-1`,
                    routeInput: { discussionId, anchorDocArtifactId: 'doc-1' } },
                { effect: 'discussion.read', method: 'GET', path: `${DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', discussionId)}?anchorDocArtifactId=doc-1&afterSeq=0&throughSeq=1&limit=1`,
                    routeInput: { discussionId, anchorDocArtifactId: 'doc-1', afterSeq: 0, throughSeq: 1, limit: 1 } },
                { effect: 'discussion.list', method: 'GET', path: '/v1/account/encryption/currentness' },
                { effect: 'discussion.read', method: 'GET', path: '/v1/features/authenticated' },
                { effect: 'discussion.read', method: 'POST', path: DISCUSSION_HTTP_PATHS_V1.read.replace(':discussionId', discussionId), body: { seq: 1 } },
                { effect: 'discussion.list', method: 'GET', path: DISCUSSION_HTTP_PATHS_V1.recipientCensus.replace(':discussionId', discussionId), routeInput: { discussionId } },
                { effect: 'discussion.list', ...bind('discussion.list', list), routeInput: { ...list, anchorDocArtifactId: 'doc-2' } },
                { effect: 'discussion.list', ...bind('discussion.list', list),
                    path: bind('discussion.list', list).path + '&anchorDocArtifactId=doc-2' },
            ]) expect(await f.verify(authorization, request, request.effect), request.path).toBeNull();
            await auth.updateApiToken({ accountId: f.account.id, tokenId: f.pat.tokenId,
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['discussion.list', 'discussion.read'] },
                    targets: { sessions: [], machines: [f.machine.id] } } });
            expect(await f.verify(authorization, bind('discussion.list', list), 'discussion.list')).toBeNull();
        } finally { await f.app.close(); }
    });

    it.each(['doc.edit.accept', 'doc.edit.decline'] as const)(
        'never lends %s authority to a Discussion post or Artifact mutation', async actionId => {
        const f = await fixture();
        try {
            const proposalRef = DiscussionMessageRefV1Schema.parse({ kind: 'discussion', discussion: { serverId: 'home-1', discussionId }, messageId: 'proposal-1' });
            const post = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: 'post-retry',
                content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] });
            const wire = { discussionId, ...post };
            const request = bindHomeDomainHttpRequestV1({ transport: getActionSpec('discussion.post').serverTransport!,
                inputSchema: discussionActionHttpWireInputSchemaV1('discussion.post'), input: wire });
            for (const person of [false, true]) {
                const authorization = await f.mint(actionId, { proposalRef,
                    ...(actionId === 'doc.edit.accept' ? { expectedRevision: { headerVersion: 1, bodyVersion: 1 } } : {}) }, person);
                expect(await f.verify(authorization, { ...request, routeInput: wire }, 'discussion.post')).toBeNull();
                expect(await f.verify(authorization, { ...request, routeInput: wire }, 'artifact.update')).toBeNull();
                const countInput = DiscussionListInputV1Schema.parse({ state: 'active', anchorDocArtifactId: 'doc-1' });
                const countRequest = bindHomeDomainHttpRequestV1({ transport: getActionSpec('discussion.list').serverTransport!,
                    inputSchema: discussionActionHttpWireInputSchemaV1('discussion.list'), input: countInput });
                expect(await f.verify(authorization, { ...countRequest, routeInput: countInput }, 'discussion.list')).toBeNull();
            }
        } finally { await f.app.close(); }
    });

    it.each(['doc.edit.accept', 'doc.edit.decline'] as const)(
        'spends the present-person %s root only on its prepared decision and read phases', async actionId => {
        const f = await fixture();
        const proposalRef = DiscussionMessageRefV1Schema.parse({ kind: 'discussion', discussion: { serverId: 'home-1', discussionId }, messageId: 'proposal-1' });
        const input = { proposalRef,
            ...(actionId === 'doc.edit.accept' ? { expectedRevision: { headerVersion: 1, bodyVersion: 1 } } : {}) };
        const packet = { ...input, ...(actionId === 'doc.edit.accept' ? { preparation: {
            doc: { ref: { kind: 'doc', artifactId: 'doc-1', serverId: 'home-1' }, revision: { headerVersion: 1, bodyVersion: 1 } },
            body: 'encoded-artifact-content' } } : {}) };
        const path = actionId === 'doc.edit.accept' ? DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.accept : DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.decline;
        try {
            const present = await f.mint(actionId, input, true);
            const automation = await f.mint(actionId, input);
            expect((actionId === 'doc.edit.accept' ? DocEditAcceptTransportInputV1Schema : DocEditDeclineTransportInputV1Schema).safeParse(packet).success).toBe(true);
            expect(await f.verify(present, { method: 'GET', path: '/v1/features/authenticated' }, actionId), 'root signature and current credential').not.toBeNull();
            for (const request of [
                { effect: actionId, method: 'POST', path, body: packet, routeInput: packet },
                ...(actionId === 'doc.edit.accept' ? [
                    { effect: 'discussion.read', method: 'GET', path: `${DISCUSSION_HTTP_PATHS_V1.messages.replace(':discussionId', discussionId)}?beforeSeq=5`,
                        routeInput: { discussionId, beforeSeq: 5 } },
                    { effect: 'discussion.read', method: 'GET', path: DISCUSSION_HTTP_PATHS_V1.discussion.replace(':discussionId', discussionId), routeInput: { discussionId } },
                    { effect: 'artifact.get', method: 'GET', path: '/v1/artifacts/doc-1', routeInput: { id: 'doc-1' } },
                    { effect: 'artifact.get', method: 'GET', path: '/v1/account/encryption/currentness', routeInput: {} },
                ] : []),
            ]) {
                expect(await f.verify(present, request, request.effect), request.effect).not.toBeNull();
                expect(await f.verify(automation, request, request.effect), request.effect).toBeNull();
                expect(await f.verify(present, { ...request, method: 'DELETE' }, request.effect), request.effect).toBeNull();
            }
            expect(await f.verify(present, { method: 'POST', path, body: { ...packet, presentPerson: true } }, actionId)).toBeNull();
            expect(await f.verify(present, { method: 'POST', path: '/v1/artifacts/doc-1', body: packet }, 'artifact.update')).toBeNull();
            expect(await f.verify(present, { method: 'GET', path: '/v1/artifacts' }, 'artifact.get')).toBeNull();
            expect(await f.verify(present, { method: 'GET', path: '/v1/artifacts/doc-1?extra=true' }, 'artifact.get')).toBeNull();
            expect(await f.verify(present, { method: 'POST', path: actionId === 'doc.edit.accept'
                ? DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.decline : DOC_EDIT_PROPOSAL_HTTP_PATHS_V1.accept, body: packet }, actionId)).toBeNull();
        } finally { await f.app.close(); }
    });

    it('admits canonical reads, stored writes and grants without an owning Session', async () => {
        const f = await fixture();
        const post = buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: 'post-retry',
            content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] });
        const firstMessage = { localId: 'first-retry', content, mentionedAccountIds: [] };
        const creation = buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: 'create-retry',
            titleContent: { t: 'plain', v: { v: 1, title: 'Title' } },
            firstMessage: { ...firstMessage, content: { t: 'plain', v: content }, authoredContent: content } });
        const rename = buildDiscussionMutationRequestBodyV1({ kind: 'rename',
            titleContent: { t: 'plain', v: { v: 1, title: 'Renamed' } } });
        const replyTarget = { kind: 'message' as const, messageId: 'committed-message' };
        const cases = [
            { actionId: 'discussion.get', input: { discussionId }, wire: { discussionId } },
            { actionId: 'discussion.create', input: { title: 'Title', creationLocalId: 'create-retry', firstMessage }, wire: creation },
            { actionId: 'discussion.post', input: { discussionId, localId: 'post-retry', content }, wire: { discussionId, ...post } },
            { actionId: 'discussion.reply', input: { discussionId, localId: 'post-retry', content, replyTarget }, wire: { discussionId, ...post, replyTarget } },
            { actionId: 'discussion.rename', input: { discussionId, title: 'Renamed' }, wire: { discussionId, ...rename } },
            { actionId: 'discussion.access.grants.set', input: { discussionId, ...grant }, wire: { discussionId, ...grant } },
            { actionId: 'discussion.access.grants.remove', input: { discussionId, principal: grant.principal }, wire: { discussionId, principal: grant.principal } },
        ] as const;
        try {
            for (const c of cases) {
                const authorization = await f.mint(c.actionId, c.input,
                    c.actionId === 'discussion.create' || c.actionId === 'discussion.rename');
                const transport = getActionSpec(c.actionId).serverTransport!;
                const request = bindHomeDomainHttpRequestV1({ transport,
                    inputSchema: discussionActionHttpWireInputSchemaV1(c.actionId), input: c.wire });
                expect(await f.verify(authorization, { ...request, routeInput: c.wire }), c.actionId).not.toBeNull();
                expect(await f.verify(authorization, { ...request,
                    method: request.method === 'DELETE' ? 'PATCH' : 'DELETE', routeInput: c.wire }), c.actionId).toBeNull();
                expect(await f.verify(authorization, { ...request, path: `${request.path}?extra=true`, routeInput: c.wire }), c.actionId).toBeNull();
                expect(await f.verify(authorization, { ...request, routeInput: { ...c.wire, sessionId: 'not-an-owner' } }), c.actionId).toBeNull();
                expect(await f.verify(authorization, { ...request, body: { extra: true }, routeInput: c.wire }), c.actionId).toBeNull();
            }
        } finally { await f.app.close(); }
    });

    it('admits only the recipient-repair phases under a signed Discussion open', async () => {
        const f = await fixture();
        const detail = DISCUSSION_HTTP_PATHS_V1.discussion.replace(':discussionId', discussionId);
        const census = DISCUSSION_HTTP_PATHS_V1.recipientCensus.replace(':discussionId', discussionId);
        const envelopes = DISCUSSION_HTTP_PATHS_V1.recipientEnvelopes.replace(':discussionId', discussionId);
        const otherCensus = DISCUSSION_HTTP_PATHS_V1.recipientCensus.replace(':discussionId', 'discussion-b');
        const otherEnvelopes = DISCUSSION_HTTP_PATHS_V1.recipientEnvelopes.replace(':discussionId', 'discussion-b');
        const commit = { expectedDataEncryptionKey: encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1)), recipientKeyEnvelopes: [] };
        try {
            const authorization = await f.mint('discussion.get', { discussionId });
            expect(await f.verify(authorization, { method: 'GET', path: detail, routeInput: { discussionId } })).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: census })).not.toBeNull();
            expect(await f.verify(authorization, { method: 'PUT', path: envelopes, body: commit })).not.toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: otherCensus })).toBeNull();
            expect(await f.verify(authorization, { method: 'PUT', path: otherEnvelopes, body: commit })).toBeNull();
            expect(await f.verify(authorization, { method: 'PUT', path: envelopes, body: { ...commit, extra: true } })).toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: census }, 'discussion.list')).toBeNull();
            expect(await f.verify(authorization, { method: 'GET', path: '/v2/account/settings' })).toBeNull();
        } finally { await f.app.close(); }
    });

    it('commits verified scoped Discussion open recipient repair and refuses an unbound destination', async () => {
        const actionId = 'discussion.get';
        const f = await fixture(actionId);
        try {
            const owner = await createRotatedE2eeAccount({ existingAccountId: f.account.id });
            const material = { type: 'dataKey' as const, machineKey: owner.retiredContent.secretKey, contentRoot: owner.rotatedRoot };
            const machineKey = createMachineDataEncryptionKeyV1({ material, dataKeyPublicKey: owner.retiredContent.publicKey,
                randomBytes: tweetnacl.randomBytes });
            const metadata = sealSessionStoredContent({ mode: 'e2ee',
                ctx: { encryptionKey: machineKey.encryptionKey, encryptionVariant: 'dataKey' },
                payload: decodePlainMachineStoredContent(f.machine.metadata) });
            if (metadata.t !== 'encrypted') throw new Error('Expected encrypted Discussion Machine metadata');
            await db.machine.update({ where: { id: f.machine.id }, data: {
                metadata: metadata.c, dataEncryptionKey: new Uint8Array(machineKey.dataEncryptionKey),
            } });
            const recipient = await createRotatedE2eeAccount();
            await makeShareEligibleForTest(owner.accountId, [recipient.accountId]);
            const ownerRecipient = await inTx(tx => readAccountSealRecipientInTx(tx, owner.accountId));
            if (ownerRecipient.kind !== 'other') throw new Error('Expected the current Discussion owner recipient');
            const dataKey = tweetnacl.randomBytes(32);
            const ownerEnvelope = prepareVerifiedOtherResourceRecipientEnvelopeV1({ recipient: ownerRecipient.recipient,
                purpose: 'discussion', dataKey, kem: await loadXWingDraft11(), randomBytes: tweetnacl.randomBytes });
            const authentication = createPresentUserSessionAccessAuthentication();
            const created = await createDiscussion({ actorAccountId: owner.accountId, authentication, request: {
                creationLocalId: randomUUID(), titleContent: { t: 'encrypted', c: 'opaque-title' },
                creationEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'A'.repeat(43) },
                dataEncryptionKey: ownerEnvelope.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
                firstMessage: { localId: randomUUID(), content: { t: 'encrypted', c: 'opaque-message' },
                    requestEqualityEvidenceV1: { kind: 'e2eeTag', tag: 'B'.repeat(43) }, mentionedAccountIds: [] },
            } });
            if (!created.ok) throw new Error(created.error);
            const selectedId = created.value.discussion.id;
            expect(await setDiscussionGrant({ actorAccountId: owner.accountId, discussionId: selectedId, authentication,
                request: { principal: { kind: 'account', accountId: recipient.accountId }, accessLevel: 'edit' } })).toMatchObject({ ok: true });

            const tokenId = randomUUID();
            const credential = await auth.createApiToken({ accountId: owner.accountId, tokenId,
                label: await prepareCurrentE2eeAccountApiTokenLabel(owner.accountId, tokenId, 'Discussion open'),
                grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } },
                authenticationEvidence: [{ kind: 'home_method', methodId: 'email_password' }] });
            const serverId = await getOrCreateServerIdentityId();
            const target = { kind: 'machine' as const, machineId: f.machine.id };
            const account = await db.account.findUniqueOrThrow({ where: { id: owner.accountId },
                select: { accountScopedWriteV2At: true } });
            const envelope = sealExternalActionRequestV2({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: account.accountScopedWriteV2At?.getTime() ?? null }),
                projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
                binding: { serverIdentityId: serverId, accountId: owner.accountId, credentialId: credential.tokenId,
                    actionId, requestId: randomUUID(), target },
                input: { discussionId: selectedId },
                material,
                randomBytes: tweetnacl.randomBytes,
            });
            const minted = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${credential.token}` }, payload: { v: 1, machineId: f.machine.id, envelope } });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            const headers = (method: string, path: string, body?: unknown) => createExternalActionAuthorizedRequestHeaders({
                authorization, effectActionId: actionId, target: authorization.binding.target, installationId: f.machine.installationId!,
                method, path, ...(body === undefined ? {} : { body }), privateKey: f.keyPair.secretKey,
            });
            const censusPath = DISCUSSION_HTTP_PATHS_V1.recipientCensus.replace(':discussionId', selectedId);
            const census = await f.app.inject({ method: 'GET', url: censusPath, headers: headers('GET', censusPath) });
            expect(census.statusCode, census.body).toBe(200);
            const { recipients } = DiscussionAccessRecipientCensusResponseV1Schema.parse(census.json());
            const recipientKeyEnvelopes = await sealResourceRecipientKeyEnvelopesV1({ dataKey, actor: { accountId: owner.accountId },
                recipients: recipients.filter(row => row.recipientAccountId === recipient.accountId),
                purpose: 'discussion', homeId: serverId, randomBytes: tweetnacl.randomBytes, admits: () => true });
            expect(recipientKeyEnvelopes.map(row => row.recipientAccountId)).toEqual([recipient.accountId]);
            const commit = { expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey, recipientKeyEnvelopes };
            const path = DISCUSSION_HTTP_PATHS_V1.recipientEnvelopes.replace(':discussionId', selectedId);
            const otherPath = DISCUSSION_HTTP_PATHS_V1.recipientEnvelopes.replace(':discussionId', randomUUID());
            const raw = await f.app.inject({ method: 'PUT', url: path,
                headers: { authorization: `Bearer ${credential.token}` }, payload: commit });
            expect(raw.statusCode, raw.body).toBe(403);
            const substitution = await f.app.inject({ method: 'PUT', url: otherPath,
                headers: headers('PUT', otherPath, commit), payload: commit });
            expect(substitution.statusCode, substitution.body).toBe(401);
            const recipientWhere = { discussionId: selectedId, recipientAccountId: recipient.accountId };
            expect(await db.discussionKeyEnvelope.count({ where: recipientWhere })).toBe(0);

            const repaired = await f.app.inject({ method: 'PUT', url: path, headers: headers('PUT', path, commit), payload: commit });
            expect(repaired.statusCode, repaired.body).toBe(200);
            expect(repaired.json()).toMatchObject({ appliedRecipientAccountIds: [recipient.accountId] });
            const reopened = await db.discussionKeyEnvelope.findFirstOrThrow({ where: recipientWhere });
            expect(encodeBase64(reopened.encryptedDataKey)).toBe(recipientKeyEnvelopes[0].encryptedDataKey);
        } finally { await f.app.close(); }
    });

    it('admits only the selected root preparation phases and strict recipient commits', async () => {
        const f = await fixture();
        const inputs = [
            { actionId: 'discussion.create', input: { title: 'Title', creationLocalId: 'create-retry',
                firstMessage: { localId: 'first-retry', content } } },
            { actionId: 'discussion.invite', input: { discussionId, participant: { kind: 'account', accountId: 'chosen-person' } } },
            { actionId: 'discussion.access.grants.set', input: { discussionId, ...grant } },
            { actionId: 'discussion.post', input: { discussionId, localId: 'post-retry', content } },
            { actionId: 'discussion.read', input: { discussionId } },
            { actionId: 'discussion.reply', input: { discussionId, content,
                replyTarget: { kind: 'message', messageId: 'committed-message' } } },
            { actionId: 'discussion.rename', input: { discussionId, title: 'Title' } },
            { actionId: 'discussion.owner.transfer', input: { discussionId, accountId: 'eligible-successor' } },
        ] as const;
        const detail = DISCUSSION_HTTP_PATHS_V1.discussion.replace(':discussionId', discussionId);
        const census = DISCUSSION_HTTP_PATHS_V1.recipientCensus.replace(':discussionId', discussionId);
        const envelopes = DISCUSSION_HTTP_PATHS_V1.recipientEnvelopes.replace(':discussionId', discussionId);
        const commit = { expectedDataEncryptionKey: encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1)), recipientKeyEnvelopes: [] };
        try {
            for (const c of inputs) {
                const authorization = await f.mint(c.actionId, c.input,
                    c.actionId === 'discussion.create' || c.actionId === 'discussion.rename' || c.actionId === 'discussion.owner.transfer');
                if (c.actionId === 'discussion.create') {
                    expect(await f.verify(authorization, { method: 'GET', path: '/v1/account/encryption/currentness' })).not.toBeNull();
                    for (const state of ['active', 'archived']) {
                        expect(await f.verify(authorization, { method: 'GET', path:
                            `${DISCUSSION_HTTP_PATHS_V1.collection}?creationLocalId=create-retry&state=${state}&cursor=next` })).not.toBeNull();
                    }
                    expect(await f.verify(authorization, { method: 'GET', path: `${DISCUSSION_HTTP_PATHS_V1.collection}?state=active` })).toBeNull();
                    expect(await f.verify(authorization, { method: 'GET', path: `${DISCUSSION_HTTP_PATHS_V1.collection}?creationLocalId=create-retry&unknown=true` })).toBeNull();
                } else {
                    expect(await f.verify(authorization, { method: 'GET', path: detail })).not.toBeNull();
                    // Invitation prepares its Session selector; a share also reads the Account's mode for the sharer's own record.
                    if (c.actionId === 'discussion.invite' || c.actionId === 'discussion.access.grants.set') {
                        expect(await f.verify(authorization, { method: 'GET', path: '/v1/account/encryption/currentness' })).not.toBeNull();
                    } else {
                        expect(await f.verify(authorization, { method: 'GET', path: '/v1/account/encryption/currentness' })).toBeNull();
                    }
                }
                if (c.actionId === 'discussion.create' || c.actionId === 'discussion.invite'
                    || c.actionId === 'discussion.access.grants.set') {
                    expect(await f.verify(authorization, { method: 'GET', path: census })).not.toBeNull();
                    expect(await f.verify(authorization, { method: 'PUT', path: envelopes, body: commit })).not.toBeNull();
                    expect(await f.verify(authorization, { method: 'PUT', path: envelopes, body: { ...commit, extra: true } })).toBeNull();
                } else {
                    const censusAdmission = await f.verify(authorization, { method: 'GET', path: census });
                    if (c.actionId === 'discussion.owner.transfer') expect(censusAdmission).not.toBeNull();
                    else expect(censusAdmission).toBeNull();
                    expect(await f.verify(authorization, { method: 'PUT', path: envelopes, body: commit })).toBeNull();
                }
                if (c.actionId === 'discussion.owner.transfer') {
                    const other = 'unselected-discussion';
                    for (const route of [DISCUSSION_HTTP_PATHS_V1.discussion, DISCUSSION_HTTP_PATHS_V1.recipientCensus]) {
                        expect(await f.verify(authorization, { method: 'GET', path: route.replace(':discussionId', other) })).toBeNull();
                    }
                    const owner = DISCUSSION_HTTP_PATHS_V1.ownerTransfer.replace(':discussionId', discussionId);
                    const body = { accountId: c.input.accountId, e2ee: null };
                    expect(await f.verify(authorization, { method: 'PUT', path: owner, body,
                        routeInput: { discussionId, ...body } })).not.toBeNull();
                }
                expect(await f.verify(authorization, { method: 'GET', path: '/v2/account/settings' })).toBeNull();
                expect(await f.verify(authorization, { method: 'GET', path: '/v2/sessions/anchor' })).toBeNull();
                expect(await f.verify(authorization, { method: 'GET', path: detail }, 'discussion.get')).toBeNull();
            }
        } finally { await f.app.close(); }
    });

    it('does not grant content or key preparation to metadata-only management', async () => {
        const f = await fixture();
        try {
            const authorization = await f.mint('discussion.leave', { discussionId }, true);
            const path = DISCUSSION_HTTP_PATHS_V1.leave.replace(':discussionId', discussionId);
            expect(await f.verify(authorization, { method: 'POST', path, body: {}, routeInput: { discussionId } })).not.toBeNull();
            for (const path of [DISCUSSION_HTTP_PATHS_V1.discussion, DISCUSSION_HTTP_PATHS_V1.recipientCensus]) {
                expect(await f.verify(authorization, { method: 'GET', path: path.replace(':discussionId', discussionId) })).toBeNull();
            }
        } finally { await f.app.close(); }
    });

    it('admits native Session E2EE preparation and refuses creation without available recipient keys', async () => {
        const f = await fixture();
        try {
            const actor = await createRotatedE2eeAccount({ existingAccountId: f.account.id, seed: 217 });
            const contentKeys = actor?.retiredContent ?? tweetnacl.box.keyPair();
            if (!actor) await db.account.update({ where: { id: f.account.id }, data: {
                encryptionMode: 'e2ee', ...createSignedAccountContentBinding(contentKeys.publicKey),
            } });
            const machineKey = createMachineDataEncryptionKeyV1({ material: { type: 'dataKey', machineKey: contentKeys.secretKey },
                dataKeyPublicKey: contentKeys.publicKey, randomBytes: tweetnacl.randomBytes });
            const metadata = sealSessionStoredContent({ mode: 'e2ee',
                ctx: { encryptionKey: machineKey.encryptionKey, encryptionVariant: 'dataKey' },
                payload: decodePlainMachineStoredContent(f.machine.metadata) });
            if (metadata.t !== 'encrypted') throw new Error('Expected encrypted Machine fixture');
            await db.machine.update({ where: { id: f.machine.id }, data: {
                metadata: metadata.c, dataEncryptionKey: new Uint8Array(machineKey.dataEncryptionKey),
            } });
            const session = await db.session.create({ data: { accountId: f.account.id, tag: randomUUID(),
                encryptionMode: 'plain', metadata: '{}' } });
            await db.accessKey.create({ data: { accountId: f.account.id, machineId: f.machine.id, sessionId: session.id, data: 'source' } });
            const serverId = await getOrCreateServerIdentityId();
            const actionId = 'discussion.create';
            const target = { kind: 'machine' as const, machineId: f.machine.id };
            const origin = SessionActionRpcOriginV1Schema.parse({ v: 1,
                caller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 },
                sourceTurnId: 'completed-native-turn', callerPermissionMode: 'default',
                causalPermissionAuthority: { kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'default' }, requestId: randomUUID() });
            const envelope = sealExternalActionRequestV2({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, binding: { serverIdentityId: serverId, accountId: f.account.id,
                actionId, requestId: origin.requestId, target, authentication: { kind: 'account', tokenEpoch: 0 } },
                input: { creationLocalId: 'native-reviewed-create', firstMessage: { localId: 'native-first', content } },
                material: { type: 'dataKey', machineKey: contentKeys.secretKey },
                randomBytes: tweetnacl.randomBytes });
            const source = { machineId: f.machine.id, installationId: f.machine.installationId! };
            const minted = await f.app.inject({ method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${f.presentUserToken}` }, payload: { v: 1, machineId: f.machine.id, envelope,
                    sessionActionOrigin: origin, sessionActionSource: source,
                    installationProof: signMachineInstallationProof({ privateKey: f.keyPair.secretKey, payload: { version: 1,
                        accountId: f.account.id, ...source, externalActionOrigin: { homeId: serverId, actionId,
                            requestId: origin.requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), origin } } }) } });
            expect(minted.statusCode, minted.body).toBe(200);
            const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
            const headers = (method: string, path: string, body?: unknown) => createExternalActionAuthorizedRequestHeaders({
                authorization, effectActionId: actionId, target, installationId: f.machine.installationId!,
                method, path, ...(body === undefined ? {} : { body }), privateKey: f.keyPair.secretKey,
            });
            const path = ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1;
            const person = await f.app.inject({ method: 'GET', url: path, headers: { authorization: `Bearer ${f.presentUserToken}` } });
            expect(person.statusCode).toBe(200);
            const observed = await f.app.inject({ method: 'GET', url: path, headers: headers('GET', path) });
            expect(observed.statusCode, observed.body).toBe(200);
            expect(observed.json()).toMatchObject({ mode: 'e2ee', recipientEnvelopeReadiness: { status: 'available' } });
            expect(observed.json()).toEqual(person.json());
            if (actor) {
                const other = await createRotatedE2eeAccount({ seed: 218 });
                const projection = observed.json();
                expect((await resolveVerifiedResourceRecipientV1({ ...projection, homeId: serverId, accountId: actor.accountId }))?.recipientAccountId)
                    .toBe(actor.accountId);
                expect(await resolveVerifiedResourceRecipientV1({ ...projection, homeId: serverId, accountId: other.accountId })).toBeNull();
                const foreignPath = `${path}?accountId=${encodeURIComponent(other.accountId)}`;
                const foreign = await f.app.inject({ method: 'GET', url: foreignPath, headers: headers('GET', foreignPath) });
                expect(foreign.body).not.toContain(Buffer.from(other.currentRecipient.publicKey).toString('base64url'));
                return;
            }
            const recoveryPath = `${DISCUSSION_HTTP_PATHS_V1.collection}?creationLocalId=native-reviewed-create&state=active`;
            const recovery = await f.app.inject({ method: 'GET', url: recoveryPath, headers: headers('GET', recoveryPath) });
            expect(recovery.statusCode).toBe(200);
            expect(recovery.json()).toMatchObject({ discussions: [] });
            const creation = buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: 'native-reviewed-create',
                titleContent: { t: 'plain', v: { v: 1, title: 'Unapproved create' } },
                firstMessage: { localId: 'native-first', content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] } });
            const direct = await f.app.inject({ method: 'POST', url: DISCUSSION_HTTP_PATHS_V1.collection,
                headers: headers('POST', DISCUSSION_HTTP_PATHS_V1.collection, creation), payload: creation });
            expect(direct.statusCode, direct.body).toBe(409);
            expect(direct.json()).toMatchObject({ error: 'recipient_key_unavailable' });
            expect(await db.discussion.count({ where: { ownerAccountId: f.account.id } })).toBe(0);
            await db.account.update({ where: { id: f.account.id }, data: { contentPublicKeySig: null } });
            const unavailable = await f.app.inject({ method: 'GET', url: path, headers: headers('GET', path) });
            expect(unavailable.statusCode).toBe(400);
            expect(unavailable.json()).toMatchObject({ error: 'migration-required' });
        } finally { await f.app.close(); }
    });

    it('does not turn an automation token into present-user creation authority', async () => {
        const f = await fixture();
        try {
            const authorization = await f.mint('discussion.create', { title: 'Title',
                firstMessage: { localId: 'first-retry', content } });
            expect(await f.verify(authorization, { method: 'GET', path: '/v1/account/encryption/currentness' })).toBeNull();
        } finally { await f.app.close(); }
    });
});
