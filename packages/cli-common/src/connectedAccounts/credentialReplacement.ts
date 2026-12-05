import { QualifiedConnectedAccountCredentialMetadataV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { QualifiedConnectedAccountCredentialPayloadV1Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { projectQualifiedConnectedAccountCredentialPlaintextV1 } from '@happier-dev/protocol/connect/legacyConnectedServiceCompatibility';
import type { QualifiedConnectedAccountCredentialPayloadV1, QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import type { QualifiedConnectedAccountCredentialMutationPreparationInput } from './establishedRuntimeOwner.js';

/** One merge rule for a staged provider replacement on Machine and Home. */
export function prepareQualifiedConnectedAccountCredentialPayload(input: Readonly<{
    ref: QualifiedConnectedAccountRef;
    authenticationModeId: string;
    current: QualifiedConnectedAccountCredentialPayloadV1;
    currentMetadata: ReturnType<typeof QualifiedConnectedAccountCredentialMetadataV4Schema.parse>;
    mutation: QualifiedConnectedAccountCredentialMutationPreparationInput;
    now: number;
}>) {
    const staged = QualifiedConnectedAccountCredentialPayloadV1Schema.parse({ v: 1, values: input.mutation.set });
    if (input.mutation.delete.length > 64) throw new Error('Connected-account credential mutation exceeds the 64-field deletion limit');
    const deleted = new Set<string>();
    for (const key of input.mutation.delete) {
        if (typeof key !== 'string' || key.length < 1 || key.length > 128
            || key === '__proto__' || key === 'constructor' || key === 'prototype'
            || deleted.has(key) || Object.hasOwn(staged.values, key)) {
            throw new Error('Connected-account credential mutation contains an invalid deletion key');
        }
        deleted.add(key);
    }
    const values = { ...input.current.values };
    for (const key of deleted) delete values[key];
    const secretRefs = Object.fromEntries(Object.entries(input.current.secretRefs ?? {})
        .filter(([key]) => !deleted.has(key)));
    if (Object.keys(staged.values).some(key => Object.hasOwn(secretRefs, key))) {
        throw new Error('Connected-account credential mutation cannot replace a Saved Secret held key');
    }
    const payload = QualifiedConnectedAccountCredentialPayloadV1Schema.parse({ v: 1,
        values: { ...values, ...staged.values },
        ...(Object.keys(secretRefs).length ? { secretRefs } : {}),
    });
    const metadata = QualifiedConnectedAccountCredentialMetadataV4Schema.parse({
        ...input.currentMetadata, ...input.mutation.metadata,
    });
    const plaintext = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref: input.ref,
        authenticationModeId: input.authenticationModeId, payload, metadata, now: input.now,
    });
    return { payload, metadata, plaintext };
}
