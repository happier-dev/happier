import type { MachineAccessRecipientCensusResponseV1, MachineKeyPreparationResultV1, MachineRecipientKeyEnvelopeCommitInputV1, MachineRecipientKeyEnvelopeCommitResponseV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { prepareMachineDataKeyEnvelopesV1, type MachineDataKeyOwnerPreparationV1 } from '@happier-dev/protocol/machines/prepareMachineDataKeyEnvelopesV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { AES256Encryption } from './encryptor';

export type CurrentMachineDataKeyEnvelopeTransport = Readonly<{
    fetchPage: (cursor: string | null) => Promise<MachineAccessRecipientCensusResponseV1>;
    patchPage: (request: MachineRecipientKeyEnvelopeCommitInputV1) => Promise<MachineRecipientKeyEnvelopeCommitResponseV1>;
}>;

export async function prepareCurrentMachineDataKeyEnvelopes(params: Readonly<{
    serverId: string;
    homeId?: string;
    machineId: string;
    transport: CurrentMachineDataKeyEnvelopeTransport;
    ownerPreparation?: MachineDataKeyOwnerPreparationV1;
    shareOwner?: Parameters<typeof prepareMachineDataKeyEnvelopesV1>[0]['shareOwner'];
    resolveTransferableMachineDataKey: (page: MachineAccessRecipientCensusResponseV1) => Promise<Uint8Array | null>;
    isHostScopeCurrent: () => boolean;
    settleOnEmptyFirstPage?: boolean;
}>): Promise<MachineKeyPreparationResultV1> {
    return prepareMachineDataKeyEnvelopesV1({
        machineId: params.machineId,
        homeId: params.homeId,
        transport: params.transport,
        ownerPreparation: params.ownerPreparation,
        shareOwner: params.shareOwner,
        resolveTransferableDataKey: params.resolveTransferableMachineDataKey,
        isScopeCurrent: params.isHostScopeCurrent,
        ...(params.settleOnEmptyFirstPage !== undefined ? { settleOnEmptyFirstPage: params.settleOnEmptyFirstPage } : {}),
        randomBytes: getRandomBytes,
        decodeStoredContent: async (key, content) => (await new AES256Encryption(key).decrypt([decodeBase64(content)]))[0],
    });
}
