import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY = 'homePictureCustodyLocalIdV1';

export const HOME_PICTURE_UPLOAD_IDS_META_KEY = 'homePictureUploadIdsV1';

export const HomePictureUploadIdsV1Schema = lazyZodSchema(() =>
  z.array(z.string().check(z.minLength(1))).check(z.minLength(1)));
