import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { readAgyNativeCredential } from './nativeCredentials.js';
import { earlierHappierProfileImport } from './earlierHappierProfiles.js';
import { createAntigravityConnectedAccountRuntime } from './antigravityConnectedAccountRuntime.js';
import { readAntigravityQuota } from './quota.js';

export const antigravityConnectedAccountRuntime: ConnectedAccountRuntime = {
  ...createAntigravityConnectedAccountRuntime({
    read: readAgyNativeCredential, profiles: earlierHappierProfileImport,
  }),
  quota: readAntigravityQuota,
};
