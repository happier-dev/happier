import { describe, expect, it } from 'vitest';
import { deriveAccountContentRootV2, deriveWorkflowQuestionDataKeyV1, deriveWorkflowRunQuestionKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { nameWorkflowQuestionRunV1 } from '@happier-dev/protocol/workflows/workflowQuestionKeyV1';

import { encodeBase64 } from '@/encryption/base64';
import type { Artifact } from '@/sync/domains/artifacts/artifactTypes';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { Encryption } from '@/sync/encryption/encryption';

import { applySocketArtifactUpdate, decryptArtifactListItem, decryptArtifactWithBody, decryptSocketNewArtifactUpdate } from './syncArtifacts';

const id = '7c05f6bd-67ad-8f3c-a955-cfe303c1df80';
const run = { homeId: 'srv_home', runId: '11111111-1111-4111-8111-111111111111' };
const secrets = { current: new Uint8Array(32).fill(21), beforeRenewal: new Uint8Array(32).fill(22) };
const deriveQuestionKey = (secret: Uint8Array, questionId = id) =>
    deriveWorkflowQuestionDataKeyV1(deriveWorkflowRunQuestionKeyV1(deriveAccountContentRootV2(secret), run), questionId);

/** A question of this person's Run on another person's computer: sealed to their public key, as everybody could. */
async function storeQuestion(dataKey: Uint8Array) {
    const encryption = await Encryption.create(secrets.current);
    const codec = new ArtifactEncryption(dataKey);
    const header = nameWorkflowQuestionRunV1({ kind: 'artifact.v1', title: 'May the step start?' }, run);
    const row: Artifact = { id, ownerAccountId: 'guest', access: 'owner', encryptionMode: 'e2ee', header: await codec.encryptHeader(header),
        body: await codec.encryptBody({ body: 'The check failed.' }),
        dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
    const read = { encryption, artifactDataKeys: new Map() };
    return { encryption, codec, header, row,
        opened: [await decryptArtifactListItem({ artifact: row, ...read }), await decryptArtifactWithBody({ artifact: row, ...read }),
            await decryptSocketNewArtifactUpdate({ ...row, artifactId: id, ...read })] };
}

describe('a question of a Run on another person\'s computer', () => {
    it('opens with the key this person\'s devices derive for it, also when it changes later', async () => {
        const dataKey = deriveQuestionKey(secrets.current);
        const { opened, codec, header, encryption } = await storeQuestion(dataKey);
        for (const artifact of opened) expect(artifact).toMatchObject({ isDecrypted: true, title: 'May the step start?' });
        const existingArtifact = opened[1];
        if (!existingArtifact) throw new Error('Expected the opened question');
        expect(await applySocketArtifactUpdate({ existingArtifact, encryption, createdAt: 2, dataEncryptionKey: dataKey,
            header: { version: 2, value: await codec.encryptHeader({ ...header, title: 'Answered' }) } })).toMatchObject({ isDecrypted: true, title: 'Answered' });
    });

    it.each([
        ['somebody else sealed it', new Uint8Array(32).fill(9)],
        ['it belongs to another question', deriveQuestionKey(secrets.current, 'another-question')],
        ['it was asked before the recovery key was replaced', deriveQuestionKey(secrets.beforeRenewal)],
    ])('stays closed and says why when %s', async (_name, dataKey) => {
        const { opened } = await storeQuestion(dataKey);
        for (const artifact of opened) expect(artifact).toMatchObject({ isDecrypted: false, header: null, title: null,
            availability: { kind: 'locked', reason: 'question_not_confirmed' } });
    });
});
