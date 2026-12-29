import { z } from 'zod/mini';
import {
    HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY,
    HOME_PICTURE_UPLOAD_IDS_META_KEY,
    HomePictureUploadIdsV1Schema,
} from '@happier-dev/protocol/sessions/messages/homePictureUploadIdsV1';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { readAdmittedHomeSessionInputPictureBytes } from './homeSessionInputPictures';

const committedPictureContent = z.object({ t: z.literal('plain'), v: z.object({
    role: z.literal('user'), meta: z.object({
        [HOME_PICTURE_UPLOAD_IDS_META_KEY]: HomePictureUploadIdsV1Schema,
        [HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY]: z.optional(z.string()),
    }),
}) });

/** Resolve custody using the actual committed message selected by the transcript reader. */
export async function readCommittedHomeSessionInputPicture(input: Readonly<{
    sessionId: string;
    uploadId: string;
    row: Readonly<{ localId: string | null; authorAccountId: string | null; inputAdmissionReceipt: unknown;
        messageRole: string | null; content: unknown }> | null;
}>) {
    const { row, sessionId, uploadId } = input;
    if (!row?.localId || !row.authorAccountId || row.messageRole !== 'user') return null;
    const content = committedPictureContent.safeParse(row.content);
    if (!content.success || !content.data.v.meta[HOME_PICTURE_UPLOAD_IDS_META_KEY].includes(uploadId)) return null;
    const receipt = SessionInputAdmissionReceiptV1Schema.safeParse(row.inputAdmissionReceipt);
    if (!receipt.success || receipt.data.actorAccountId !== row.authorAccountId) return null;
    return readAdmittedHomeSessionInputPictureBytes({ sessionId, uploadId, actorAccountId: row.authorAccountId,
        localId: content.data.v.meta[HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY] ?? row.localId });
}
