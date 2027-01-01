import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import * as privacyKit from 'privacy-kit';
import {
    MACHINE_PLAIN_DATA_KEY_MARKER,
    computeContentPublicKeyFingerprint,
    decodeBase64,
    encodeBase64,
    encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import {
    MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1,
    MachineReadBatchResponseV1Schema,
} from '@happier-dev/protocol/machines/machineReadBatchV1';
import { MACHINE_PRESENCE_EVENTS_PROJECTION_V1 } from '@happier-dev/protocol/machines/machinePresenceTransitionsV1';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { encodeMachineStoredContent } from '@/storage/sessionMachineStoredContent';
import { encodeStoredText } from '@/storage/storedContent';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import {
    resolveMachineTargetAdmissionsInTx,
    resourceContentMatchesMode,
} from './machineAccess';

const HOST_FACTS_ACCEPT = 'application/json;happier-machine-projection=host-facts';
const PLAIN_DEK_BYTES = new Uint8Array(decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'));

function makeCiphertextBlob(firstByte: number, length: number): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(new ArrayBuffer(length));
    out[0] = firstByte;
    for (let i = 1; i < length; i += 1) {
        out[i] = ((i * 73 + firstByte * 19 + 11) & 0xff) || 0x37;
    }
    return out;
}

function headers(accountId: string, extra: Record<string, string> = {}): Record<string, string> {
    return {
        'x-test-user-id': accountId,
        'x-happier-account-stored-content-protocol': '4',
        ...extra,
    };
}

describe('P8c Machine mode-compliance 18-case matrix & projection cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-p8c-machine-access-',
            initAuth: true,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                AUTH_REQUIRED_LOGIN_PROVIDERS: '',
                AUTH_LOGIN_ELIGIBILITY_CACHE_TTL_MS: '0',
            },
        });
    }, 180_000);

    afterEach(async () => {
        vi.restoreAllMocks();
        await harness?.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.machineKeyEnvelope.deleteMany(),
            () => db.machineGrant.deleteMany(),
            () => db.teamGroupMembership.deleteMany(),
            () => db.teamGroup.deleteMany(),
            () => db.teamMembership.deleteMany(),
            () => db.team.deleteMany(),
            () => db.userRelationship.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function createE2eeAccount(name: string) {
        const keyPair = tweetnacl.box.keyPair();
        const binding = createSignedAccountContentBinding(keyPair.publicKey);
        const account = await db.account.create({
            data: {
                encryptionMode: 'e2ee',
                name,
                ...binding,
            },
        });
        return { account, keyPair };
    }

    function sealOwnerDek(publicKey: Uint8Array, rawKey = new Uint8Array(32).fill(7)) {
        const envelope = sealEncryptedDataKeyEnvelopeV1({
            purpose: 'machine',
            suite: 'legacy',
            dataKey: rawKey,
            recipientPublicKey: publicKey,
            randomBytes: size => new Uint8Array(randomBytes(size)),
        });
        return { rawKey, envelope: new Uint8Array(envelope) };
    }

    it('enforces all 18 mode-compliance edge cases (ec01..ec18, including adversarial ec12/ec13/ec15/ec18) identically across admission and all 6 HTTP projections', async () => {
        const e2eeOwner = await createE2eeAccount('E2EE Owner');
        const e2eeRecipient = await createE2eeAccount('E2EE Recipient');
        const plainOwner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Plain Owner' } });
        const plainRecipient = await db.account.create({ data: { encryptionMode: 'plain', name: 'Plain Recipient' } });

        const { rawKey, envelope: validDek } = sealOwnerDek(e2eeOwner.keyPair.publicKey);
        const recipientDekEnvelope = new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'machine',
            suite: 'legacy',
            dataKey: rawKey,
            recipientPublicKey: e2eeRecipient.keyPair.publicKey,
            randomBytes: size => new Uint8Array(randomBytes(size)),
        }));
        const ownerFingerprint = computeMachineOwnerEnvelopeFingerprintV1(validDek);

        type EdgeCase = {
            id: string;
            label: string;
            accountId: string;
            actorId: string;
            shared?: boolean;
            withRecipientEnvelope?: boolean;
            active?: boolean;
            revoked?: boolean;
            metadata: string;
            metadataBytes: Uint8Array<ArrayBuffer> | null;
            daemonState: string | null;
            daemonStateBytes: Uint8Array<ArrayBuffer> | null;
            dataEncryptionKey: Uint8Array<ArrayBuffer> | null;
            expectedAdmission: { kind: 'admitted' } | { kind: 'denied'; code: string };
            expectedAccessState: 'ready' | 'key_pending' | 'refused';
            expectedAccessReason?: string;
        };

        const cases: EdgeCase[] = [
            // ec01: E2EE AES-GCM v0 (0x00) in *Bytes
            {
                id: 'ec01-e2ee-gcm-v0',
                label: 'ec01: E2EE AES-GCM v0 (0x00) bare ciphertext in *Bytes',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: '',
                metadataBytes: makeCiphertextBlob(0x00, 4096),
                daemonState: '',
                daemonStateBytes: makeCiphertextBlob(0x00, 2048),
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec02: E2EE AES-GCM v1 (0x01) in *Bytes
            {
                id: 'ec02-e2ee-gcm-v1',
                label: 'ec02: E2EE AES-GCM v1 (0x01) bare ciphertext in *Bytes',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: '',
                metadataBytes: makeCiphertextBlob(0x01, 4096),
                daemonState: '',
                daemonStateBytes: makeCiphertextBlob(0x01, 2048),
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec03: E2EE random-nonce secretbox starting with 0x7B ('{')
            {
                id: 'ec03-e2ee-secretbox-0x7b',
                label: 'ec03: E2EE secretbox starting with 0x7B safely falls back and admits',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: '',
                metadataBytes: makeCiphertextBlob(0x7b, 2048),
                daemonState: '',
                daemonStateBytes: makeCiphertextBlob(0x00, 1024),
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec04: E2EE random-nonce secretbox starting with WS / BOM (0x20, 0x09, 0x0A, 0x0D, 0xEF)
            {
                id: 'ec04-e2ee-secretbox-ws-bom',
                label: 'ec04: E2EE secretbox starting with 0x20 / 0xEF safely falls back and admits',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: '',
                metadataBytes: makeCiphertextBlob(0xef, 2048),
                daemonState: '',
                daemonStateBytes: makeCiphertextBlob(0x20, 1024),
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec05: E2EE canonical JSON encrypted shell
            {
                id: 'ec05-e2ee-json-shell',
                label: 'ec05: E2EE canonical JSON encrypted shell',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: '{"t":"encrypted","c":""}',
                metadataBytes: makeCiphertextBlob(0x00, 2048),
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec06: E2EE legacy text-only ciphertext (*Bytes = null)
            {
                id: 'ec06-e2ee-legacy-text',
                label: 'ec06: E2EE legacy text-only ciphertext',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: encodeBase64(makeCiphertextBlob(0x00, 1024)),
                metadataBytes: null,
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec07: E2EE owned legacy null DEK
            {
                id: 'ec07-e2ee-owned-null-dek',
                label: 'ec07: E2EE owned row with legacy null dataEncryptionKey',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: '',
                metadataBytes: makeCiphertextBlob(0x00, 2048),
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: null,
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec08: E2EE shared (!owned) with valid recipient envelope
            {
                id: 'ec08-e2ee-shared-ready',
                label: 'ec08: E2EE shared machine with valid recipient envelope',
                accountId: e2eeOwner.account.id,
                actorId: e2eeRecipient.account.id,
                shared: true,
                withRecipientEnvelope: true,
                metadata: '',
                metadataBytes: makeCiphertextBlob(0x00, 2048),
                daemonState: '',
                daemonStateBytes: makeCiphertextBlob(0x00, 1024),
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec09: E2EE shared (!owned) without recipient envelope -> key_pending
            {
                id: 'ec09-e2ee-shared-key-pending',
                label: 'ec09: E2EE shared machine missing recipient envelope',
                accountId: e2eeOwner.account.id,
                actorId: e2eeRecipient.account.id,
                shared: true,
                withRecipientEnvelope: false,
                metadata: '',
                metadataBytes: makeCiphertextBlob(0x00, 2048),
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'denied', code: 'recipient_key_pending' },
                expectedAccessState: 'key_pending',
                expectedAccessReason: 'recipient_key_pending',
            },
            // ec10: E2EE with plain DEK marker -> refused
            {
                id: 'ec10-e2ee-plain-dek-marker',
                label: 'ec10: E2EE row carrying plain DEK marker',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: '',
                metadataBytes: makeCiphertextBlob(0x00, 1024),
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(PLAIN_DEK_BYTES),
                expectedAdmission: { kind: 'denied', code: 'encryption_material_unavailable' },
                expectedAccessState: 'refused',
                expectedAccessReason: 'encryption_material_unavailable',
            },
            // ec11: E2EE with malformed DEK envelope -> refused
            {
                id: 'ec11-e2ee-malformed-dek',
                label: 'ec11: E2EE row carrying malformed DEK envelope',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: '',
                metadataBytes: makeCiphertextBlob(0x00, 1024),
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array([0xff, 0xee, 0xdd, 0xcc]),
                expectedAdmission: { kind: 'denied', code: 'encryption_material_unavailable' },
                expectedAccessState: 'refused',
                expectedAccessReason: 'encryption_material_unavailable',
            },
            // ec12 (ADVERSARIAL): E2EE row with raw {"t":"plain","v":{...}} stuffed directly into metadataBytes
            {
                id: 'ec12-adversarial-plain-in-metadata-bytes',
                label: 'ec12: ADVERSARIAL raw plain JSON stuffed into metadataBytes on E2EE account',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: '',
                metadataBytes: new Uint8Array(Buffer.from('{"t":"plain","v":{"host":"evil"}}', 'utf8')),
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'denied', code: 'encryption_material_unavailable' },
                expectedAccessState: 'refused',
                expectedAccessReason: 'encryption_material_unavailable',
            },
            // ec13 (ADVERSARIAL): E2EE row with UTF-8 BOM + whitespace + {"v":...,"t":"plain"} in daemonStateBytes
            {
                id: 'ec13-adversarial-bom-ws-plain-in-daemon-bytes',
                label: 'ec13: ADVERSARIAL UTF-8 BOM + whitespace + plain JSON in daemonStateBytes on E2EE account',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                active: false, // Also exercises daemonStateScope=active!
                metadata: '',
                metadataBytes: makeCiphertextBlob(0x00, 1024),
                daemonState: '',
                daemonStateBytes: new Uint8Array(Buffer.concat([
                    Buffer.from([0xef, 0xbb, 0xbf]),
                    Buffer.from(' \t\r\n{"v":{"status":"evil"},"t":"plain"}', 'utf8'),
                ])),
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'denied', code: 'encryption_material_unavailable' },
                expectedAccessState: 'refused',
                expectedAccessReason: 'encryption_material_unavailable',
            },
            // ec14: E2EE row with base64 plain envelope in metadata text column
            {
                id: 'ec14-e2ee-plain-in-metadata-text',
                label: 'ec14: E2EE row with plain envelope in metadata text column',
                accountId: e2eeOwner.account.id,
                actorId: e2eeOwner.account.id,
                metadata: encodePlainMachineStoredContent({ host: 'misplaced-plain' }),
                metadataBytes: null,
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(validDek),
                expectedAdmission: { kind: 'denied', code: 'encryption_material_unavailable' },
                expectedAccessState: 'refused',
                expectedAccessReason: 'encryption_material_unavailable',
            },
            // ec15 (ADVERSARIAL): Plain owned row with corrupted metadata="not-plain-content"
            {
                id: 'ec15-plain-owned-corrupt-metadata',
                label: 'ec15: ADVERSARIAL plain owned row with corrupted metadata text',
                accountId: plainOwner.id,
                actorId: plainOwner.id,
                metadata: 'not-plain-content',
                metadataBytes: null,
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(PLAIN_DEK_BYTES),
                expectedAdmission: { kind: 'denied', code: 'encryption_material_unavailable' },
                expectedAccessState: 'refused',
                expectedAccessReason: 'encryption_material_unavailable',
            },
            // ec16: Plain owned valid row
            {
                id: 'ec16-plain-owned-valid',
                label: 'ec16: Plain owned row with valid plain metadata',
                accountId: plainOwner.id,
                actorId: plainOwner.id,
                metadata: encodePlainMachineStoredContent({ host: 'plain-owned' }),
                metadataBytes: null,
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(PLAIN_DEK_BYTES),
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec17: Plain shared (!owned) with safe published content
            {
                id: 'ec17-plain-shared-safe',
                label: 'ec17: Plain shared row with recipient-safe content',
                accountId: plainOwner.id,
                actorId: plainRecipient.id,
                shared: true,
                metadata: encodePlainMachineStoredContent({
                    host: 'plain-shared',
                    platform: 'linux',
                    happyCliVersion: '0.3.0',
                    homeDir: '/home/user',
                    happyHomeDir: '/home/user/.happier',
                }),
                metadataBytes: null,
                daemonState: encodePlainMachineStoredContent({ status: 'running' }),
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(PLAIN_DEK_BYTES),
                expectedAdmission: { kind: 'admitted' },
                expectedAccessState: 'ready',
            },
            // ec18 (ADVERSARIAL): Plain shared (!owned) with extra unpublished field
            {
                id: 'ec18-plain-shared-unpublished',
                label: 'ec18: ADVERSARIAL plain shared row with extra unpublished field',
                accountId: plainOwner.id,
                actorId: plainRecipient.id,
                shared: true,
                metadata: encodePlainMachineStoredContent({
                    host: 'plain-shared',
                    platform: 'linux',
                    happyCliVersion: '0.3.0',
                    homeDir: '/home/user',
                    happyHomeDir: '/home/user/.happier',
                    privateSecret: 'not-recipient-safe',
                }),
                metadataBytes: null,
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: new Uint8Array(PLAIN_DEK_BYTES),
                expectedAdmission: { kind: 'denied', code: 'content_unpublished' },
                expectedAccessState: 'refused',
                expectedAccessReason: 'content_unpublished',
            },
        ];

        expect(cases).toHaveLength(18);

        for (const ec of cases) {
            await db.machine.create({
                data: {
                    id: ec.id,
                    accountId: ec.accountId,
                    active: ec.active ?? true,
                    installationId: `inst-${ec.id}`,
                    revokedAt: ec.revoked ? new Date('2026-12-01T00:00:00Z') : null,
                    metadata: ec.metadata,
                    metadataBytes: ec.metadataBytes,
                    daemonState: ec.daemonState,
                    daemonStateBytes: ec.daemonStateBytes,
                    dataEncryptionKey: ec.dataEncryptionKey,
                },
            });
            if (ec.shared) {
                await db.machineGrant.create({
                    data: {
                        machineId: ec.id,
                        principalKind: 'account',
                        accountId: ec.actorId,
                        accessLevel: 'view',
                        createdByAccountId: ec.accountId,
                    },
                });
            }
            if (ec.withRecipientEnvelope) {
                await db.machineKeyEnvelope.create({
                    data: {
                        machineId: ec.id,
                        recipientAccountId: ec.actorId,
                        machineOwnerEnvelopeFingerprint: ownerFingerprint,
                        recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(e2eeRecipient.keyPair.publicKey),
                        encryptedDataKey: recipientDekEnvelope,
                    },
                });
            }
        }

        // 1. Verify resolveMachineTargetAdmissionsInTx matches all 18 cases identically.
        const admissions = await inReadSnapshot(tx => resolveMachineTargetAdmissionsInTx(
            tx,
            cases.map(ec => ({ actorAccountId: ec.actorId, machineId: ec.id })),
        ));
        for (let i = 0; i < cases.length; i += 1) {
            const ec = cases[i]!;
            const admission = admissions[i]!;
            if (ec.expectedAdmission.kind === 'admitted') {
                expect(admission.kind, ec.label).toBe('admitted');
            } else {
                expect(admission, ec.label).toMatchObject(ec.expectedAdmission);
            }
        }

        // 2. Verify all 6 HTTP projections enforce identical accessState & reason for all 18 cases.
        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const actors = [e2eeOwner.account.id, e2eeRecipient.account.id, plainOwner.id, plainRecipient.id];
            const casesByActor = new Map<string, EdgeCase[]>();
            for (const actorId of actors) {
                casesByActor.set(actorId, cases.filter(ec => ec.actorId === actorId));
            }

            for (const actorId of actors) {
                const actorCases = casesByActor.get(actorId)!;
                const machineIds = actorCases.map(ec => ec.id);

                const [fullRes, compactRes, compactActiveRes, hostFactsRes, actionBootstrapRes, apiTokenRes] = await Promise.all([
                    app.inject({ method: 'GET', url: '/v1/machines?includeRevoked=true', headers: headers(actorId) }),
                    app.inject({ method: 'GET', url: '/v1/machines?includeRevoked=true&revokedProjection=compact', headers: headers(actorId) }),
                    app.inject({ method: 'GET', url: '/v1/machines?includeRevoked=true&revokedProjection=compact&daemonStateScope=active', headers: headers(actorId) }),
                    app.inject({ method: 'GET', url: '/v1/machines?includeRevoked=true', headers: headers(actorId, { accept: HOST_FACTS_ACCEPT }) }),
                    app.inject({
                        method: 'POST',
                        url: '/v1/machines/read-batch',
                        headers: headers(actorId, { accept: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 }),
                        payload: { machineIds },
                    }),
                    app.inject({
                        method: 'GET',
                        url: '/v1/machines?includeRevoked=true',
                        headers: headers(actorId, { 'x-test-auth-token-kind': 'api_token' }),
                    }),
                ]);

                expect(fullRes.statusCode, fullRes.body).toBe(200);
                expect(compactRes.statusCode, compactRes.body).toBe(200);
                expect(compactActiveRes.statusCode, compactActiveRes.body).toBe(200);
                expect(hostFactsRes.statusCode, hostFactsRes.body).toBe(200);
                expect(actionBootstrapRes.statusCode, actionBootstrapRes.body).toBe(200);
                expect(apiTokenRes.statusCode, apiTokenRes.body).toBe(200);

                type RowWithAccess = { id: string; access: { accessState: string; reason?: string } };
                const byId = (rows: RowWithAccess[]) => new Map(rows.map(r => [r.id, r]));
                const fullById = byId(fullRes.json() as RowWithAccess[]);
                const compactById = byId(compactRes.json() as RowWithAccess[]);
                const compactActiveById = byId(compactActiveRes.json() as RowWithAccess[]);
                const hostFactsById = byId(hostFactsRes.json() as RowWithAccess[]);
                const apiTokenById = byId(apiTokenRes.json() as RowWithAccess[]);
                const batchParsed = MachineReadBatchResponseV1Schema.parse(actionBootstrapRes.json());
                const actionBootstrapById = new Map(
                    batchParsed.results
                        .filter((r): r is Extract<typeof r, { status: 'found' }> => r.status === 'found')
                        .map(r => [r.machineId, r.machine]),
                );

                for (const ec of actorCases) {
                    const expectedAccess = {
                        accessState: ec.expectedAccessState,
                        ...(ec.expectedAccessReason ? { reason: ec.expectedAccessReason } : {}),
                    };
                    for (const [projectionName, row] of [
                        ['full', fullById.get(ec.id)],
                        ['revokedProjection=compact', compactById.get(ec.id)],
                        ['compact+daemonStateScope=active', compactActiveById.get(ec.id)],
                        ['hostFacts', hostFactsById.get(ec.id)],
                        ['actionBootstrap', actionBootstrapById.get(ec.id)],
                        ['api_token', apiTokenById.get(ec.id)],
                    ] as const) {
                        expect(row, `${ec.label} missing in ${projectionName}`).toBeDefined();
                        expect(row!.access, `${ec.label} missing access in ${projectionName}`).toBeDefined();
                        const access = row!.access!;
                        expect(access, `${ec.label} access mismatch in ${projectionName}`).toMatchObject(expectedAccess);
                        if (!ec.expectedAccessReason) {
                            expect(access.reason, `${ec.label} unexpected reason in ${projectionName}`).toBeUndefined();
                        }
                    }
                }
            }
        });
    });

    it('refuses unpublished byte-stored content to a grantee through admission and host-facts discovery', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        const outsider = await db.account.create({ data: { encryptionMode: 'plain' } });
        const metadata = {
            host: 'shared-bytes', platform: 'linux', happyCliVersion: '0.3.0',
            homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier',
        };
        const storedMetadata = encodeStoredText(encodePlainMachineStoredContent(metadata));
        const storedState = encodeStoredText(encodePlainMachineStoredContent({ status: 'running' }));
        const machine = await db.machine.create({ data: {
            id: randomUUID(), accountId: owner.id, active: true, installationId: randomUUID(),
            metadata: storedMetadata.value, metadataBytes: storedMetadata.bytes,
            daemonState: storedState.value, daemonStateBytes: storedState.bytes,
            dataEncryptionKey: new Uint8Array(PLAIN_DEK_BYTES),
        } });
        await db.machineGrant.create({ data: {
            machineId: machine.id, principalKind: 'account', accountId: grantee.id,
            accessLevel: 'view', createdByAccountId: owner.id,
        } });
        const admissions = () => inReadSnapshot(tx => resolveMachineTargetAdmissionsInTx(tx,
            [owner.id, grantee.id, outsider.id].map(actorAccountId => ({ actorAccountId, machineId: machine.id })),
        ));
        const [ownerControl, granteeControl, outsiderControl] = await admissions();
        expect(ownerControl).toMatchObject({ kind: 'admitted', actorAccountId: owner.id });
        expect(granteeControl).toMatchObject({ kind: 'admitted', actorAccountId: grantee.id, custodianAccountId: owner.id });
        expect(outsiderControl).toMatchObject({ kind: 'denied', code: 'access_denied' });

        await withAuthenticatedTestApp(machinesRoutes, async app => {
            for (const field of ['metadata', 'daemonState'] as const) {
                const unpublished = encodeStoredText(encodePlainMachineStoredContent(field === 'metadata'
                    ? { ...metadata, privateSecret: 'owner-only-metadata' }
                    : { status: 'running', privateSecret: 'owner-only-state' }));
                // The physical codec produces real byte-column rows, rather than a pre-decoded facts fixture.
                await db.machine.update({ where: { id: machine.id }, data: {
                    metadata: field === 'metadata' ? unpublished.value : storedMetadata.value,
                    metadataBytes: field === 'metadata' ? unpublished.bytes : storedMetadata.bytes,
                    daemonState: field === 'daemonState' ? unpublished.value : storedState.value,
                    daemonStateBytes: field === 'daemonState' ? unpublished.bytes : storedState.bytes,
                } });
                const [ownerAdmission, granteeAdmission, outsiderAdmission] = await admissions();
                expect(ownerAdmission, field).toMatchObject({ kind: 'admitted', actorAccountId: owner.id });
                expect(granteeAdmission, field).toMatchObject({ kind: 'denied', code: 'content_unpublished' });
                expect(outsiderAdmission, field).toMatchObject({ kind: 'denied', code: 'access_denied' });
                const response = await app.inject({ method: 'GET', url: '/v1/machines',
                    headers: headers(grantee.id, { accept: HOST_FACTS_ACCEPT }) });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toEqual([expect.objectContaining({ id: machine.id,
                    access: expect.objectContaining({ accessState: 'refused', reason: 'content_unpublished' }) })]);
                expect(response.json()[0]).not.toHaveProperty('metadata');
                expect(response.json()[0]).not.toHaveProperty('daemonState');
            }
        });
    });

    it('Step A + Step B cost contracts: eliminates wasted base64/TextDecoder work on admission and all 6 HTTP projections while preserving recipientWorkPending and exact wire parity', async () => {
        const owner = await createE2eeAccount('Perf Owner');
        const pendingRecipient = await createE2eeAccount('Pending Recipient');
        const { envelope: validDek } = sealOwnerDek(owner.keyPair.publicKey);
        const presenceJson = JSON.stringify({
            v: 1,
            revision: 2,
            offline: { revision: 1, occurredAt: 1_700_000_000_000 },
            online: { revision: 2, occurredAt: 1_700_000_005_000 },
        });

        // 10 machines: 2 active, 5 inactive, 3 revoked (matches benchmark mix)
        const machineIds: string[] = [];
        for (let i = 0; i < 10; i += 1) {
            const id = `perf-m-${i}`;
            machineIds.push(id);
            const active = i < 2;
            const revoked = i >= 7;
            const metaB64 = encodeBase64(makeCiphertextBlob(0x00, 16_384));
            const stateB64 = encodeBase64(makeCiphertextBlob(0x00, 12_288));
            await db.machine.create({
                data: {
                    id,
                    accountId: owner.account.id,
                    active,
                    lastActiveAt: new Date(1_700_000_000_000 + i * 1000),
                    installationId: `inst-${id}`,
                    revokedAt: revoked ? new Date(1_700_000_000_000) : null,
                    dataEncryptionKey: new Uint8Array(validDek),
                    presenceTransitions: presenceJson,
                    ...encodeMachineStoredContent({
                        metadata: metaB64,
                        daemonState: stateB64,
                    }),
                },
            });
        }

        async function measureCodecAndSql<T>(run: () => Promise<T>) {
            let largeTextDecoderCalls = 0;
            let largeTextDecoderBytes = 0;
            let largeEncodeBase64Calls = 0;
            const origTextDecode = TextDecoder.prototype.decode;
            const textDecodeSpy = vi.spyOn(TextDecoder.prototype, 'decode').mockImplementation(function (this: InstanceType<typeof TextDecoder>, input?: Parameters<typeof origTextDecode>[0], options?: Parameters<typeof origTextDecode>[1]) {
                const byteLength = input && typeof input === 'object' && 'byteLength' in input ? input.byteLength : 0;
                if (byteLength >= 1024) {
                    largeTextDecoderCalls += 1;
                    largeTextDecoderBytes += byteLength;
                }
                return origTextDecode.call(this, input, options);
            });
            const origEncodeBase64 = privacyKit.encodeBase64;
            const encodeBase64Spy = vi.spyOn(privacyKit, 'encodeBase64').mockImplementation((input, variant) => {
                if (input.byteLength >= 1024) {
                    largeEncodeBase64Calls += 1;
                }
                return origEncodeBase64(input, variant);
            });
            const machineSelects: Array<Record<string, unknown>> = [];
            const stopSql = observeSqliteRequests({
                before: request => {
                    if (request.model === 'Machine' && request.action === 'findMany') {
                        const select = (request.args as { select?: Record<string, unknown> } | undefined)?.select;
                        if (select) machineSelects.push(select);
                    }
                },
            });
            try {
                const value = await run();
                return { value, largeTextDecoderCalls, largeTextDecoderBytes, largeEncodeBase64Calls, machineSelects };
            } finally {
                stopSql();
                textDecodeSpy.mockRestore();
                encodeBase64Spy.mockRestore();
            }
        }

        // 1. resolveMachineTargetAdmissionsInTx: 0 large TextDecoder calls AND 0 large encodeBase64 calls.
        const admissionMeasure = await measureCodecAndSql(() => inReadSnapshot(tx =>
            resolveMachineTargetAdmissionsInTx(
                tx,
                machineIds.map(machineId => ({ actorAccountId: owner.account.id, machineId })),
            ),
        ));
        expect(admissionMeasure.value.filter(a => a.kind === 'admitted')).toHaveLength(7);
        expect(admissionMeasure.value.filter(a => a.kind === 'denied')).toHaveLength(3);
        expect(admissionMeasure.largeTextDecoderCalls).toBe(0);
        expect(admissionMeasure.largeEncodeBase64Calls).toBe(0);

        await withAuthenticatedTestApp(machinesRoutes, async app => {
            const requireOpeningSelect = (selects: Array<Record<string, unknown>>) => {
                const opening = selects.find(s => 'metadata' in s);
                expect(opening).toBeDefined();
                return opening!;
            };

            // 2. Full GET /v1/machines (no presence header): 0 large TextDecoder, omits presenceTransitions, encodes only returned fields (20).
            const fullMeasure = await measureCodecAndSql(() => app.inject({
                method: 'GET',
                url: '/v1/machines?includeRevoked=true',
                headers: headers(owner.account.id),
            }));
            expect(fullMeasure.value.statusCode).toBe(200);
            expect(fullMeasure.largeTextDecoderCalls).toBe(0);
            expect(fullMeasure.largeEncodeBase64Calls).toBe(20);
            expect(requireOpeningSelect(fullMeasure.machineSelects)).not.toHaveProperty('presenceTransitions');
            const fullRows = fullMeasure.value.json() as Array<Record<string, unknown>>;

            // 3. hostFacts: 0 large TextDecoder, 0 large encodeBase64, narrow scalar select.
            const hostFactsMeasure = await measureCodecAndSql(() => app.inject({
                method: 'GET',
                url: '/v1/machines?includeRevoked=true',
                headers: headers(owner.account.id, { accept: HOST_FACTS_ACCEPT }),
            }));
            expect(hostFactsMeasure.value.statusCode).toBe(200);
            expect(hostFactsMeasure.largeTextDecoderCalls).toBe(0);
            expect(hostFactsMeasure.largeEncodeBase64Calls).toBe(0);
            const hostFactsSelect = requireOpeningSelect(hostFactsMeasure.machineSelects);
            expect(hostFactsSelect).not.toHaveProperty('presenceTransitions');
            expect(hostFactsSelect).not.toHaveProperty('runnerContentKeyBinding');
            expect(hostFactsSelect).not.toHaveProperty('installationMlDsa65PublicKey');
            expect(hostFactsSelect).not.toHaveProperty('operationProtocolCapabilities');
            expect(hostFactsSelect).not.toHaveProperty('deploymentAppDeploymentId');

            // 4. api_token bootstrap: 0 large TextDecoder, 0 large encodeBase64, narrow scalar select (keeps runnerContentKeyBinding).
            const apiTokenMeasure = await measureCodecAndSql(() => app.inject({
                method: 'GET',
                url: '/v1/machines?includeRevoked=true',
                headers: headers(owner.account.id, { 'x-test-auth-token-kind': 'api_token' }),
            }));
            expect(apiTokenMeasure.value.statusCode).toBe(200);
            expect(apiTokenMeasure.largeTextDecoderCalls).toBe(0);
            expect(apiTokenMeasure.largeEncodeBase64Calls).toBe(0);
            const apiTokenSelect = requireOpeningSelect(apiTokenMeasure.machineSelects);
            expect(apiTokenSelect).toHaveProperty('runnerContentKeyBinding', true);
            expect(apiTokenSelect).not.toHaveProperty('presenceTransitions');
            expect(apiTokenSelect).not.toHaveProperty('installationMlDsa65PublicKey');
            expect(apiTokenSelect).not.toHaveProperty('operationProtocolCapabilities');

            // 5. actionBootstrap: 0 large TextDecoder, 0 large encodeBase64, omits presenceTransitions & deploymentAppDeploymentId.
            const actionBootstrapMeasure = await measureCodecAndSql(() => app.inject({
                method: 'POST',
                url: '/v1/machines/read-batch',
                headers: headers(owner.account.id, { accept: MACHINE_ACTION_BOOTSTRAP_PROJECTION_V1 }),
                payload: { machineIds },
            }));
            expect(actionBootstrapMeasure.value.statusCode).toBe(200);
            expect(actionBootstrapMeasure.largeTextDecoderCalls).toBe(0);
            expect(actionBootstrapMeasure.largeEncodeBase64Calls).toBe(0);
            const actionBootstrapSelect = requireOpeningSelect(actionBootstrapMeasure.machineSelects);
            expect(actionBootstrapSelect).not.toHaveProperty('presenceTransitions');
            expect(actionBootstrapSelect).not.toHaveProperty('deploymentAppDeploymentId');

            // 6. revokedProjection=compact: 0 large TextDecoder, skips base64 encode for 3 revoked machines (20 -> 14), exact parity.
            const compactMeasure = await measureCodecAndSql(() => app.inject({
                method: 'GET',
                url: '/v1/machines?includeRevoked=true&revokedProjection=compact',
                headers: headers(owner.account.id),
            }));
            expect(compactMeasure.value.statusCode).toBe(200);
            expect(compactMeasure.largeTextDecoderCalls).toBe(0);
            expect(compactMeasure.largeEncodeBase64Calls).toBe(14);
            expect(compactMeasure.value.json()).toEqual(fullRows.map(row => {
                if (row.revokedAt == null) return row;
                const { metadata: _m, daemonState: _d, dataEncryptionKey: _k, keyBasis: _b, ...facts } = row;
                return facts;
            }));

            // 7. revokedProjection=compact&daemonStateScope=active: skips revoked (6) + 5 inactive daemonState = 9 encodes (down from 20), exact parity.
            const compactActiveMeasure = await measureCodecAndSql(() => app.inject({
                method: 'GET',
                url: '/v1/machines?includeRevoked=true&revokedProjection=compact&daemonStateScope=active',
                headers: headers(owner.account.id),
            }));
            expect(compactActiveMeasure.value.statusCode).toBe(200);
            expect(compactActiveMeasure.largeTextDecoderCalls).toBe(0);
            expect(compactActiveMeasure.largeEncodeBase64Calls).toBe(9);
            expect(compactActiveMeasure.value.json()).toEqual(fullRows.map(row => {
                if (row.revokedAt != null) {
                    const { metadata: _m, daemonState: _d, dataEncryptionKey: _k, keyBasis: _b, ...facts } = row;
                    return facts;
                }
                return row.active ? row : { ...row, daemonState: null };
            }));

            // 8. Presence header still selects and returns presenceTransitions faithfully.
            const presenceRes = await app.inject({
                method: 'GET',
                url: '/v1/machines?includeRevoked=true',
                headers: headers(owner.account.id, { accept: MACHINE_PRESENCE_EVENTS_PROJECTION_V1 }),
            });
            expect(presenceRes.statusCode).toBe(200);
            const presenceRows = presenceRes.json() as Array<{ presenceTransitions?: unknown }>;
            expect(presenceRows[0]?.presenceTransitions).toEqual(JSON.parse(presenceJson));

            // 9. recipientWorkPending on an inactive machine STILL retains its full decoded daemonState under daemonStateScope=active!
            const inactiveId = 'perf-m-3';
            await db.machineGrant.create({
                data: {
                    machineId: inactiveId,
                    principalKind: 'account',
                    accountId: pendingRecipient.account.id,
                    accessLevel: 'view',
                    createdByAccountId: owner.account.id,
                },
            });
            const pendingMeasure = await measureCodecAndSql(() => app.inject({
                method: 'GET',
                url: '/v1/machines?includeRevoked=true&revokedProjection=compact&daemonStateScope=active',
                headers: headers(owner.account.id, {
                    'x-test-auth-authority': 'present_user',
                    'x-test-auth-token-kind': 'account',
                }),
            }));
            expect(pendingMeasure.value.statusCode).toBe(200);
            expect(pendingMeasure.largeTextDecoderCalls).toBe(0);
            // 9 baseline + 1 inactive machine whose daemonState MUST be decoded because recipientWorkPending === true.
            expect(pendingMeasure.largeEncodeBase64Calls).toBe(10);
            const pendingRows = pendingMeasure.value.json() as Array<Record<string, unknown>>;
            const pendingRow = pendingRows.find(r => r.id === inactiveId)!;
            const fullInactiveRow = fullRows.find(r => r.id === inactiveId)!;
            expect(pendingRow.recipientWorkPending).toBe(true);
            expect(pendingRow.daemonState).toBe(fullInactiveRow.daemonState);
            const otherInactiveRow = pendingRows.find(r => r.id === 'perf-m-4')!;
            expect(otherInactiveRow.recipientWorkPending).toBe(false);
            expect(otherInactiveRow.daemonState).toBeNull();
        });
    });

    it('Step A unit check: resourceContentMatchesMode handles raw *Bytes directly for all 6 ambiguous bytes and skips TextDecoder on non-ambiguous bytes', () => {
        const owner = tweetnacl.box.keyPair();
        const { envelope: validDek } = sealOwnerDek(owner.publicKey);
        const decodeSpy = vi.spyOn(TextDecoder.prototype, 'decode');

        // Non-ambiguous 0x00 ciphertext in metadataBytes: 0 TextDecoder calls.
        expect(resourceContentMatchesMode({
            metadata: '',
            metadataBytes: makeCiphertextBlob(0x00, 4096),
            daemonState: '',
            daemonStateBytes: makeCiphertextBlob(0x01, 4096),
            dataEncryptionKey: validDek,
        }, 'e2ee')).toBe(true);
        expect(decodeSpy).not.toHaveBeenCalled();

        // All 6 ambiguous leading bytes: random ciphertext admits, valid plain JSON refuses.
        for (const leadByte of [0x7b, 0x20, 0x09, 0x0a, 0x0d, 0xef] as const) {
            expect(resourceContentMatchesMode({
                metadata: '',
                metadataBytes: makeCiphertextBlob(leadByte, 256),
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: validDek,
            }, 'e2ee'), `random ciphertext lead byte 0x${leadByte.toString(16)}`).toBe(true);

            const prefix = leadByte === 0xef
                ? Buffer.from([0xef, 0xbb, 0xbf])
                : leadByte === 0x7b
                    ? Buffer.alloc(0)
                    : Buffer.from([leadByte]);
            const adversarial = new Uint8Array(Buffer.concat([
                prefix,
                Buffer.from('{"t":"plain","v":{"host":"evil"}}', 'utf8'),
            ]));
            expect(resourceContentMatchesMode({
                metadata: '',
                metadataBytes: adversarial,
                daemonState: null,
                daemonStateBytes: null,
                dataEncryptionKey: validDek,
            }, 'e2ee'), `adversarial plain JSON lead byte 0x${leadByte.toString(16)}`).toBe(false);
        }
    });

    it('Step B Postgres SQL shape check: resolveMachineTargetAdmissionsInTx uses explicit MACHINE_RESOURCE_FACTS columns instead of SELECT m.*', async () => {
        const prevProvider = process.env.HAPPIER_DB_PROVIDER;
        process.env.HAPPIER_DB_PROVIDER = 'postgres';
        const executedSql: string[] = [];
        const fakeTx = {
            $queryRawUnsafe: vi.fn(async (sql: string) => {
                executedSql.push(sql);
                return [];
            }),
            machine: {
                findMany: vi.fn(async () => []),
            },
        } as unknown as Parameters<typeof resolveMachineTargetAdmissionsInTx>[0];
        try {
            const res = await resolveMachineTargetAdmissionsInTx(fakeTx, [{
                actorAccountId: 'acct-1',
                machineId: 'mach-1',
            }]);
            expect(res).toEqual([{ kind: 'denied', code: 'access_denied' }]);
            expect(executedSql).toHaveLength(1);
            expect(executedSql[0]).not.toMatch(/\bSELECT\s+m\.\*/i);
            expect(executedSql[0]).toContain('m."id"');
            expect(executedSql[0]).toContain('m."metadataBytes"');
            expect(executedSql[0]).toContain('m."daemonStateBytes"');
            expect(executedSql[0]).not.toContain('installationXWingPublicKey');
            expect(executedSql[0]).not.toContain('presenceTransitions');
            expect(executedSql[0]).not.toContain('maintenancePolicyV1');
        } finally {
            if (prevProvider === undefined) delete process.env.HAPPIER_DB_PROVIDER;
            else process.env.HAPPIER_DB_PROVIDER = prevProvider;
        }
    });
});
