import { readAgyNativeCredential } from './nativeCredentials.js';
import { createAntigravityConnectedAccountRuntime } from './antigravityConnectedAccountRuntime.js';
import { readAntigravityQuota } from './quota.js';

export const antigravityConnectedAccountRuntime = {
  ...createAntigravityConnectedAccountRuntime(readAgyNativeCredential),
  quota: readAntigravityQuota,
};
