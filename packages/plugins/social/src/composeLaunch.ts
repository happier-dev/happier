import {
  defineProtocolArray,
  DesignLintResultV1Schema,
  defineProtocolObject,
} from '@happier-dev/plugin-sdk/protocol';
import {
  artifactRevision,
  closed,
  mimeType,
  sha256,
  text,
  timestamp,
  type StoredAttachment,
} from './postRecords.js';

/**
 * The Posts page's launch input (`hostApi.openSurface`) that opens the Composer with captured images, as Happier
 * Design's Send to Social hands them over: each an exact Artifact revision with the digest, MIME type and size its
 * capture reported. Each is attached through `media/prepare`, which keeps the digest without reading the bytes.
 * `draftId` names the saved draft the person left for Design visual: the images join that post. When there is no such
 * draft, a new post opens with `text` and is saved under that id.
 */
export const socialComposeLaunchInput = defineProtocolObject(
  {
    compose: defineProtocolObject(
      {
        draftId: text.optional(),
        text: text.optional(),
        media: defineProtocolArray(
          defineProtocolObject(
            {
              artifactId: text,
              artifactRevision,
              sha256,
              mimeType,
              size: timestamp.optional(),
              altText: text.optional(),
              designReport: DesignLintResultV1Schema.optional(),
            },
            closed,
          ),
          { minItems: 1 },
        ),
      },
      closed,
    ),
  },
  closed,
);

export type SocialComposeLaunch = ReturnType<
  typeof socialComposeLaunchInput.parse
>;

type Capture = SocialComposeLaunch['compose']['media'][number];

/** The report belongs to the exact attached capture and lives with the Composer draft. */
export type SocialComposeMedia = StoredAttachment & (
  { designReport?: undefined }
  | (Pick<Capture, 'artifactId' | 'artifactRevision'> & { designReport: NonNullable<Capture['designReport']> })
);
