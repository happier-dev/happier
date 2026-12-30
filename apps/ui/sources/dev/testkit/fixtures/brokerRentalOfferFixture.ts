import { CloudComputerOfferV1Schema, HomeComputeProviderV1Schema, type HomeComputeProviderV1 } from '@happier-dev/protocol/machines/managed/homeComputeV1';

const filled = (bytes: number) => Buffer.alloc(bytes, 1).toString('base64url');
const boat = { pluginId: 'happier.machine.boat', localId: 'boat' };

/** A provider entry whose key the Broker keeps, signed by `signedBy`, with the rental terms it was signed for. */
export function createBrokerRentalEntryFixture(input: Readonly<{
    id: string; signedBy: string; terms?: Partial<Omit<HomeComputeProviderV1, 'id' | 'broker'>>; maxRunMs?: number;
}>) {
    const entryId = `d2a3d8e1-f208-4c7a-b32b-${Buffer.from(input.id.padEnd(6)).toString('hex').slice(0, 12)}`;
    const provider = { id: input.id, provider: boat, state: 'active' as const, ...input.terms };
    const entryDigest = filled(32);
    const signedEntry = { signature: filled(3309), entry: { v: 1 as const, brokerId: 'private-broker', homeId: 'srv_home', accountId: input.signedBy,
        entryId, entryVersion: 1, ref: { service: { pluginId: boat.pluginId, localId: 'boat-account' }, accountId: input.id },
        authenticationModeId: 'token', destination: null, ownerSigningPublicKey: filled(1952), sealedSecretDigest: filled(32),
        settings: { rental: { authority: 'operator', provider, ...(input.maxRunMs === undefined ? {} : { maxRunMs: input.maxRunMs }) } } } };
    return HomeComputeProviderV1Schema.parse({ ...provider, broker: { signedEntry, entryDigest } });
}

/** What a Home offers when its own providers are rented through the Broker, in the order it tries them. */
export function createBrokerRentalOfferFixture(entries: readonly HomeComputeProviderV1[]) {
    return CloudComputerOfferV1Schema.parse({ sizes: ['small', 'large'], encryptedStartReady: true,
        sources: [{ includedMillicredits: null, availableMillicredits: null }],
        providers: entries.map(({ id, broker }) => ({ providerId: id, sizes: ['small', 'large'],
            ...(broker ? { entryDigest: broker.entryDigest, signedTerms: broker.signedEntry } : {}) })) });
}
