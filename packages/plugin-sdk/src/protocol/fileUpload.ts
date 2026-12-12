import {
    FileUploadSourceV1ProtocolSchema as canonicalSource,
    type FileUploadSourceV1 as CanonicalFileUploadSourceV1,
} from '@happier-dev/protocol/actions/filesystemActionFamily';

import type { ProtocolComposableSchema } from './protocolFacade.js';

/** The filesystem transfer's received upload descriptor, including the verified source digest. */
export type FileUploadSourceV1 = CanonicalFileUploadSourceV1;
export const FileUploadSourceV1ProtocolSchema: ProtocolComposableSchema<FileUploadSourceV1> = canonicalSource;
