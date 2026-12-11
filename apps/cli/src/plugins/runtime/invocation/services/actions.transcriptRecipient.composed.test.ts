import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { sealEncryptedDataKeyEnvelopeV1, TranscriptOpenedFollowOutputV1Schema } from '@happier-dev/protocol';
import axios from 'axios';
import nacl from 'tweetnacl';
import { expect, it, vi } from 'vitest';

import { encodeBase64, encrypt } from '@/api/encryption';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import {
    createAccountEncryptionCurrentnessFixture,
    createSessionNotificationContextFixture,
    createSessionRuntimeManagedSubtreeRecordFixture,
} from '@/testkit/backends/sessionFixtures';

import { createPluginActionCallerMaterializationFixture } from './actionCaller.testkit';
import { createPluginInvocationServiceBinding } from './factory';
import { createProductionPluginInvocationServiceOwners } from './production';

it('follows opened shared transcript and metadata as the admitted viewer while retaining owner and unrelated Account outcomes', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-cli-plugin-transcript-recipient-' }, async () => {
        const sessionId = 'cmwiqxdcs00r2mcnz01awx7f5';
        const sessionKey = new Uint8Array(32).fill(21);
        const credentialsFor = (accountId: string, seed: number) => {
            const machineKey = new Uint8Array(32).fill(seed);
            return {
                token: `header.${Buffer.from(JSON.stringify({ sub: accountId, tokenEpoch: 4 })).toString('base64url')}.signature`,
                encryption: { type: 'dataKey' as const, machineKey, publicKey: nacl.box.keyPair.fromSecretKey(machineKey).publicKey },
            };
        };
        const viewer = credentialsFor('recipient', 17);
        const owner = credentialsFor('owner', 18);
        const unrelated = credentialsFor('unrelated', 19);
        const privatePath = '/owner/private/working-directory';
        const presentation = {
            v: 1, operationId: '4c879513-e26b-4dac-9583-fe10819de525', revision: 4,
            kind: 'materialize', status: 'running', phase: 'validating',
        } as const;
        const agentState = { requests: { request: { tool: 'write', arguments: { path: privatePath }, createdAt: 1 } } };
        const fields = buildSessionMetadataEnvelopeFields({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            credentials: owner, accountEncryptionMode: 'e2ee', storedContentMode: 'e2ee', encryptionKey: sessionKey,
            encryptionVariant: 'dataKey',
            metadata: { name: 'Shared transcript', path: privatePath, host: 'owner-host', externalSessionOperationPresentationV1: presentation },
            agentState,
        });
        const rowFor = (credentials: typeof viewer) => ({
            id: sessionId, encryptionMode: 'e2ee' as const, metadataLayoutVersion: fields.metadataLayoutVersion,
            metadata: fields.sharedMetadata.ciphertext,
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'session', suite: 'legacy', dataKey: sessionKey, recipientPublicKey: credentials.encryption.publicKey,
                randomBytes: length => new Uint8Array(length).fill(22),
            })),
        });
        const ownerRow = { ...createSessionNotificationContextFixture(sessionId), ...rowFor(owner),
            ownerMetadata: fields.ownerMetadata, agentState: fields.agentState, agentStateVersion: 3 };
        const sharedRow = createSessionRuntimeManagedSubtreeRecordFixture(rowFor(viewer));
        const message = { role: 'agent', content: { type: 'message', message: 'A shared answer' } };
        const storedMessage = { id: 'stored-message', seq: 1, updatedAt: 1, createdAt: 1, messageRole: 'agent',
            content: { t: 'encrypted', c: encodeBase64(encrypt(sessionKey, 'dataKey', message)) } };
        vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
            if (String(input).endsWith('/v1/features/authenticated')) {
                return Response.json({ features: { sessions: { enabled: true } }, capabilities: {} });
            }
            throw new Error(`Unexpected Home request: ${String(input)}`);
        }));
        const reads = vi.spyOn(axios, 'get').mockImplementation(async (url, config) => {
            const path = new URL(url).pathname;
            const requesterToken = config?.headers?.Authorization;
            if (path === '/v1/account/encryption/currentness') {
                return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'e2ee' }) };
            }
            if (path === `/v2/sessions/${sessionId}`) {
                if (requesterToken === `Bearer ${viewer.token}`) return { status: 200, data: { session: sharedRow } };
                if (requesterToken === `Bearer ${owner.token}`) return { status: 200, data: { session: ownerRow } };
                return { status: 404, data: { error: 'session-not-found' } };
            }
            if (path === `/v1/sessions/${sessionId}/messages`) {
                if (requesterToken === `Bearer ${unrelated.token}`) return { status: 404, data: { error: 'session-not-found' } };
                return { status: 200, data: { messages: [storedMessage], hasMore: false, nextBeforeSeq: null, nextAfterSeq: 1 } };
            }
            if (path === '/v2/sessions' || path === '/v2/sessions/archived') {
                return { status: 200, data: { sessions: [], nextCursor: null, hasNext: false } };
            }
            throw new Error(`Unexpected Home read: ${path}`);
        });
        const writes = vi.spyOn(axios, 'post').mockImplementation(async url => {
            if (url.endsWith('/lookup-by-tags')) return { status: 200, data: { sessions: [] } };
            throw new Error(`Unexpected Home write: ${url}`);
        });
        const pluginId = 'acme.transcript';
        const { resolveCurrentPluginMaterializationRef } = createPluginActionCallerMaterializationFixture(pluginId);
        const follow = async (accountId: string, credentials: typeof viewer) => {
            const lifetime = new AbortController();
            const owners = createProductionPluginInvocationServiceOwners({
                loggerSink: { write: () => undefined },
                actionExecutor: createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials }),
                invokeContributedAction: async () => ({
                    status: 'unavailable', code: 'fixture_has_no_contributed_target', message: 'Fixture has no contributed target',
                }),
            });
            const occurrenceId = `follow-${accountId}`;
            const { actions } = owners.createServices({
                plugin: { id: pluginId, version: '1.0.0' },
                contribution: { id: 'follow', qualifiedId: `${pluginId}/actions/follow` },
                occurrenceId,
                correlationId: occurrenceId,
                surface: 'background',
                admittedRequesterAccountId: accountId,
                resolveCurrentPluginMaterializationRef,
                signal: lifetime.signal,
                isOccurrenceCurrent: () => !lifetime.signal.aborted,
            }, createPluginInvocationServiceBinding(occurrenceId, `binding-${accountId}`));
            try {
                return await actions.execute('transcript.follow', {
                    sessionId, cursor: '0', leaseId: occurrenceId, projection: 'openedMessagesV1', sharedMetadataVersion: -1,
                });
            } finally {
                lifetime.abort();
            }
        };
        try {
            const ownerOutput = TranscriptOpenedFollowOutputV1Schema.parse(await follow('owner', owner));
            expect(ownerOutput).toMatchObject({ agentState: { version: 3 }, sharedMetadata: { value: { externalSessionOperationPresentationV1: presentation } } });
            const sharedOutput = TranscriptOpenedFollowOutputV1Schema.parse(await follow('recipient', viewer));
            expect(sharedOutput).toMatchObject({
                ok: true, projection: 'openedMessagesV1', items: [{ content: { t: 'plain', v: message } }], nextCursor: '1',
                agentState: null, sharedMetadata: { value: { externalSessionOperationPresentationV1: presentation } },
            });
            expect(JSON.stringify(sharedOutput)).not.toContain(privatePath);
            await expect(follow('unrelated', unrelated)).rejects.toMatchObject({ code: 'session_not_found' });
        } finally {
            reads.mockRestore();
            writes.mockRestore();
            vi.unstubAllGlobals();
        }
    });
});
