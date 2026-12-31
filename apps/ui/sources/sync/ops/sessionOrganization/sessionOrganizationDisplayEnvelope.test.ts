import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { describe, expect, it, vi } from 'vitest';

import {
    createLegacyAccountEncryptionCurrentnessFixture,
    createPlainAccountEncryptionCurrentnessFixture,
} from '@/dev/testkit/fixtures/accountEncryptionCurrentness';

const secret = new Uint8Array(32).fill(7);
const credentials = { token: 'token-a', secret: encodeBase64(secret, 'base64url') };
// A plain Account's device holds no Account encryption key.
const plainCredentials = { token: 'token-a' };

function currentnessRequest(mode: 'plain' | 'e2ee' = 'e2ee') {
    const currentness = mode === 'plain' ? createPlainAccountEncryptionCurrentnessFixture()
        : createLegacyAccountEncryptionCurrentnessFixture({ secret });
    return vi.fn(async (path: string) => {
        expect(path).toBe('/v1/account/encryption/currentness');
        return Response.json(currentness);
    });
}

describe('session organization display envelopes', () => {
    it('keeps display payloads plain for plain-storage accounts', async () => {
        const request = currentnessRequest('plain');
        const { prepareSessionOrganizationDisplayEnvelope } = await import('./sessionOrganizationDisplayEnvelope');

        await expect(prepareSessionOrganizationDisplayEnvelope({
            credentials: plainCredentials,
            request,
            value: { label: 'Project A' },
        })).resolves.toEqual({ t: 'plain', v: { label: 'Project A' } });
    });

    it.each([
        ['undefined', undefined],
        ['function', () => undefined],
        ['symbol', Symbol('organization')],
        ['NaN', Number.NaN],
        ['Infinity', Number.POSITIVE_INFINITY],
        ['BigInt', 1n],
    ])('rejects a non-JSON plain %s value before returning a write envelope', async (_label, value) => {
        const request = currentnessRequest('plain');
        const { prepareSessionOrganizationDisplayEnvelope } = await import('./sessionOrganizationDisplayEnvelope');

        await expect(prepareSessionOrganizationDisplayEnvelope({
            credentials: plainCredentials,
            request,
            value,
        })).rejects.toThrow();
    });

    it('preserves retained encrypted display payloads when token-only credentials have no account key', async () => {
        const {
            openSessionOrganizationDisplayEnvelope,
            openSessionOrganizationSnapshotDisplayEnvelopes,
        } = await import('./sessionOrganizationDisplayEnvelope');
        const tokenOnlyCredentials = { token: 'token-only' };
        const request = currentnessRequest();
        const encryptedDisplay = { t: 'encrypted' as const, c: 'retained-ciphertext' };

        await expect(openSessionOrganizationDisplayEnvelope({
            credentials: tokenOnlyCredentials,
            request,
            envelope: encryptedDisplay,
        })).resolves.toEqual({
            envelope: encryptedDisplay,
            displayState: {
                status: 'locked',
                reason: 'account_key_unavailable',
            },
        });
        await expect(openSessionOrganizationSnapshotDisplayEnvelopes({
            credentials: tokenOnlyCredentials,
            request,
            snapshot: {
                schemaVersion: 1,
                version: 1,
                pins: [{
                    sessionId: 'session-1',
                    sortKey: null,
                    pinnedAt: 1,
                    listPinned: true,
                    railPinned: false,
                }],
                folders: [{
                    folderId: 'folder-1',
                    folderKey: 'folder-1',
                    parentFolderId: null,
                    parentFolderKey: null,
                    display: encryptedDisplay,
                    sortKey: null,
                    archivedAt: null,
                    createdAt: 1,
                    updatedAt: 1,
                }],
                folderAssignments: [{
                    sessionId: 'session-1',
                    folderId: 'folder-1',
                }],
                tags: [{
                    tagId: 'tag-1',
                    tagKey: 'private/tag/key',
                    sortKey: null,
                    display: encryptedDisplay,
                    archivedAt: null,
                    createdAt: 1,
                    updatedAt: 1,
                }],
                tagAssignments: [{
                    sessionId: 'session-1',
                    tagIds: ['tag-1'],
                }],
                orderEntries: [{
                    scopeKind: 'group',
                    scopeKey: 'group-1',
                    itemKind: 'folder',
                    itemKey: 'folder-1',
                    sortKey: '0001',
                }],
                labels: [{
                    labelKind: 'workspace',
                    scopeKey: 'private/workspace/key',
                    display: encryptedDisplay,
                    archivedAt: null,
                    createdAt: 1,
                    updatedAt: 1,
                }],
            },
        })).resolves.toMatchObject({
            pins: [{ sessionId: 'session-1' }],
            folders: [{
                folderId: 'folder-1',
                display: encryptedDisplay,
                displayState: {
                    status: 'locked',
                    reason: 'account_key_unavailable',
                },
            }],
            folderAssignments: [{
                sessionId: 'session-1',
                folderId: 'folder-1',
            }],
            tags: [{
                tagId: 'tag-1',
                display: encryptedDisplay,
                displayState: {
                    status: 'locked',
                    reason: 'account_key_unavailable',
                },
            }],
            tagAssignments: [{
                sessionId: 'session-1',
                tagIds: ['tag-1'],
            }],
            orderEntries: [{
                itemKind: 'folder',
                itemKey: 'folder-1',
            }],
            labels: [{
                labelKind: 'workspace',
                scopeKey: 'private/workspace/key',
                display: encryptedDisplay,
                displayState: {
                    status: 'locked',
                    reason: 'account_key_unavailable',
                },
            }],
        });
    });

    it('retains a wrong-key or malformed encrypted display as explicitly unreadable', async () => {
        const {
            openSessionOrganizationDisplayEnvelope,
        } = await import('./sessionOrganizationDisplayEnvelope');
        const encryptedDisplay = {
            t: 'encrypted' as const,
            c: 'not-an-account-scoped-ciphertext',
        };

        await expect(openSessionOrganizationDisplayEnvelope({
            credentials,
            request: currentnessRequest(),
            envelope: encryptedDisplay,
        })).resolves.toEqual({
            envelope: encryptedDisplay,
            displayState: {
                status: 'locked',
                reason: 'content_unreadable',
            },
        });
    });

    it('preserves server-declared unavailable display state without treating a null envelope as readable', async () => {
        const {
            openSessionOrganizationFolderDisplay,
            openSessionOrganizationSnapshotDisplayEnvelopes,
        } = await import('./sessionOrganizationDisplayEnvelope');
        const folder = {
            folderId: 'folder-locked',
            folderKey: 'private/folder/key',
            parentFolderId: null,
            parentFolderKey: null,
            sortKey: null,
            display: null,
            displayState: {
                status: 'unavailable' as const,
                reason: 'storage_mode_mismatch' as const,
            },
            archivedAt: null,
            createdAt: 1,
            updatedAt: 1,
        };

        await expect(openSessionOrganizationFolderDisplay({
            credentials,
            folder,
        })).resolves.toMatchObject({
            folderId: 'folder-locked',
            display: null,
            displayState: {
                status: 'locked',
                reason: 'storage_mode_mismatch',
            },
        });
        await expect(openSessionOrganizationSnapshotDisplayEnvelopes({
            credentials,
            snapshot: {
                schemaVersion: 1,
                version: 1,
                pins: [],
                folders: [folder],
                folderAssignments: [],
                tags: [],
                tagAssignments: [],
                orderEntries: [],
                labels: [],
            },
        })).resolves.toMatchObject({
            folders: [{
                folderId: 'folder-locked',
                displayState: {
                    status: 'locked',
                    reason: 'storage_mode_mismatch',
                },
            }],
        });
    });

    it('builds an exact future-mode migration directive for the admitted target', async () => {
        const {
            buildSessionOrganizationAccountEncryptionMigrationDirective,
            openSessionOrganizationDisplayEnvelope,
        } = await import('./sessionOrganizationDisplayEnvelope');
        const inventory = {
            version: 14,
            folders: [{
                folderId: 'folder-active',
                display: { t: 'plain' as const, v: { name: 'Active' } },
            }],
            tags: [{
                tagId: 'tag-archived',
                display: { t: 'plain' as const, v: { label: 'Archived' } },
            }],
            labels: [{
                labelKind: 'workspace' as const,
                scopeKey: 'private/workspace/key',
                display: { t: 'plain' as const, v: { label: 'Workspace' } },
            }],
        };

        const request = currentnessRequest();
        const directive = await buildSessionOrganizationAccountEncryptionMigrationDirective({
            inventory,
            sourceMaterial: null,
            targetCredentials: credentials,
            toMode: 'e2ee',
            targetWritePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        });

        expect(directive).toMatchObject({
            action: 'migrate',
            expectedVersion: 14,
            folders: [{
                folderId: 'folder-active',
                expectedDisplay: { t: 'plain', v: { name: 'Active' } },
                display: { t: 'encrypted' },
            }],
            tags: [{
                tagId: 'tag-archived',
                expectedDisplay: { t: 'plain', v: { label: 'Archived' } },
                display: { t: 'encrypted' },
            }],
            labels: [{
                labelKind: 'workspace',
                scopeKey: 'private/workspace/key',
                expectedDisplay: { t: 'plain', v: { label: 'Workspace' } },
                display: { t: 'encrypted' },
            }],
        });
        if (directive.action !== 'migrate') throw new Error('Expected migration directive');
        await expect(openSessionOrganizationDisplayEnvelope({
            credentials,
            request,
            envelope: directive.folders[0]!.display,
        })).resolves.toMatchObject({
            displayState: {
                status: 'available',
                value: { name: 'Active' },
            },
        });
    });

    it('rejects an inventory that does not match the implied source mode', async () => {
        const {
            buildSessionOrganizationAccountEncryptionMigrationDirective,
        } = await import('./sessionOrganizationDisplayEnvelope');

        await expect(buildSessionOrganizationAccountEncryptionMigrationDirective({
            inventory: {
                version: 1,
                folders: [{
                    folderId: 'folder-plain',
                    display: { t: 'plain', v: { name: 'Already plain' } },
                }],
                tags: [],
                labels: [],
            },
            sourceMaterial: { type: 'legacy', secret },
            targetCredentials: null,
            toMode: 'plain',
        })).rejects.toThrow('source mode');
    });

    it('names the folder or tag that stays closed, and passes a lost connection through', async () => {
        const { buildSessionOrganizationAccountEncryptionMigrationDirective } = await import('./sessionOrganizationDisplayEnvelope');
        const display = { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ kind: 'session_organization_display',
            material: { type: 'legacy', secret: new Uint8Array(32).fill(9) }, payload: { name: 'Closed' },
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), randomBytes: length => new Uint8Array(length).fill(1) }) };
        const turnOff = (rows: Readonly<{ folders?: { folderId: string; display: typeof display }[]; tags?: { tagId: string; display: typeof display }[] }>,
            readPredecessorHistory: () => Promise<null>) => buildSessionOrganizationAccountEncryptionMigrationDirective({
            inventory: { version: 1, folders: [], tags: [], labels: [], ...rows }, sourceMaterial: { type: 'legacy', secret },
            targetCredentials: null, toMode: 'plain', readPredecessorHistory });
        const folders = [{ folderId: 'folder', display }];
        await expect(turnOff({ folders }, async () => null)).rejects.toMatchObject({ item: { kind: 'sessionFolder' } });
        await expect(turnOff({ tags: [{ tagId: 'tag', display }] }, async () => null)).rejects.toMatchObject({ item: { kind: 'sessionTag' } });
        const lostConnection = new TypeError('Failed to fetch');
        await expect(turnOff({ folders }, async () => { throw lostConnection; })).rejects.toBe(lostConnection);
    });

    it('seals display payloads for e2ee accounts and opens them with their preserved ciphertext envelope', async () => {
        const request = currentnessRequest();
        const {
            openSessionOrganizationDisplayEnvelope,
            prepareSessionOrganizationDisplayEnvelope,
        } = await import('./sessionOrganizationDisplayEnvelope');

        const sealed = await prepareSessionOrganizationDisplayEnvelope({
            credentials,
            request,
            value: { label: 'Secret Project' },
        });

        expect(sealed.t).toBe('encrypted');
        expect(sealed).not.toHaveProperty('v');
        await expect(openSessionOrganizationDisplayEnvelope({
            credentials,
            request,
            envelope: sealed,
        })).resolves.toEqual({
            envelope: sealed,
            displayState: {
                status: 'available',
                value: { label: 'Secret Project' },
            },
        });
    });
});
