import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import type { ArtifactRecipientKeyEnvelopeCommitInputV1, ArtifactRecipientKeyEnvelopeInputV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';

import { sealArtifactHeader } from '@/sync/domains/artifacts/artifactSealedHeader';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { makeSignedAccountResourceRecipient } from './accountResourceRecipient';

/** The headers batch for items sealed under one data key, each naming itself. */
export async function namedArtifactHeadersResponse({ body, dataKey, dataEncryptionKey, ownerAccountId }: Readonly<{ body: unknown; dataKey: Uint8Array; dataEncryptionKey: string; ownerAccountId: string }>) {
    const codec = new ArtifactEncryption(dataKey);
    return Response.json({ projection: 'headers', items: await Promise.all((body as { artifactIds: string[] }).artifactIds.map(async id => ({ artifactId: id, ok: true,
        artifact: { id, kind: 'other', ownerAccountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none', dataEncryptionKey,
            header: await sealArtifactHeader(codec, id, { title: id }, { ownerAccountId }), headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } }))) });
}

/** The Home's Artifact routes, as storage: content and keys stay sealed by the real codecs. Carol and Dave are enrolled there. */
export async function createArtifactShareHome({ homeId, ownerAccountId, currentness }: Readonly<{ homeId: string; ownerAccountId: string; currentness: unknown }>) {
    const people = Object.fromEntries(await Promise.all((['carol', 'dave'] as const).map(async (accountId, index) => {
        const { projection, verified } = await makeSignedAccountResourceRecipient({ homeId, accountId, recoverySecret: new Uint8Array(32).fill(91 + index) });
        return [accountId, { recipientAccountId: accountId, ...projection, contentPublicKeyFingerprint: verified.bindingFingerprint,
            contentKey: { status: 'unavailable' as const, reason: 'encryption_setup_required' as const } }] as const;
    })));
    const rows = new Map<string, Record<string, unknown>>();
    const bodies = new Map<string, unknown>();
    const held = new Map<string, ArtifactRecipientKeyEnvelopeInputV1>();
    const grants = new Set<string>();
    const paths: string[] = [];
    const census = (id: string) => {
        const row = rows.get(id)!;
        return { artifactId: id, ownerAccountId: row.ownerAccountId ?? null, access: row.access, encryptionMode: 'e2ee',
            dataEncryptionKey: row.dataEncryptionKey, callerDataEncryptionKey: row.dataEncryptionKey,
            provenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null, callerProvenanceDataEncryptionKey: row.provenanceDataEncryptionKey ?? null,
            recipients: [...grants].map(accountId => ({ ...people[accountId]!, encryptedDataKey: held.get(`${id}:${accountId}`)?.encryptedDataKey ?? null,
                encryptedProvenanceDataKey: held.get(`${id}:${accountId}`)?.encryptedProvenanceDataKey ?? null,
                recipientContentPublicKeyFingerprint: held.get(`${id}:${accountId}`)?.recipientContentPublicKeyFingerprint ?? null })) };
    };
    const request = async (path: string, init?: RequestInit) => {
        paths.push(path);
        const input = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
        if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 0 });
        if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return Response.json(currentness);
        if (path === '/v1/artifacts/read') {
            const ids = input.artifactIds as string[];
            return Response.json(input.projection === 'headers'
                ? { projection: 'headers', items: ids.map(artifactId => { const { body: _body, ...head } = rows.get(artifactId)!; return { artifactId, ok: true, artifact: head }; }) }
                : { items: ids.map(artifactId => ({ artifactId, ok: true, artifact: rows.get(artifactId), recipientCensus: census(artifactId) })) });
        }
        if (path === '/v1/artifacts') {
            const { recipientKeyEnvelopes, owner, approvalState: _approval, approvalSessionId: _session, expectedOwnerContentPublicKeyFingerprint: _expected, ...stored } = input;
            const id = String(input.id);
            for (const envelope of (recipientKeyEnvelopes ?? []) as ArtifactRecipientKeyEnvelopeInputV1[]) held.set(`${id}:${envelope.recipientAccountId}`, envelope);
            rows.set(id, { ...stored, kind: 'other', ...(owner ? { owner, access: 'admin', canManageGrants: true, canDelete: true } : { ownerAccountId, access: 'owner' }), encryptionMode: 'e2ee', publicAudience: 'none',
                headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 });
            bodies.set(`${id}:1`, input.body);
            return Response.json(rows.get(id));
        }
        if (path.startsWith('/v1/artifacts/access/create-recipients')) return Response.json({ teamId: 'team-1', recipients: [...grants].map(accountId => ({
            ...people[accountId]!, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null })) });
        if (path.includes('/recipients/owed')) return Response.json({ items: [...rows.keys()].map(census), nextCursor: null });
        const id = path.split('/')[3]!;
        if (path.endsWith('/recipients')) return Response.json(census(id));
        if (path.endsWith('/access/grants')) return Response.json({ artifactId: id, ownerAccountId, access: 'owner', grants: [] });
        if (path.endsWith('/key-envelopes')) {
            const { recipientKeyEnvelopes } = input as unknown as ArtifactRecipientKeyEnvelopeCommitInputV1;
            for (const envelope of recipientKeyEnvelopes) held.set(`${id}:${envelope.recipientAccountId}`, envelope);
            return Response.json({ appliedRecipientAccountIds: recipientKeyEnvelopes.map(envelope => envelope.recipientAccountId), skippedRecipientAccountIds: [] });
        }
        const revision = /\/revisions\/(\d+)$/u.exec(path)?.[1];
        if (revision) return Response.json({ bodyVersion: Number(revision), body: bodies.get(`${id}:${revision}`), createdAt: 1, sizeBytes: 8 });
        const row = rows.get(id)!;
        if (init?.method !== 'POST') return Response.json(row);
        const restored = /\/revisions\/(\d+)\/restore$/u.exec(path)?.[1];
        const writtenBody = input.body ?? (restored ? bodies.get(`${id}:${restored}`) : undefined);
        // Each part keeps its own version, so a save of the header alone leaves the body where it was.
        const headerVersion = Number(row.headerVersion) + (input.header == null ? 0 : 1);
        const bodyVersion = Number(row.bodyVersion) + (writtenBody == null ? 0 : 1);
        const written = Object.fromEntries(['header', 'provenance', 'provenanceDataEncryptionKey'].flatMap(key => input[key] == null ? [] : [[key, input[key]]]));
        rows.set(id, { ...row, ...written, ...(writtenBody == null ? {} : { body: writtenBody }), headerVersion, bodyVersion, seq: Number(row.seq) + 1, updatedAt: Number(row.updatedAt) + 1 });
        if (writtenBody != null) bodies.set(`${id}:${bodyVersion}`, writtenBody);
        return Response.json({ success: true, headerVersion, bodyVersion });
    };
    const holders = (id: string) => [...held.keys()].filter(key => key.startsWith(`${id}:`)).map(key => key.slice(id.length + 1));
    return { rows, held, grants, paths, request, holders };
}
