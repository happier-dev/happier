import { describe, expect, it } from 'vitest'
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes'
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption'
import { Encryption } from '@/sync/encryption/encryption'
import { readArtifactRevisionDisplayAuthorV1 } from '@happier-dev/protocol/artifacts/artifactSavedByV1'
import { sealArtifactPrivateRevisionMetadata } from '@/sync/domains/artifacts/accountArtifactEnvelope'
import { decodeBase64 } from '@/encryption/base64'
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1'
import tweetnacl from 'tweetnacl'
import { encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent'
import { buildNewArtifactUpdate, buildUpdateArtifactUpdate } from '../../../../../server/sources/app/events/artifactEventPayloadBuilders'
const key = new Uint8Array(32).fill(1)
const codec = new ArtifactEncryption(key)

import { applySocketArtifactUpdate, decryptSocketNewArtifactUpdate, handleUpdateArtifactSocketUpdate, type ArtifactDataKeyCache } from './syncArtifacts'

function buildArtifact(
    overrides: Partial<Extract<DecryptedArtifact, { isDecrypted: true }>> = {},
): DecryptedArtifact {
    return {
        id: 'a1',
        title: 'old',
        header: { title: 'old' },
        rawHeader: { title: 'old' },
        sessions: [],
        draft: false,
        body: 'old-body',
        headerVersion: 10,
        bodyVersion: 20,
        seq: 0,
        createdAt: 1,
        updatedAt: 2,
        isDecrypted: true,
        ...overrides,
    }
}

describe('applySocketArtifactUpdate stale guards', () => {
    it('opens production new and body-update events on a second device with independent private custody', async () => {
        const recipient = tweetnacl.box.keyPair()
        const encryption = await Encryption.createFromContentKeyPair({ publicKey: recipient.publicKey, machineKey: recipient.secretKey })
        const privateKey = tweetnacl.randomBytes(32)
        const wrap = (dataKey: Uint8Array) => new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'artifact',
            suite: 'legacy',
            dataKey, recipientPublicKey: recipient.publicKey, randomBytes: tweetnacl.randomBytes,
        }))
        const actor = { savedBy: { kind: 'person' as const, accountId: 'owner' } }
        const artifact = { id: 'a1', seq: 1, header: decodeBase64(await codec.encryptHeader({ title: 'Shared' }), 'base64'),
            headerVersion: 1, body: decodeBase64(await codec.encryptBody({ body: 'First' }), 'base64'), bodyVersion: 1,
            dataEncryptionKey: wrap(key), provenance: decodeBase64(await sealArtifactPrivateRevisionMetadata({
                mode: 'e2ee', artifactId: 'a1', bodyVersion: 1, provenance: actor, dataKey: privateKey, contentDataKey: key,
            })!, 'base64'), provenanceDataEncryptionKey: wrap(privateKey), createdAt: new Date(1), updatedAt: new Date(2) }
        const created = buildNewArtifactUpdate(artifact, 1, 'created')
        if (created.body.t !== 'new-artifact') throw new Error('Expected Artifact create event')
        const artifactDataKeys: ArtifactDataKeyCache = new Map()
        let loaded = await decryptSocketNewArtifactUpdate({ ...created.body, encryption, artifactDataKeys })
        expect(loaded?.provenance).toEqual(actor)
        // The next event must deliver usable custody, not rely on a private-key cache.
        artifactDataKeys.set('a1', { dataKey: key, envelope: created.body.dataEncryptionKey })

        const nextActor = { savedBy: { kind: 'agent' as const, accountId: 'editor', sessionId: 'session-agent' } }
        const provenance = await sealArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId: 'a1', bodyVersion: 2,
            provenance: nextActor, dataKey: privateKey, contentDataKey: key })
        const updated = buildUpdateArtifactUpdate('a1', 2, 'updated', undefined,
            { value: await codec.encryptBody({ body: 'Second' }), version: 2 },
            { provenance: decodeBase64(provenance!, 'base64'), provenanceDataEncryptionKey: artifact.provenanceDataEncryptionKey })
        if (updated.body.t !== 'update-artifact') throw new Error('Expected Artifact body event')
        await handleUpdateArtifactSocketUpdate({ ...updated.body, createdAt: updated.createdAt, encryption, artifactDataKeys,
            getExistingArtifact: () => loaded ?? undefined, updateArtifact: value => { loaded = value },
            invalidateArtifactsSync: () => { throw new Error('Readable event must apply without refresh') }, log: { log: () => {} } })
        expect(loaded).toMatchObject({ body: 'Second', bodyVersion: 2, provenance: nextActor, isDecrypted: true })
    })

    it('shows what was checked on the version it has, and never carries it to the next version', async () => {
        const checked = { savedBy: { kind: 'person' as const, accountId: 'owner' },
            checks: { by: { kind: 'agent' as const, accountId: 'owner', sessionId: 's' }, at: 5, items: [{ name: 'Links', outcome: 'failed' as const }] } }
        let loaded = buildArtifact({ storageMode: 'plain', provenance: { savedBy: checked.savedBy } })
        const receive = async (header: { version: number }, provenanceOf: number, body?: { version: number }) => {
            const sealed = body ? undefined : await sealArtifactPrivateRevisionMetadata({ mode: 'plain', artifactId: 'a1', bodyVersion: provenanceOf, provenance: checked })
            loaded = await applySocketArtifactUpdate({ existingArtifact: loaded, createdAt: 9, dataEncryptionKey: null, provenance: sealed,
                header: { ...header, value: encodePlainArtifactStoredContent({ title: 'new' }) },
                body: body && { ...body, value: encodePlainArtifactStoredContent({ body: 'next' }) } })
        }
        // Its next version has not arrived here: what was checked on that one is not said of this one.
        await receive({ version: 11 }, 21)
        expect(loaded).toMatchObject({ headerVersion: 11, bodyVersion: 20, provenance: { savedBy: checked.savedBy }, isDecrypted: true })
        expect(loaded.provenance).not.toHaveProperty('checks')
        await receive({ version: 12 }, 20)
        expect(loaded).toMatchObject({ headerVersion: 12, bodyVersion: 20, provenance: checked })
        await receive({ version: 13 }, 0, { version: 21 })
        expect(loaded).toMatchObject({ bodyVersion: 21, body: 'next' })
        expect(loaded.provenance?.checks).toBeUndefined()
    })

    it('returns existing artifact unchanged when both updates are stale', async () => {
        const existingArtifact = buildArtifact()

        const res = await applySocketArtifactUpdate({
            existingArtifact,
            createdAt: 999,
            dataEncryptionKey: key,
            header: { version: 10, value: 'h' },
            body: { version: 19, value: 'b' },
        })

        expect(res).toBe(existingArtifact)
    })

    it('decrypts only newer fields and does not regress versions', async () => {
        const existingArtifact = buildArtifact()

        const res = await applySocketArtifactUpdate({
            existingArtifact,
            createdAt: 999,
            dataEncryptionKey: key,
            header: { version: 11, value: await codec.encryptHeader({ title: 'new' }) },
            body: { version: 20, value: 'b-stale' },
        })

        expect(res).not.toBe(existingArtifact)
        expect(res.title).toBe('new')
        expect(res.rawHeader).toEqual({ title: 'new' })
        expect(res.body).toBe('old-body')
        expect(res.headerVersion).toBe(11)
        expect(res.bodyVersion).toBe(20)
        expect(res.updatedAt).toBe(999)
    })

    it('applies a newer body update when header is stale and leaves header fields unchanged', async () => {
        const existingArtifact = buildArtifact({ storageMode: 'plain',
            owner: { kind: 'account', accountId: 'owner' }, provenance: { savedBy: { kind: 'person', accountId: 'owner' } } })

        const res = await applySocketArtifactUpdate({
            existingArtifact,
            createdAt: 1000,
            dataEncryptionKey: key,
            header: { version: 10, value: 'header-stale' },
            body: { version: 21, value: encodePlainArtifactStoredContent({ body: 'b' }) },
        })

        expect(res).not.toBe(existingArtifact)
        expect(res.rawHeader).toBe(existingArtifact.rawHeader)
        expect(res.title).toBe('old')
        expect(res.body).toBe('b')
        expect(res.headerVersion).toBe(10)
        expect(res.bodyVersion).toBe(21)
        expect(res.provenance).toBeUndefined()
    })

    it('shows the plain Team version writer even when the submitted body names another Account', async () => {
        const existingArtifact = buildArtifact({
            owner: { kind: 'team', teamId: 'team' },
            storageMode: 'plain',
            provenance: { savedBy: { kind: 'person', accountId: 'previous-writer' } },
        })
        const savedBy = { kind: 'agent' as const, accountId: 'editor' }
        const updated = await applySocketArtifactUpdate({
            existingArtifact, createdAt: 1000, dataEncryptionKey: null,
            body: { version: 21, value: encodePlainArtifactStoredContent({
                body: 'Agent changes', savedBy: { kind: 'person', accountId: 'foreign-account' },
            }) },
            provenance: await sealArtifactPrivateRevisionMetadata({
                mode: 'plain', artifactId: 'a1', bodyVersion: 21, provenance: { savedBy },
            }),
        })
        expect(updated).toMatchObject({ bodyVersion: 21, body: 'Agent changes', provenance: { savedBy } })
        expect(updated).not.toHaveProperty('bodySavedBy')
        expect(readArtifactRevisionDisplayAuthorV1(updated)).toEqual(savedBy)
    })

    it('returns existing artifact when no newer header/body fields are provided', async () => {
        const existingArtifact = buildArtifact()
        const res = await applySocketArtifactUpdate({
            existingArtifact,
            createdAt: 5000,
            dataEncryptionKey: key,
            header: null,
            body: undefined,
        })

        expect(res).toBe(existingArtifact)
    })

    it('refuses an encrypted update without its resource key', async () => {
        const existingArtifact = buildArtifact()

        await expect(
            applySocketArtifactUpdate({
                existingArtifact,
                createdAt: 1001,
                dataEncryptionKey: null,
                header: { version: 11, value: await codec.encryptHeader({ title: 'new' }) },
                body: { version: 20, value: 'body-stale' },
            }),
        ).rejects.toThrow('Artifact encryption key is unavailable')
    })
})
