import { createFiniteTransferEncryption } from '@happier-dev/transfers';

import { openAes256GcmBytes, sealAes256GcmBytes } from '@/encryption/aes256GcmBytes';
import { decodeValidatedNativeBase64 } from '@/encryption/base64';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { openContextualXWingBox } from '@/sync/encryption/nativeCryptoWorker/openContextualXWingBox';

export const { createFiniteTransferRecipient, startFiniteTransfer, openFiniteTransfer, createFiniteUploadSender } =
    createFiniteTransferEncryption({
        randomBytes: getRandomBytes, openAes256GcmBytes, sealAes256GcmBytes, openXWingBox: openContextualXWingBox,
        decodeChunkBase64: decodeValidatedNativeBase64,
    });
