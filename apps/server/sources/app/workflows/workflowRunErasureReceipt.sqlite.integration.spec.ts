import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealAccountRecipientDataKey } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { resolveWorkflowRunDataKeyV1, runWorkflowRecipientKeyPreparationV1 } from '@happier-dev/protocol/workflows/workflowRunDataKeyV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
    encodePlainArtifactStoredContent, encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER,
} from '@happier-dev/protocol';
import { ArtifactCreateHttpResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { deriveArtifactStoredKindV1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { sealWorkflowInvocationFilmStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { readPrivateFile, writePrivateFile } from '@/storage/blob/files';
import { sealWorkflowRunAcceptedEnvelopesV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { WorkflowDefinitionArtifactBodyV1Schema, WorkflowDefinitionArtifactHeaderV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { userRoutes } from '@/app/api/routes/user/userRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { admitWorkflowRun, cancelWorkflowRun } from './workflowRunService';

describe('Workflow receipts after Account erasure', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-receipt-erasure-', initEncrypt: true, initAuth: true, initFiles: true });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    const signedHeaders = async (accountId: string) => {
        const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
        return { authorization: `Bearer ${token}`,
            'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) };
    };

    it('reopens the Team-owned receipt after requester erasure and deletes the personal shared receipt', async () => {
        const avatar = { path: 'avatars/workflow-requester.png', width: 1, height: 1, thumbhash: 'x' };
        const requester = await db.account.create({ data: { encryptionMode: 'plain', name: 'Workflow requester', avatar } });
        const survivor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Workflow receipt owners' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: requester.id, role: 'admin' },
            { teamId: team.id, accountId: survivor.id, role: 'owner' },
        ] });
        const machine = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: requester.id, installationId: crypto.randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'workflow-test', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }), metadataVersion: 1,
            dataEncryptionKey: new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
        } });
        const definition = WorkflowDefinitionArtifactBodyV1Schema.parse({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
            definition: { version: 1, inputs: [], defaults: {}, blocks: [{
                kind: 'wait', id: 'retain-content', document: { text: 'Keep the Team result', references: [], attachments: [] },
                result: { kind: 'text' },
            }] },
        });
        const [headers, survivorHeaders, outsiderHeaders] = await Promise.all(
            [requester.id, survivor.id, outsider.id].map(signedHeaders),
        );
        await withAuthenticatedTestApp(async app => {
            await artifactsRoutes(app);
            registerWorkflowRunStorageRoutes(app);
            await userRoutes(app);
        }, async app => {
            const readReceipt = (runId: string, reader = survivorHeaders) => app.inject({
                method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers: reader, payload: { operation: 'get', runId },
            });
            const readRequester = () => app.inject({ method: 'POST', url: '/v1/user/profiles',
                headers: survivorHeaders, payload: { ids: [requester.id] } });
            const createWorkflow = async (label: string, owner?: { kind: 'team'; teamId: string }) => {
                const id = crypto.randomUUID();
                const header = WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
                    definitionId: id, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: label },
                });
                const response = await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: {
                    id, ...(owner ? { owner } : {}), kind: deriveArtifactStoredKindV1(header),
                    header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent(JSON.stringify(definition)),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                } });
                expect(response.statusCode).toBe(200);
                return ArtifactCreateHttpResponseV1Schema.parse(response.json());
            };
            const teamOwner = { kind: 'team', teamId: team.id } as const;
            const teamWorkflow = await createWorkflow('Team Workflow', teamOwner);
            expect(teamWorkflow.owner).toEqual(teamOwner);
            const personalWorkflow = await createWorkflow('Personal Workflow');
            const grant = await app.inject({ method: 'PUT', url: `/v1/artifacts/${personalWorkflow.id}/access/grants`, headers,
                payload: { artifactId: personalWorkflow.id, principal: teamOwner, accessLevel: 'view' },
            });
            expect(grant.statusCode).toBe(200);

            const finishReceipt = async (sourceArtifactId: string) => {
                const runId = crypto.randomUUID();
                const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({ definition: definition.definition, context: {
                    source: { kind: 'inline', sourceArtifactId }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
                    workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
                    origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
                } });
                const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
                    mode: 'plain', accountId: requester.id, runId, acceptedSnapshot,
                });
                const { seq } = await db.account.findUniqueOrThrow({ where: { id: requester.id }, select: { seq: true } });
                const admitted = await admitWorkflowRun({ accountId: requester.id, runId, origin: { kind: 'direct' }, machineId: machine.id,
                    sourceArtifactId, visibleTeamId: team.id, acceptedEnvelope, displayEnvelope,
                    accountCurrentness: { mode: 'plain', version: seq, contentKeyFingerprint: null },
                });
                expect(admitted).toMatchObject({ kind: 'created', run: { id: runId, visibleTeamId: team.id } });
                const stopped = await cancelWorkflowRun({ accountId: requester.id, runId, expectedRevision: admitted.run.revision });
                expect(stopped.run.state).toBe('cancelled');
                const receipt = await readReceipt(runId);
                expect(receipt.statusCode).toBe(200);
                expect(receipt.json()).toMatchObject({ run: { id: runId, state: 'cancelled' }, acceptedEnvelope });
                return { runId, acceptedEnvelope };
            };
            const retained = await finishReceipt(teamWorkflow.id);
            const recipient = await db.session.create({ data: {
                accountId: requester.id, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
            } });
            const { sealWorkflowResultRecipientStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } =
                await import('@happier-dev/protocol/workflows/workflowStoredContentV1');
            await db.automationRun.update({ where: { id: retained.runId }, data: {
                resultRecipientSessionId: recipient.id,
                resultRecipientEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowResultRecipientStoredEnvelopeV1({
                    mode: 'plain', binding: { v: 1, purpose: 'result_recipient', accountId: requester.id, runId: retained.runId },
                    recipientSessionId: recipient.id,
                })),
            } });
            const erased = await finishReceipt(personalWorkflow.id);
            const invocationId = crypto.randomUUID();
            const fileId = crypto.randomUUID();
            const storageKey = `workflow-runs/${fileId}/${crypto.randomUUID()}`;
            const bytes = Uint8Array.of(7, 11, 13);
            const binding = { v: 1, accountId: requester.id, runId: retained.runId, recordId: invocationId } as const;
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain', binding: { ...binding, purpose: 'invocation_progress', sequence: '1',
                    parentRecordId: null, memberOrdinal: '0', attempt: '0' },
                progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: '0',
                    invocationPath: { blockId: 'retain-content', scope: [] }, logicalInvocationRecordId: invocationId },
            }));
            const filmEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowInvocationFilmStoredEnvelopeV1({
                mode: 'plain', binding: { ...binding, purpose: 'invocation_film' },
                film: { status: 'kept', chapters: [], download: { blobId: fileId, mime: 'video/webm',
                    sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } },
            }));
            await writePrivateFile(storageKey, bytes);
            await db.workflowRunFile.create({ data: { id: fileId, runId: retained.runId, storageKey,
                encryptionMode: 'plain', storedSizeBytes: BigInt(bytes.length) } });
            await db.workflowRunInvocation.create({ data: { id: invocationId, runId: retained.runId, sequence: 1n,
                memberOrdinal: 0n, lifecycle: 'completed', contentEnvelope, filmEnvelope } });
            const readInvocation = () => app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                headers: survivorHeaders, payload: { operation: 'invocations.get', runId: retained.runId, invocationId } });
            const invocationBefore = await readInvocation();
            expect(invocationBefore.statusCode, invocationBefore.body).toBe(200);
            expect(invocationBefore.json()).toMatchObject({ invocation: { filmEnvelope } });
            const profileBefore = await readRequester();
            expect(profileBefore.statusCode).toBe(200);
            expect(profileBefore.json()).toMatchObject({ users: [{ id: requester.id, name: 'Workflow requester', avatar }] });

            await expect(deleteAccountForErasure({ accountId: requester.id })).resolves.toMatchObject({ status: 'deleted' });
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: retained.runId },
                select: { resultRecipientSessionId: true, resultRecipientEnvelope: true },
            })).toEqual({ resultRecipientSessionId: null, resultRecipientEnvelope: null });
            await expect(db.account.findUnique({ where: { id: requester.id } })).resolves.toBeNull();
            const profileAfter = await readRequester();
            expect(profileAfter.statusCode).toBe(200);
            expect(profileAfter.json()).toEqual({ users: [] });
            const personal = await readReceipt(erased.runId);
            expect(personal.statusCode).toBe(404);
            expect(personal.json()).toEqual({ error: 'run_not_found' });
            const outside = await readReceipt(retained.runId, outsiderHeaders);
            expect(outside.statusCode).toBe(404);
            expect(outside.json()).toEqual({ error: 'run_not_found' });
            const retainedReceipt = await readReceipt(retained.runId);
            expect(retainedReceipt.statusCode, 'the signed surviving Team reader reopens the same receipt').toBe(200);
            expect(retainedReceipt.json()).toMatchObject({ run: { id: retained.runId, state: 'cancelled' },
                acceptedEnvelope: retained.acceptedEnvelope });
            expect(await db.workflowRunFile.findUnique({ where: { id: fileId } })).toBeNull();
            await expect(readPrivateFile(storageKey)).rejects.toThrow();
            const invocationAfter = await readInvocation();
            expect(invocationAfter.statusCode, invocationAfter.body).toBe(200);
            expect(invocationAfter.json().invocation.filmEnvelope).toBeUndefined();
        }, { authentication: 'real' });
    });

    it('opens the existing E2EE Team receipt for its key holder and keeps a late member locked after erasure', async () => {
        const requester = await createRotatedE2eeAccount();
        const survivor = await createRotatedE2eeAccount();
        const lateMember = await createRotatedE2eeAccount();
        const artifactAuthor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Encrypted workflow receipt owners' } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: artifactAuthor.id, role: 'owner' },
            { teamId: team.id, accountId: requester.accountId, role: 'admin' },
            { teamId: team.id, accountId: survivor.accountId, role: 'member' },
        ] });
        const machine = await db.machine.create({ data: {
            id: crypto.randomUUID(), accountId: requester.accountId, installationId: crypto.randomUUID(),
            metadata: 'workflow-test', metadataVersion: 1,
        } });
        const sourceArtifactId = crypto.randomUUID();
        const header = WorkflowDefinitionArtifactHeaderV1Schema.parse({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
            definitionId: sourceArtifactId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Team Workflow' },
        });
        const body = WorkflowDefinitionArtifactBodyV1Schema.parse({ kind: WORKFLOW_DEFINITION_ARTIFACT_KIND_V1,
            definition: { version: 1, inputs: [], defaults: {}, blocks: [{
                kind: 'wait', id: 'retain-content', document: { text: 'Keep the encrypted result', references: [], attachments: [] },
                result: { kind: 'text' },
            }] },
        });

        await withAuthenticatedTestApp(async app => {
            await artifactsRoutes(app);
            registerWorkflowRunStorageRoutes(app);
        }, async app => {
            const owner = { kind: 'team', teamId: team.id };
            // The Team definition is shared plain input. The Run and its retained result belong to an E2EE requester.
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: await signedHeaders(artifactAuthor.id),
                payload: { id: sourceArtifactId, owner, kind: deriveArtifactStoredKindV1(header),
                    header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent(JSON.stringify(body)),
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER },
            });
            expect(created.statusCode, created.body).toBe(200);
            expect(ArtifactCreateHttpResponseV1Schema.parse(created.json()).owner).toEqual(owner);
            const runId = crypto.randomUUID();
            const readCensus = (reader: Awaited<ReturnType<typeof signedHeaders>>, pending = {}) =>
                app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH, headers: reader,
                    payload: { operation: 'run-key.census', runId, ...pending },
                });
            const prospective = await readCensus(await signedHeaders(requester.accountId), { sourceArtifactId, visibleTeamId: team.id });
            expect(prospective.statusCode, prospective.body).toBe(200);
            const { ownerAccountCurrentness } = WorkflowRunRecipientCensusResponseV1Schema.parse(prospective.json());
            const runDataKey = tweetnacl.randomBytes(32);
            const recipientIds = [requester.accountId, survivor.accountId];
            const recipients = await inTx(tx => readCurrentAccountResourceRecipientsInTx(tx, recipientIds));
            const recipientKeyEnvelopes = await Promise.all(recipientIds.map(recipientAccountId => {
                const recipient = recipients.get(recipientAccountId)?.recipient;
                if (!recipient) throw new Error('Expected the signed Account content recipient');
                return sealAccountRecipientDataKey({ purpose: 'workflow-run', dataKey: runDataKey,
                    recipient: { kind: 'other', recipient }, randomBytes: tweetnacl.randomBytes });
            }));
            const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({ definition: body.definition, context: {
                source: { kind: 'inline', sourceArtifactId }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } },
            } });
            const { acceptedEnvelope, displayEnvelope } = sealWorkflowRunAcceptedEnvelopesV1({
                mode: 'e2ee', runDataKey, randomBytes: tweetnacl.randomBytes, accountId: requester.accountId, runId, acceptedSnapshot,
            });
            const admitted = await admitWorkflowRun({ accountId: requester.accountId, runId, origin: { kind: 'direct' },
                machineId: machine.id, sourceArtifactId, visibleTeamId: team.id, accountCurrentness: ownerAccountCurrentness,
                acceptedEnvelope, displayEnvelope, recipientKeyEnvelopes });
            expect(admitted).toMatchObject({ kind: 'created', run: { id: runId, visibleTeamId: team.id } });
            const cancelled = await cancelWorkflowRun({ accountId: requester.accountId, runId, expectedRevision: admitted.run.revision });
            expect(cancelled.run.state).toBe('cancelled');
            await db.teamMembership.create({ data: { teamId: team.id, accountId: lateMember.accountId, role: 'member' } });

            const open = async (reader: typeof survivor) => {
                const response = await readCensus(await signedHeaders(reader.accountId));
                expect(response.statusCode, response.body).toBe(200);
                const census = WorkflowRunRecipientCensusResponseV1Schema.parse(response.json());
                const opened = await resolveWorkflowRunDataKeyV1({ census, encryption: {
                    witness: { mode: 'e2ee' },
                    material: createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
                        material: { type: 'legacy', secret: new Uint8Array(32), contentRoot: reader.rotatedRoot },
                    }),
                } });
                return { census, opened };
            };
            const held = await open(survivor);
            expect(held.opened).toMatchObject({ kind: 'available', encryption: { runCrypto: { mode: 'e2ee', runDataKey } } });
            expect(await open(lateMember)).toMatchObject({ census: { callerDataEncryptionKey: null },
                opened: { kind: 'unavailable', reason: 'waiting_for_keys' } });
            await expect(deleteAccountForErasure({ accountId: requester.accountId })).resolves.toMatchObject({ status: 'deleted' });

            const reopened = await open(survivor);
            expect(reopened).toMatchObject({ census: { callerDataEncryptionKey: held.census.callerDataEncryptionKey },
                opened: { kind: 'available', encryption: { runCrypto: { mode: 'e2ee', runDataKey } } } });
            // Every client read prepares keys for other members. A kept receipt accepts none, so nobody is waiting for one.
            await expect(runWorkflowRecipientKeyPreparationV1({ runId, readActor: () => ({ accountId: survivor.accountId }), runCrypto: { mode: 'e2ee', runDataKey },
                openedDataEncryptionKey: reopened.census.callerDataEncryptionKey, randomBytes: tweetnacl.randomBytes,
                readSealedTeamId: () => team.id, readCensus: async () => reopened.census, commit: async () => { throw new Error('Unexpected key commit'); },
            })).resolves.toEqual({ appliedRecipientAccountIds: [], skippedRecipientAccountIds: [] });
            expect(await open(lateMember)).toMatchObject({ census: { callerDataEncryptionKey: null },
                opened: { kind: 'unavailable', reason: 'history_not_readable' } });
            expect(await db.workflowRunDataKeyEnvelope.findMany({ where: { runId }, select: { recipientAccountId: true } }))
                .toEqual([{ recipientAccountId: survivor.accountId }]);
            const receipt = await app.inject({ method: 'POST', url: WORKFLOW_RUN_STORAGE_HTTP_PATH,
                headers: await signedHeaders(survivor.accountId), payload: { operation: 'get', runId } });
            expect(receipt.statusCode, receipt.body).toBe(200);
            expect(receipt.json()).toMatchObject({ run: { id: runId, state: 'cancelled' }, acceptedEnvelope });
        }, { authentication: 'real' });
    });
});
