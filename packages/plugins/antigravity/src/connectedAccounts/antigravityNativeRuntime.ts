import type { ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { readAgyNativeCredential } from './nativeCredentials.js';
import { createAntigravityConnectedAccountRuntime } from './antigravityConnectedAccountRuntime.js';
import { readAntigravityQuota } from './quota.js';

export const antigravityConnectedAccountRuntime: ConnectedAccountRuntime = {
  ...createAntigravityConnectedAccountRuntime(readAgyNativeCredential),
  quota: readAntigravityQuota,
};
