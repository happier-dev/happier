import { describe, expect, it, vi } from 'vitest';
import { encodeArtifactRevisionDetailsFrameV1 } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { fetchAccountEncryptionMigrationArtifactInventory } from './fetchAccountEncryptionMigrationArtifactInventory';

describe('Account transition Artifact inventory', () => {
    const scope = { scope: { serverId: 'home', accountId: 'account' }, isCurrent: () => true };
    const credentials = { token: 'captured' };
    const row = (index: number) => ({ id: `artifact-${String(index).padStart(4, '0')}`, ownership: { kind: 'ordinary' as const }, publicAudience: 'none' as const,
        header: encodePlainArtifactStoredContent({ title: 'Document' }), headerVersion: 2,
        body: encodePlainArtifactStoredContent({ body: 'Body' }), bodyVersion: 3, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        revisions: [{ bodyVersion: 1, body: encodePlainArtifactStoredContent({ body: 'Retained' }) }] });
    const page = (items: ReturnType<typeof row>[], nextCursor: string | null) => ({ ownerAccountId: 'account', encryptionMode: 'plain', items, nextCursor });

    it('drains every full page and retains the exact heads and revisions', async () => {
        const rows = Array.from({ length: 1001 }, (_, index) => row(index));
        const request = vi.fn(async (path: string) => {
            const query = new URL(path, 'https://home').searchParams;
            const remaining = rows.filter(row => !query.get('afterId') || row.id > query.get('afterId')!);
            const items = remaining.slice(0, Number(query.get('limit')));
            return Response.json(page(items, remaining.length > items.length ? items.at(-1)!.id : null));
        });
        expect(await fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: 'plain' })).toEqual(rows);
    });

    it('requires migration recipients for a Plain Deployment Version, including an empty audience', async () => {
        const version = { ...row(1), kindHint: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 };
        const incomplete = { credentials, scope, encryptionMode: 'plain' as const,
            request: async () => Response.json(page([row(0), version], null)) };
        await expect(fetchAccountEncryptionMigrationArtifactInventory(incomplete)).rejects.toThrow('inventory content is inconsistent');

        const complete = { ...version, migrationRecipients: [] };
        await expect(fetchAccountEncryptionMigrationArtifactInventory({
            ...incomplete, request: async () => Response.json(page([row(0), complete], null)),
        })).resolves.toEqual([row(0), complete]);
    });

    it('hands over what the Account shares from the page that carries it', async () => {
        const shares = { v: 1, kind: 'item_shares', itemKind: 'artifact', items: [{ id: row(0).id, folderId: 'folder', audience: { accountIds: [], teamIds: ['team'], groupIds: [] } }] };
        const replies = [{ ...page([row(0)], row(0).id), shares }, page([row(1)], null)];
        const onShares = vi.fn();
        expect(await fetchAccountEncryptionMigrationArtifactInventory({ credentials, scope, encryptionMode: 'plain', onShares,
            request: async () => Response.json(replies.shift()) })).toEqual([row(0), row(1)]);
        expect(onShares.mock.calls).toEqual([[shares]]);
    });

    it('refuses an older inventory that cannot establish the retained link audience', async () => {
        const { publicAudience: _publicAudience, ...legacyRow } = row(0);
        const request = async () => Response.json({ ...page([], null), items: [legacyRow] });
        await expect(fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: 'plain' }))
            .rejects.toThrow();
    });

    it.each(['duplicate rows', 'non-advancing cursor'] as const)('refuses %s without a competing refusal hiding it', async failure => {
        const replies = [
            page([row(0)], row(0).id),
            failure === 'duplicate rows'
                ? page([row(0), row(1)], row(1).id)
                : page([row(1)], row(0).id),
            page([], null),
        ];
        // The duplicate-row response advances its cursor; the cursor response
        // contains only new rows. A broken reader can otherwise finish normally.
        const request = async () => Response.json(replies.shift() ?? page([], null));
        await expect(fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: 'plain' })).rejects.toThrow();
    });

    it.each(['owner', 'mode', 'refused', 'content'] as const)('refuses %s response disagreement before returning content', async mismatch => {
        const request = vi.fn(async () => mismatch === 'refused' ? Response.json({ error: 'artifact_content_unavailable' }, { status: 503 })
            : Response.json({ ...page([{ ...row(0), ...(mismatch === 'content' ? { dataEncryptionKey: 'cipher' } : {}) }], null),
                ...(mismatch === 'owner' ? { ownerAccountId: 'other' } : { encryptionMode: mismatch === 'mode' ? 'e2ee' : 'plain' }) }));
        await expect(fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: 'plain' })).rejects.toThrow();
    });

    it('retires captured scope after a pending read before admitting or fetching another page', async () => {
        let current = true;
        const request = vi.fn(async () => { current = false; return Response.json(page([row(0)], row(0).id)); });
        await expect(fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, encryptionMode: 'plain',
            scope: { ...scope, isCurrent: () => current } })).rejects.toThrow('scope changed');
        expect(request).toHaveBeenCalledTimes(1);
    });

    it('refuses mixed-mode private metadata or client private keys on a Plain Account', async () => {
        for (const extra of [
            { provenance: 'encrypted-private-head' },
            { provenanceDataEncryptionKey: 'client-private-key' },
            { revisions: [{ ...row(0).revisions[0]!, provenance: 'encrypted-private-revision' }] },
        ]) {
            const request = async () => Response.json(page([{ ...row(0), ...extra }], null));
            await expect(fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: 'plain' })).rejects.toThrow();
        }
    });

    it.each(['plain', 'e2ee'] as const)('accepts old-form %s provenance as details absence', async mode => {
        const item = mode === 'plain'
            ? { ...row(0), provenance: encodePlainArtifactStoredContent({ savedBy: { kind: 'person', accountId: 'owner' } }),
                revisions: [{ ...row(0).revisions[0]!, provenance: encodePlainArtifactStoredContent({ savedBy: { kind: 'person', accountId: 'owner' } }) }] }
            : { ...row(0), header: 'encrypted-header', body: 'encrypted-body', dataEncryptionKey: 'content-key',
                provenance: 'old-encrypted-provenance', revisions: [{ bodyVersion: 1, body: 'encrypted-revision', provenance: 'old-encrypted-provenance' }] };
        const request = async () => Response.json({ ...page([item], null), encryptionMode: mode });
        await expect(fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: mode }))
            .resolves.toEqual([item]);
    });

    it('admits reader-only encrypted head and retained details without a manager key', async () => {
        const provenance = encodeArtifactRevisionDetailsFrameV1('e2ee', { readers: { t: 'encrypted', c: 'reader' } });
        const item = { ...row(0), header: 'encrypted-header', body: 'encrypted-body', dataEncryptionKey: 'content-key',
            provenance, revisions: [{ bodyVersion: 1, body: 'encrypted-revision', provenance }] };
        const request = async () => Response.json({ ...page([item], null), encryptionMode: 'e2ee' });
        await expect(fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: 'e2ee' }))
            .resolves.toEqual([item]);
    });

    it('requires separate E2EE private key custody for retained-only metadata before returning inventory', async () => {
        const item = { ...row(0), header: 'encrypted-header', body: 'encrypted-body', dataEncryptionKey: 'content-key',
            provenance: null, revisions: [{ bodyVersion: 1, body: 'encrypted-revision',
                provenance: encodeArtifactRevisionDetailsFrameV1('e2ee', { managers: { t: 'encrypted', c: 'private' } }) }] };
        const request = async () => Response.json({ ...page([item], null), encryptionMode: 'e2ee' });
        await expect(fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: 'e2ee' })).rejects.toThrow();
        const complete = { ...item, provenanceDataEncryptionKey: 'private-key' };
        const admitted = async () => Response.json({ ...page([complete], null), encryptionMode: 'e2ee' });
        await expect(fetchAccountEncryptionMigrationArtifactInventory({ credentials, request: admitted, scope, encryptionMode: 'e2ee' }))
            .resolves.toEqual([complete]);
    });
});
