import { createFiniteTransferEncryption } from '@happier-dev/transfers';

import { openAes256GcmBytes, sealAes256GcmBytes } from '@/encryption/aes256GcmBytes';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { openContextualXWingBox } from '@/sync/encryption/nativeCryptoWorker/openContextualXWingBox';

export const { createFiniteTransferRecipient, startFiniteTransfer, openFiniteTransfer, createFiniteUploadSender } =
    createFiniteTransferEncryption({
        randomBytes: getRandomBytes, openAes256GcmBytes, sealAes256GcmBytes, openXWingBox: openContextualXWingBox,
    });
