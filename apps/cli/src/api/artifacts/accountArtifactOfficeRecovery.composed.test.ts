import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { getSharedBlockingApprovalCoordinator } from '@happier-dev/protocol/actions/blockingApprovalCoordinator';
import { createTargetActionApprovalDecision } from '@happier-dev/protocol/actions/targetActionApprovalDecision';
import { TargetActionApprovalRequestV1Schema, type TargetActionApprovalRequestV1 } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { admitTargetActionApprovalTransition } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import { ArtifactBlobWriteV1Schema, type ArtifactBlobReadResponseV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { expect, onTestFinished, test } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { formatHappierMcpToolFailure } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { createTargetActionExecutor } from '@/plugins/runtime/invocation/actionExecutor';
import { createUnavailablePluginInvocationServiceBinding } from '@/plugins/runtime/invocation/services/factory';
import { createTargetActionCurrentIntentAdapter } from '@/session/actions/approvals/targetActionCurrentIntent';
import { createPluginInvocationActionsService } from '@/plugins/runtime/invocation/services/actions';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createCliArtifactActions } from '@/session/actions/artifactActions';
import { artifactReadResponse } from '@/testkit/http/artifactHome';
import { createEmptyActionAutomationPort, createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { activate, manifest } from '../../../../../packages/plugins/document-previews/src/manifest';
import officeEnglish from '../../../../../packages/plugins/document-previews/src/i18n/en.json' with { type: 'json' };
import { officeActions } from '../../../../../packages/plugins/document-previews/src/office/actions';
import { OFFICE_ACTION_IDS, officeActionName } from '../../../../../packages/plugins/document-previews/src/office/officeActionIds';
import { createAccountArtifactStore } from './accountArtifactStore';
import { readCarrierMutation } from './accountArtifactStore.testkit';

const fixtures = new URL('../../../../../packages/plugins/document-previews/test/office/fixtures/', import.meta.url);
const accountId = 'office-requester';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test.each([
    { mode: 'cut before', code: 'ECONNRESET', attempted: true, review: 'original', writes: 8 },
    { mode: 'cut after', code: 'version_mismatch', attempted: true, review: 'prepared', writes: 2 },
    { mode: 'cut then refused connection', code: 'ECONNREFUSED', attempted: true, review: 'prepared', writes: 1 },
    { mode: 'cut then forbidden', code: 'update_failed', attempted: true, review: 'prepared', writes: 2 },
    { mode: 'stored then database unavailable', code: 'database_connection_unavailable', attempted: true, review: 'prepared', writes: 8 },
    { mode: 'server error', code: 'update_failed', attempted: true, review: 'original', writes: 8 },
    { mode: 'refusal', code: 'update_failed', message: 'artifact_update_failed', attempted: false, review: null, writes: 1 },
    { mode: 'first conflict', code: 'version_mismatch', message: 'artifact_version_mismatch', attempted: false, review: null, writes: 1 },
])('reopens the kept file after $mode from the Home', async scenario => {
    const directory = await mkdtemp(join(tmpdir(), 'office-home-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    const artifactId = randomUUID();
    const changeId = randomUUID();
    const original = await readFile(new URL('b.pptx', fixtures));
    const image = await readFile(new URL('new.png', fixtures));
    const mime = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
    type Row = { id: string; bodyVersion: number; headerVersion: number; createdAt: number } & Record<string, unknown>;
    const editions = new Map<number, Row>();
    const blobs = new Map<string, ArtifactBlobReadResponseV1>();
    let head: Row;
    const databaseUnavailable = scenario.mode === 'stored then database unavailable';
    let writes = 0;
    let homeStopped: Promise<void> | undefined;
    const server = createServer(async (request, response) => {
        const path = new URL(request.url!, 'http://home.test').pathname;
        const reply = (status: number, data: unknown) => {
            response.writeHead(status, { 'Content-Type': 'application/json' });
            response.end(JSON.stringify(data));
        };
        try {
            if (request.method === 'GET') {
                const blob = /\/blobs\/([^/]+)$/.exec(path)?.[1];
                const version = /\/revisions\/(\d+)$/.exec(path)?.[1];
                if (blob) return reply(200, blobs.get(blob));
                if (version) return reply(200, { ...editions.get(Number(version)), sizeBytes: original.length });
                if (path === '/v1/features') return reply(200, { features: {}, capabilities: {} });
                if (path === `/v1/artifacts/${artifactId}`) return reply(200, head);
                return reply(404, { error: 'Unexpected GET ' + path });
            }
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(chunk);
            const bytes = Buffer.concat(chunks);
            if (path === '/v1/artifacts/read') {
                const result = artifactReadResponse(JSON.parse(bytes.toString()), id => id === artifactId ? head : null);
                return reply(result.status, result.data);
            }
            if (path !== '/v1/artifacts/content/upload') return reply(404, { error: 'Unexpected POST ' + path });
            const wire = readCarrierMutation(bytes);
            if (head) {
                writes += 1;
                if (databaseUnavailable && head.bodyVersion === 2) return reply(503, { error: scenario.code });
                if (scenario.mode === 'cut before') return request.socket.destroy();
                if (scenario.mode === 'server error') return reply(500, { error: 'internal_error' });
                if (scenario.mode === 'refusal' || scenario.mode === 'cut then forbidden' && head.bodyVersion === 2) return reply(403, { error: 'Forbidden' });
                if (scenario.mode === 'first conflict' || wire.expectedBodyVersion !== head.bodyVersion) {
                    return reply(200, { success: false, error: 'version-mismatch',
                        currentBodyVersion: head.bodyVersion, currentHeaderVersion: head.headerVersion });
                }
            }
            const blob = ArtifactBlobWriteV1Schema.parse(wire.blob);
            if (!blob.content) throw new Error('Expected binary upload');
            blobs.set(blob.blobId, { blobId: blob.blobId, content: blob.content });
            const version = (head?.bodyVersion ?? 0) + 1;
            head = { ...head, ...wire, id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'plain',
                headerVersion: version, bodyVersion: version, seq: version, createdAt: 1, updatedAt: version };
            editions.set(version, head);
            if (databaseUnavailable && version === 2) return reply(503, { error: scenario.code });
            if (version === 2 && scenario.mode.startsWith('cut ') && scenario.mode !== 'cut before') {
                request.socket.destroy();
                if (scenario.mode === 'cut then refused connection') {
                    homeStopped = new Promise<void>(resolve => server.close(() => resolve()));
                    server.closeAllConnections();
                }
                return;
            }
            return reply(200, { ...head, success: true });
        } catch (error) {
            reply(400, { error: String(error) });
        }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => server.listening
        ? new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
        : homeStopped);
    const endpoint = server.address();
    if (!endpoint || typeof endpoint === 'string') throw new Error('Expected local Home');
    const signal = new AbortController().signal;
    const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`, encryption: null };

    await runWithServerHttpBaseUrl(`http://127.0.0.1:${endpoint.port}`, async () => {
        const store = createAccountArtifactStore({ credentials, getAccountEncryptionMode: async () => 'plain' });
        await expect(store.create({ artifactId, header: { title: 'Deck' }, binary: { bytes: original, mime } }))
            .resolves.toMatchObject({ revision: { bodyVersion: 1 } });
        const executor = createActionExecutor({
            ...createUnavailableActionTransportDeps(),
            artifactAction: createCliArtifactActions({ store, beforeDelete: async () => { throw new Error('Unexpected delete'); },
                resolvePublishCaller: async () => null }),
        });
        const { resolveCurrentPluginMaterializationRef } = createPluginActionCallerMaterializationFixture(manifest.id);
        const actionAutomationPort = createEmptyActionAutomationPort(accountId);
        onTestFinished(() => actionAutomationPort.dispose());
        const actions = createPluginInvocationActionsService({
            seed: { plugin: { id: manifest.id, version: manifest.version }, occurrenceId: 'office',
                surface: 'ui', signal, isOccurrenceCurrent: () => true, resolveCurrentPluginMaterializationRef,
                admittedRequesterAccountId: accountId,
                approvalContext: { runtimeAccountId: accountId, actionAutomationPort,
                    mountedHostedUiEffect: true, presentUserArtifactUpdate: true },
            },
            actionExecutor: executor,
            invokeContributedAction: async () => { throw new Error('Unexpected contributed call'); },
        });
        const unusedFilePort = async () => { throw new Error('Unexpected plugin file port'); };
        const kit = await createPluginTestkit({ manifest, module: { activate }, services: {
            actions,
            fs: {
                getPluginDataDirectory: async () => directory, observeMachinePath: unusedFilePort, prepareDownload: unusedFilePort,
                readFile: unusedFilePort, writeFile: unusedFilePort, stat: unusedFilePort, list: unusedFilePort, remove: unusedFilePort,
            },
        } });
        onTestFinished(() => kit.dispose());
        const person = { requesterAccount: { accountId }, surface: 'ui' } as const;
        const source = { kind: 'artifact', artifactId, revision: '1' } as const;
        const place = { format: 'pptx', slide: 0, shapeId: 'slide:0:256:shape:1' } as const;
        const address = { v: 1, source, sha256: digest(original), place, label: 'Picture' };
        const target = await kit.invokeAction(OFFICE_ACTION_IDS.inspect, { address }, person) as { operationPlace: { picture: string } };
        expect(target.operationPlace.picture).toBeTruthy();
        const input = { address, changeId, operations: [{
            kind: 'replacePicture', place: { format: place.format, slideNumber: 1, shapeId: place.shapeId, picture: target.operationPlace.picture },
            image: { kind: 'sent', base64: image.toString('base64') },
        }] };
        const approvalArtifactId = randomUUID();
        let stored: TargetActionApprovalRequestV1 | undefined;
        let ready!: () => void;
        const waiting = new Promise<void>(resolve => { ready = resolve; });
        // Substitute only approval Artifact persistence. Admitting the decision and writing the receipt use the live path.
        const read = async () => stored ?? null;
        const update = async ({ request }: { request: TargetActionApprovalRequestV1 }) => {
            if (!stored) throw new Error('Missing approval');
            const transition = admitTargetActionApprovalTransition(stored, request);
            if (transition.ok) stored = TargetActionApprovalRequestV1Schema.parse(request);
            return transition;
        };
        onTestFinished(() => getSharedBlockingApprovalCoordinator().dispose());
        const requestCurrentIntent = createTargetActionCurrentIntentAdapter({
            read, update,
            create: async request => { stored = request; return { artifactId: approvalArtifactId, request }; },
            subscribeChanges: () => { ready(); return { dispose() {} }; },
        });
        const { dangerLevel, scopes, surfaces, confirmation, confirmationWhen } = officeActions[OFFICE_ACTION_IDS.edit];
        let executions = 0;
        const office = createTargetActionExecutor({
            resolve: () => ({
                qualifiedId: officeActionName('edit'), pluginId: manifest.id, localId: OFFICE_ACTION_IDS.edit,
                occurrenceId: 'office', sourceCustody: { kind: 'development', registeredRootId: 'office-root' },
                dangerLevel, scopes, surfaces, confirmation, confirmationWhen, hostAccess: [], input, accountId,
                policyFingerprint: 'a'.repeat(64),
            }),
            resolveHostBinding: async action => ({
                action, serviceBinding: createUnavailablePluginInvocationServiceBinding(action.occurrenceId, 'office-binding'),
            }),
            resolveAuthorizationFacts: () => ({
                generation: { targetGeneration: 'office', desiredGeneration: 'office', appliedGeneration: 'office' },
                resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [],
            }),
            requestCurrentIntent: request => requestCurrentIntent({ ...request, approvalInputCustody: 'live_only' }),
            invoke: async (_action, { currentIntentAdmitted }) => {
                expect(currentIntentAdmitted?.approvedBy).toEqual({ accountId });
                executions += 1;
                return { status: 'executed', value: await kit.invokeAction(OFFICE_ACTION_IDS.edit, input, { ...person, surface: 'agent' }) };
            },
        });
        const pending = office.execute({ pluginId: manifest.id, localId: OFFICE_ACTION_IDS.edit, input, surface: 'agent' });
        await Promise.race([waiting, pending.then(result => { throw new Error(JSON.stringify(result)); })]);
        expect(executions).toBe(0);
        const inbox = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            targetActionApprovalReplay: createTargetActionApprovalDecision({ read, update }) });
        await inbox.execute('approval.request.decide', { artifactId: approvalArtifactId, decision: 'approve' },
            { surface: 'cli', authority: 'present_user', runtimeAccountId: accountId });
        const failure = await pending;
        expect(executions).toBe(1);
        if (failure.status !== 'failed') throw new Error(JSON.stringify(failure));
        if (scenario.attempted) {
            const message = officeEnglish['plugins.documentPreviews.officePage.couldNotCheck'];
            expect.soft(failure).toMatchObject({
                code: 'action_outcome_unknown', message, retryable: false, data: { effectAttempted: true },
            });
            expect.soft(await read()).toMatchObject({
                status: 'outcome_unknown', execution: { ok: false, effectAttempted: true,
                    errorCode: 'approval_execution_outcome_unknown', error: 'approval_execution_outcome_unknown' },
            });
            const tool = formatHappierMcpToolFailure({ ok: false, errorCode: failure.code, error: failure.message });
            expect.soft(tool).toMatchObject({ isError: true, content: [{ type: 'text',
                text: JSON.stringify({ errorCode: 'action_outcome_unknown', error: message }) }] });
        } else {
            expect.soft(failure).toMatchObject({ code: scenario.code, message: scenario.message });
            expect.soft(failure).not.toHaveProperty('data.effectAttempted', true);
            expect.soft(await read()).toMatchObject({
                status: 'failed', execution: { ok: false, errorCode: scenario.code, error: scenario.message },
            });
        }
        if (scenario.mode === 'server error') expect.soft(failure).toHaveProperty('data.failureCause.httpStatus', 500);
        if (homeStopped) {
            await homeStopped;
            await new Promise<void>(resolve => server.listen(endpoint.port, '127.0.0.1', resolve));
        }
        const version = scenario.review === 'prepared' ? 2 : 1;
        expect(head.bodyVersion).toBe(version);
        const artifact = await store.read(artifactId);
        const opened = await store.readBinary({ artifactId, body: artifact!.body! });
        await expect(kit.invokeAction(OFFICE_ACTION_IDS.inspect, {
            source: { ...source, revision: String(version) }, observedSha256: digest(opened),
        }, person)).resolves.toMatchObject(scenario.review ? { kind: 'review', state: scenario.review, change: { changeId } }
            : { kind: 'no_review' });
        expect(writes).toBe(scenario.writes);
    });
}, 30_000);
