import type { SignKeyPair } from 'tweetnacl';

/** The client supplies codecs; Home stores only opaque Machine content. */
export type WorkflowFixtureMachineEncryption = Readonly<(
    { contentPublicKey: Uint8Array; accountScopedWriteV2At?: Date; settingsCiphertext?: string }
    | { readInstallationXWingPublicKey(keys: SignKeyPair): Promise<Uint8Array> }
) & {
    encodeMachine(key: Uint8Array, value: unknown): string;
    decodeMachine(key: Uint8Array, value: string): unknown;
}>;

/** Real HTTP/auth/storage fixture, with the grant owned by Machine access. */
export type WorkflowSharedMachineServerInput = Readonly<{
    encryptedGuest?: true;
    /** One computer belongs to another plain Account. */
    splitPlainOwners?: true;
    splitEncryptedOwners?: WorkflowFixtureMachineEncryption;
}>;
