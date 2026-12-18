export const HAPPIER_PUBLIC_WEBSITE_ORIGIN_V1 = 'https://happier.dev';

export {
  isLiteralLoopbackHostname,
  isLoopbackHostname,
  normalizeHostnameForLoopbackCheck,
} from './loopbackHostname.js';
export {
  canonicalizeServerUrlForIdentity,
  createServerUrlComparableKey,
  SERVER_URL_COMPARABLE_KEY_ERROR_CODE,
  ServerUrlComparableKeyError,
} from './serverUrlComparableKey.js';
export { HAPPIER_HOSTED_WEBAPP_URL_V1 } from './hostedWebappUrl.js';
export { encodeRootedUrlPath } from './encodeRootedUrlPath.js';
export { formatOriginRelativeLocation } from './formatOriginRelativeLocation.js';

// Short store links keep codes displayed on a computer easy for phone cameras to read.
export const HAPPIER_APP_STORE_SHORT_URL = 'https://happier.dev/appstore';
export const HAPPIER_GOOGLE_PLAY_SHORT_URL = 'https://happier.dev/playstore';
