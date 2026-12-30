import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const HOME_PICTURE_CUSTODY_LOCAL_ID_META_KEY = 'homePictureCustodyLocalIdV1';

export const HOME_PICTURE_UPLOAD_IDS_META_KEY = 'homePictureUploadIdsV1';

export const HomePictureUploadIdsV1Schema = lazyZodSchema(() =>
  z.array(z.string().check(z.minLength(1))).check(z.minLength(1)));

/** A staged picture reference can commit to the exact bytes without changing the upload ID arrays.
 * Earlier Home-only uploads have opaque IDs. Use unpadded base64url to fit the existing picture URL parameter.
 */
export function createBoundHomePictureUploadId(id: string, size: number, sha256: string): string {
  return [id, size, sha256].join('.');
}

export function readBoundHomePictureUploadId(value: string): Readonly<{ size: number; sha256: string }> | null {
  const match = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.([1-9][0-9]*)\.([A-Za-z0-9_-]{43})$/.exec(value);
  if (!match) return null;
  const size = Number(match[1]);
  return Number.isSafeInteger(size) ? { size, sha256: match[2]! } : null;
}
