import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import { expect, it } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import {
    createExternalActionDaemonDispatchResponseV1,
    ExternalActionDaemonDispatchRequestSchema,
    prepareExternalActionResponseEnvelopeV1,
} from '@happier-dev/protocol/actions';
import { db } from '@/storage/db';
import { auth } from '@/app/auth/auth';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableErrorHandlers } from '@/app/api/utils/enableErrorHandlers';
import { registerRemoteMcpRoutes } from '@/app/api/routes/mcp/registerRemoteMcpRoutes';
import { remoteMcpTestRequest } from '@/app/api/routes/mcp/remoteMcpTestWire';
import { createSocketRoomDiscoveryHarness } from '@/app/api/testkit/socketHarness';
import { createEnrolledE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { prepareCurrentE2eeAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { createExternalActionDaemonDispatcher } from './externalActionDispatcher';

it('places a directly shared and a restricted-Team guest Send on each guest’s own Computer', async () => {
    const homeUrl = 'https://guest-send.happier.example';
    const harness = await createLightSqliteHarness({ tempDirPrefix: 'guest-send-placement-', initAuth: true,
        env: {
            HAPPIER_SERVER_IDENTITY_ID: 'srv_guest_send_placement',
            HAPPIER_PUBLIC_SERVER_URL: homeUrl,
            AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
            HAPPIER_FEATURE_SHARING_SESSION__ENABLED: 'true',
        },
    });
    const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    try {
        const owner = await createEnrolledE2eeFixtureAccount();
        const direct = await createEnrolledE2eeFixtureAccount();
        const teamGuest = await createEnrolledE2eeFixtureAccount();
        const signIn = { kind: 'home_method', methodId: 'key_challenge' } as const;
        const team = await db.team.create({ data: {
            name: 'Team with required sign-in',
            authenticationPolicy: { v: 1, mode: 'restricted', accepted: [signIn] },
            memberships: { create: [{ accountId: owner.id, role: 'owner' }, { accountId: teamGuest.id, role: 'member' }] },
        } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), active: true,
            encryptionMode: 'e2ee', metadata: 'encrypted-owner-metadata', currentStorageState: 'hosted' } });
        await db.sessionGrant.createMany({ data: [
            { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id, accountId: direct.id, accessLevel: 'edit' },
            { principalKind: 'team', sessionId: session.id, createdByAccountId: owner.id, teamId: team.id,
                accessLevel: 'edit', effectiveAt: new Date() },
        ] });
        async function createMachine(accountId: string) {
            return await db.machine.create({ data: {
                id: randomUUID(), accountId, metadata: 'encrypted-host-metadata', active: true, lastActiveAt: new Date(),
                installationId: randomUUID(), installationMlDsa65PublicKey: installationKeyPairFixture().publicKey,
                operationProtocolCapabilitiesRevision: 1,
                operationProtocolCapabilities: { externalActionExecutionAuthorization: { protocolVersions: [1] },
                    sessionInputAdmission: { protocolVersions: [1, 2] } },
            } });
        }
        const directMachine = await createMachine(direct.id);
        const teamMachine = await createMachine(teamGuest.id);
        const ownerMachine = await createMachine(owner.id);
        async function connect(accountId: string, proved: boolean) {
            const tokenId = randomUUID();
            return await auth.createApiToken({ accountId, tokenId,
                label: await prepareCurrentE2eeAccountApiTokenLabel(accountId, tokenId, 'Guest placement'),
                ...(proved ? { authenticationEvidence: [signIn] } : {}),
                grant: { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource: `${homeUrl}/mcp`, scope: 'mcp:tools' } },
            });
        }
        const directAssistant = await connect(direct.id, false);
        const qualifiedTeamAssistant = await connect(teamGuest.id, true);
        const unqualifiedTeamAssistant = await connect(teamGuest.id, false);

        const deliveries: ReturnType<typeof ExternalActionDaemonDispatchRequestSchema.parse>[] = [];
        const dispatch = createExternalActionDaemonDispatcher({
            io: createSocketRoomDiscoveryHarness(async () => [{ connected: true, data: {} }]),
            forwardRpc: async ({ callParams }) => {
                const delivered = ExternalActionDaemonDispatchRequestSchema.parse(callParams);
                deliveries.push(delivered);
                return { ok: true, result: createExternalActionDaemonDispatchResponseV1(prepareExternalActionResponseEnvelopeV1({
                    v: 1, actionId: delivered.actionId, requestId: delivered.envelope.requestId,
                    execution: { ok: true, result: { status: 'accepted', localId: delivered.envelope.requestId } },
                })) };
            },
        });
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        enableErrorHandlers(app);
        registerRemoteMcpRoutes(app, { dispatch });
        await app.ready();

        const send = async (token: string, machineId?: string) => {
            const response = await app.inject(remoteMcpTestRequest({ method: 'POST', url: '/mcp',
                headers: { authorization: `Bearer ${token}` },
                payload: { jsonrpc: '2.0', id: 1, method: 'tools/call',
                    params: { name: 'action_execute', arguments: {
                        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, ...(machineId ? { machineId } : {}),
                        input: { sessionId: session.id, localId: randomUUID(), message: 'Guest placement', reply: 'none' },
                    } } },
            }));
            expect(response.statusCode, response.body).toBe(200);
            return response.json().result;
        };
        for (const [label, guest, ownMachine, assistant] of [
            ['direct share', direct, directMachine, directAssistant],
            ['restricted Team', teamGuest, teamMachine, qualifiedTeamAssistant],
        ] as const) {
            for (const target of [ownMachine.id, undefined]) {
                const result = await send(assistant.token, target);
                expect(result.isError, `${label}, ${target ? 'named' : 'automatic'}: ${JSON.stringify(result)}`).toBeUndefined();
                expect(JSON.parse(result.content[0].text)).toMatchObject({ status: 'accepted' });
                const delivered = deliveries.shift();
                if (!delivered?.executionAuthorization) throw new Error('Expected the Home-signed relay to the guest');
                expect(await auth.verifyExternalActionExecutionAuthorization(delivered.executionAuthorization.token))
                    .toMatchObject({ accountId: guest.id, machineId: ownMachine.id, credentialId: assistant.tokenId,
                        actionId: SESSION_MESSAGE_SEND_ACTION_ID_V1, target: target ? { kind: 'machine', machineId: target }
                            : { kind: 'session', sessionId: session.id } });
            }
        }
        const unproved = await send(unqualifiedTeamAssistant.token);
        expect(unproved.isError).toBe(true);
        expect(JSON.parse(unproved.content[0].text)).toMatchObject({ errorCode: 'e2ee_machine_required' });
        const foreign = await send(qualifiedTeamAssistant.token, ownerMachine.id);
        expect(foreign.isError).toBe(true);
        expect(JSON.parse(foreign.content[0].text)).toMatchObject({ errorCode: 'target_not_local' });
        expect(deliveries).toEqual([]);
    } finally {
        await app.close();
        await harness.close();
    }
}, 120_000);
