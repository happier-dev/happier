import { createConnectedServiceProfileImport } from '@happier-dev/plugin-sdk/fs';
import { ANTIGRAVITY_BINARY_NAME, ANTIGRAVITY_NATIVE_TOKEN_FILE } from '../agent/install/cliRuntime.js';

/** The 0.2 connected-service materializer used one agy home per server and profile. */
export const earlierHappierProfileImport = createConnectedServiceProfileImport({
  serviceId: 'antigravity',
  agentId: ANTIGRAVITY_BINARY_NAME,
  homeDirectoryName: '',
  credentialFile: ANTIGRAVITY_NATIVE_TOKEN_FILE,
});
