import { randomBytes } from 'node:crypto';
import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { verifyAccountPqEnrollmentV1, verifyAccountSigningKeyEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { bindApiSessionSocketMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import * as persistence from '@/persistence';
import type { Machine } from './types';
import { ApiMachineClient } from './apiMachine';

const { io } = vi.hoisted(() => ({ io: vi.fn() }));
vi.mock('socket.io-client', () => ({ io }));

const originalAdapter = axios.defaults.adapter;
afterEach(() => {
    axios.defaults.adapter = originalAdapter;
    vi.restoreAllMocks();
});

it('enrolls retained original recovery custody through the existing authenticated Account observation', async () => {
    const secret = randomBytes(32);
    const accountId = 'account-recovery-enrollment';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, credentialProvenance: 'stored_session' as const, encryption: { type: 'legacy' as const, secret } };
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(credentials);
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    bindApiSessionSocketMock(io, createApiSessionSocketStub());
    const homeId = 'srv_account_recovery_enrollment';
    const facts = { homeId, accountId, ed25519Pk: Buffer.from(deriveEd25519KeyPair(secret).publicKey).toString('base64url'), predecessorInstallations: [] };
    const requests: string[] = [];
    let enrolled = false;
    axios.defaults.adapter = async config => {
        const path = new URL(axios.getUri(config)).pathname;
        const method = config.method?.toUpperCase();
        const reply = (data: unknown) => ({ status: 200, statusText: 'OK', headers: {}, config, data });
        if (method === 'GET') {
            requests.push(`GET ${path}`);
            if (path === '/v1/account/profile') return reply({ id: accountId });
            if (path === '/v1/account/encryption/currentness') return reply(createAccountEncryptionCurrentnessFixture({
                mode: 'e2ee', ...(enrolled ? { pqEnrollmentAvailable: true as const } : {}),
            }));
        }
        if (method !== 'PATCH' || path !== '/v1/account/encryption') throw new Error(`Unexpected request: ${method} ${path}`);
        const operation = JSON.parse(String(config.data)) as { operation: string; mlDsa65Pk: string; xWingDraft11Pk: string; incumbentSignature: string; possessionSignature: string };
        requests.push(`PATCH ${operation.operation}`);
        if (operation.operation === 'prepare_pq_enrollment') return reply({ status: 'ready', ...facts });
        expect(operation.operation).toBe('enroll_pq');
        const enrollment = { binding: { v: 1, ...facts, mlDsa65Pk: operation.mlDsa65Pk, xWingDraft11Pk: operation.xWingDraft11Pk },
            incumbentSignature: operation.incumbentSignature, possessionSignature: operation.possessionSignature };
        expect(await verifyAccountPqEnrollmentV1(enrollment, facts)).not.toBeNull();
        enrolled = true;
        return reply({ status: 'enrolled', enrollment });
    };
    const createMachineClient = () => {
        const machine: Machine = { id: 'legacy-machine', encryptionMode: 'e2ee', metadata: null, metadataVersion: 0,
            daemonState: null, daemonStateVersion: 0, encryptionKey: secret, encryptionVariant: 'legacy' };
        return new ApiMachineClient(token, machine, undefined, { resolveCurrentServerIdentityId: () => homeId });
    };
    const client = createMachineClient();
    try {
        expect(await Promise.all([client.resolveAuthenticatedAccountId(), client.resolveAuthenticatedAccountId()])).toEqual([accountId, accountId]);
        await vi.waitFor(() => expect(enrolled).toBe(true));
        expect(requests).toEqual(['GET /v1/account/profile', 'GET /v1/account/encryption/currentness', 'PATCH prepare_pq_enrollment', 'PATCH enroll_pq']);
    } finally { await client.shutdown(); }
    const reopened = createMachineClient();
    try {
        expect(await reopened.resolveAuthenticatedAccountId()).toBe(accountId);
        await vi.dynamicImportSettled();
        expect(requests.filter(request => request.startsWith('PATCH'))).toHaveLength(2);
    } finally { await reopened.shutdown(); }
});

it('gives a Plain Account its signing key alone from historical recovery custody', async () => {
    const secret = randomBytes(32);
    const accountId = 'account-plain-signing-key';
    const homeId = 'srv_account_plain_signing_key';
    const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
    const credentials = { token, credentialProvenance: 'stored_session' as const, accountE2eeCustody: 'historical' as const,
        encryption: { type: 'legacy' as const, secret } };
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(credentials);
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    bindApiSessionSocketMock(io, createApiSessionSocketStub());
    const requests: string[] = [];
    axios.defaults.adapter = async config => {
        const path = new URL(axios.getUri(config)).pathname;
        const reply = (data: unknown) => ({ status: 200, statusText: 'OK', headers: {}, config, data });
        if (path === '/v1/account/profile') return reply({ id: accountId });
        if (path === '/v1/account/encryption/currentness') return reply(createAccountEncryptionCurrentnessFixture({
            mode: 'plain', signingKeyEnrollmentRequired: true,
        }));
        if (config.method?.toUpperCase() !== 'PATCH' || path !== '/v1/account/encryption') throw new Error(`Unexpected request: ${path}`);
        const body = JSON.parse(String(config.data)) as { operation: string; mlDsa65Pk: string; incumbentSignature: string; possessionSignature: string };
        expect(await verifyAccountSigningKeyEnrollmentV1(body, { homeId, accountId,
            ed25519Pk: Buffer.from(deriveEd25519KeyPair(secret).publicKey).toString('base64url') })).toBe(true);
        requests.push(body.operation);
        return reply({ status: 'signing_key_enrolled', mlDsa65Pk: body.mlDsa65Pk });
    };
    const machine: Machine = { id: 'plain-machine', encryptionMode: 'plain', metadata: null, metadataVersion: 0,
        daemonState: null, daemonStateVersion: 0, encryptionKey: secret, encryptionVariant: 'legacy' };
    const client = new ApiMachineClient(token, machine, undefined, { resolveCurrentServerIdentityId: () => homeId });
    try {
        expect(await client.resolveAuthenticatedAccountId()).toBe(accountId);
        await vi.waitFor(() => expect(requests).toEqual(['enroll_signing_key']));
    } finally { await client.shutdown(); }
});
