import { installationKeyPairFixture } from '../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { randomUUID } from 'node:crypto';
import { decodeBase64 } from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { signExternalActionMachineRequestV1, signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { computeExternalActionRequestEnvelopeDigestV1, encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { MachineOperationProtocolCapabilitiesV1Schema } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { auth } from './auth';
import { verifyExternalActionDomainExecutionRequest, verifyExternalActionMachineRpcExecution } from './externalActionExecutionAuthorization';

describe("the second step of an Agent's admitted Action", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-admitted-second-step-', initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const createComputer = async (accountId: string) => {
        const keys = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId, active: true, lastActiveAt: new Date(),
            metadata: encodePlainMachineStoredContent({ host: 'computer', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/agent', happyHomeDir: '/home/agent/.happier' }), metadataVersion: 1,
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            operationProtocolCapabilitiesRevision: 1, operationProtocolCapabilities: MachineOperationProtocolCapabilitiesV1Schema.parse({
                requesterExecutionIsolation: { protocolVersions: [1] }, externalActionExecutionAuthorization: { protocolVersions: [1] } }) } });
        return { id: machine.id, installationId: machine.installationId!, secretKey: keys.secretKey };
    };
    const createSession = async (accountId: string, machineId: string) => {
        const session = await db.session.create({ data: { accountId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId, machineId, sessionId: session.id, data: 'source' } });
        return session.id;
    };
    /** An Agent's Session asks on a computer; its Action was admitted there for the Session's own person. */
    const openCase = async (asker: 'owner' | 'guest' = 'owner') => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const guest = await db.account.create({ data: { encryptionMode: 'plain' } });
        const computer = await createComputer(owner.id);
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: owner.id, machineId: computer.id,
            principal: { kind: 'account', accountId: guest.id }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        const account = asker === 'owner' ? owner : guest;
        const sessionId = await createSession(account.id, computer.id);
        const resolveCurrentSessionMachine = async () => computer.id;
        const target = { kind: 'machine' as const, machineId: computer.id };
        const admit = async (actionId: ActionId, input: object) => {
            const envelope = { v: 1 as const, requestId: randomUUID(), target, input: { ...input } };
            const authorization = await auth.mintExternalActionExecutionAuthorization({ accountId: account.id,
                serverIdentityId: await getOrCreateServerIdentityId(), authentication: { kind: 'terminal', tokenEpoch: account.tokenEpoch },
                actionId, machineId: computer.id, target, requestId: envelope.requestId,
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
                    sourceTurnId: 'turn', callerPermissionMode: null, requestId: envelope.requestId },
                sessionActionSource: { machineId: computer.id, installationId: computer.installationId },
            }, { resolveCurrentSessionMachine });
            const http = async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown, signer = computer) =>
                await verifyExternalActionDomainExecutionRequest({ authorizationToken: authorization.token, effectActionId: actionId,
                    encodedTarget: encodeExternalActionResolvedTargetV1(target), method, path, body, resolveCurrentSessionMachine,
                    machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token, effectActionId: actionId, target,
                        installationId: computer.installationId, requestId: envelope.requestId, method, path, body, privateKey: signer.secretKey }) }) !== null;
            const rpc = async (machineId: string, name: string, { params = { agentId: 'acp' }, sent = envelope }:
                Readonly<{ params?: object; sent?: typeof envelope }> = {}) => {
                const request = { method: `${machineId}:${name}`, requestId: randomUUID(), params: { ...params } };
                return await verifyExternalActionMachineRpcExecution({ v: 1, authorization, effectActionId: actionId, target,
                    installationId: computer.installationId, machineSignature: signExternalActionMachineRpcRequestV1({
                        authorizationToken: authorization.token, effectActionId: actionId, target, installationId: computer.installationId,
                        ...request, privateKey: computer.secretKey }) },
                { ...request, originalActionEnvelope: sent, resolveCurrentSessionMachine }) !== null;
            };
            return { http, rpc, envelope };
        };
        return { owner, guest, computer, sessionId, admit };
    };

    const change = { content: { t: 'plain', v: { v: 1, servers: [], bindings: [] } }, expectedRevision: 1,
        referencedSavedSecretIds: [], savedSecretRevisions: [] };

    it("replaces the person's own MCP catalog row, and only for an MCP change", async () => {
        const f = await openCase();
        const set = await f.admit('mcp.servers.tools.set', { serverId: 'linear', tools: { write: 'allow' } });
        expect({ read: await set.http('GET', MCP_SERVER_CATALOG_ROWS_ROUTE_V1), change: await set.http('POST', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, change),
            erase: await set.http('POST', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, { ...change, content: null }),
            settings: await set.http('GET', '/v2/account/settings'),
            otherComputer: await set.http('POST', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, change, await createComputer(f.guest.id)),
        }).toEqual({ read: true, change: true, erase: false, settings: false, otherComputer: false });
        const rules = await f.admit('mcp.rules.set', {});
        const use = await f.admit('session.capabilities.set', {});
        const install = await f.admit('skills.install', {});
        for (const [step, read, write] of [[rules, true, true], [use, true, false], [install, false, false]] as const) {
            expect([await step.http('GET', MCP_SERVER_CATALOG_ROWS_ROUTE_V1), await step.http('POST', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, change)]).toEqual([read, write]);
        }
        // A guest's Agent can't change the catalog from somebody else's computer.
        const guest = await (await openCase('guest')).admit('mcp.servers.tools.set', { serverId: 'linear', tools: { write: 'allow' } });
        expect(await guest.http('POST', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, change)).toBe(false);
    });

    it("starts the person's first MCP catalog, and only for an MCP change", async () => {
        const f = await openCase();
        const first = { ...change, expectedRevision: 'absent', sourceSettingsVersion: 0 };
        const write = async (actionId: ActionId, body: object = first, signer = f.computer) =>
            await (await f.admit(actionId, {})).http('POST', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, body, signer);
        expect({ create: await write('mcp.servers.create'), rules: await write('mcp.rules.set'),
            unnamedSettings: await write('mcp.servers.create', { ...change, expectedRevision: 'absent' }),
            settings: await (await f.admit('mcp.servers.create', {})).http('GET', '/v2/account/settings'),
            use: await write('session.capabilities.set'), skill: await write('prompt_registry.install'), read: await write('mcp.servers.list'),
            otherComputer: await write('mcp.servers.create', first, await createComputer(f.guest.id)),
        }).toEqual({ create: true, rules: true, unnamedSettings: false, settings: false, use: false, skill: false, read: false, otherComputer: false });
        const guest = await (await openCase('guest')).admit('mcp.servers.create', {});
        expect(await guest.http('POST', MCP_SERVER_CATALOG_ROWS_ROUTE_V1, first)).toBe(false);
    });

    it('changes what the Session that asked uses, and no other Session', async () => {
        const f = await openCase();
        const other = await createSession(f.owner.id, f.computer.id);
        const patch = { mode: 'owner', metadataLayoutVersion: 1,
            expectedOwnerMetadata: { t: 'plain', v: { v: 1 } }, ownerMetadata: { t: 'plain', v: { v: 1 } },
            sharedMetadata: { ciphertext: '{}', expectedVersion: 0 }, agentState: { ciphertext: null, expectedVersion: 0 } };
        const stranger = await createSession(f.guest.id, f.computer.id);
        for (const actionId of ['skills.install', 'skills.found.adopt', 'prompt_registry.install', 'session.capabilities.set'] as const) {
            const change = await f.admit(actionId, {});
            const write = (sessionId: string, signer = f.computer) => change.http('PATCH', `/v2/sessions/${sessionId}`, patch, signer);
            expect({ actionId, own: await write(f.sessionId), other: await write(other), stranger: await write(stranger),
                opaque: await change.http('PATCH', `/v2/sessions/${f.sessionId}`, { archived: true }),
                otherComputer: await write(f.sessionId, await createComputer(f.guest.id)),
            }).toEqual({ actionId, own: true, other: false, stranger: false, opaque: false, otherComputer: false });
        }
        const read = await f.admit('skills.list', {});
        expect(await read.http('PATCH', `/v2/sessions/${f.sessionId}`, patch)).toBe(false);
        // A guest's Agent can't do it from somebody else's computer.
        const guest = await openCase('guest');
        expect(await (await guest.admit('session.capabilities.set', {})).http('PATCH', `/v2/sessions/${guest.sessionId}`, patch)).toBe(false);
    });

    it('installs an added Agent on the computers the admitted call named, and on no other', async () => {
        const f = await openCase();
        const [second, third] = [await createComputer(f.owner.id), await createComputer(f.owner.id)];
        const input = { fromRegistry: { sourceId: 'acp', itemId: 'agent', version: '1.0.0' }, installOn: [f.computer.id, second.id] };
        const add = await f.admit('agents.acp.backends.installFromRegistry', input);
        for (const method of [RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, RPC_METHODS.CAPABILITIES_DETECT, RPC_METHODS.DAEMON_AGENTS_INSTALL_START]) {
            expect({ method, own: await add.rpc(f.computer.id, method), second: await add.rpc(second.id, method), third: await add.rpc(third.id, method),
                // Another computer written in after the admission isn't part of it.
                added: await add.rpc(third.id, method, { sent: { ...add.envelope, input: { ...input, installOn: [third.id] } } }),
            }).toEqual({ method, own: true, second: true, third: false, added: false });
        }
        expect(await add.rpc(second.id, RPC_METHODS.DAEMON_AGENTS_INSTALL_CANCEL)).toBe(false);
        const guest = await openCase('guest');
        const asked = await guest.admit('agents.acp.backends.installFromRegistry', { ...input, installOn: [guest.computer.id] });
        expect(await asked.rpc(guest.computer.id, RPC_METHODS.DAEMON_AGENTS_INSTALL_START)).toBe(false);
    });
});
