export {
  discoverConfiguredSshHosts,
  type DiscoverConfiguredSshHostsFs,
  type DiscoverConfiguredSshHostsOptions,
  type DiscoveredSshHost,
  type DiscoveredSshHostSource,
} from './discoverConfiguredSshHosts.js';
export { safeBashSingleQuote } from './shellQuote.js';
export { REMOTE_SHA256_FILE_FUNCTION } from './shellSha256.js';
export { openOpenSshRemoteChannel, type OpenSshRemoteChannel } from './openSshChannel.js';
export { SSH_PASSWORD_ENV, ensureSshAskpassScriptPath, buildSshAskpassEnv } from './sshAskpass.js';
export {
  SshKnownHostsStore,
  resolveDefaultKnownHostsPath,
  normalizeKnownHostsText,
  readKnownHostsText,
  readKnownHostsTextSync,
  readKnownHostsTextSyncWithFs,
  writeKnownHostsText,
  writeKnownHostsTextSync,
  writeKnownHostsTextSyncWithFs,
  type SshKnownHostRememberResult,
  type SshKnownHostStatus,
} from './knownHosts.js';
export {
  buildOpenScpCommand,
  buildOpenSshCommand,
  buildSshKeyscanInvocation,
  readOpenSshSignInFailure,
  parseJsonLinesBestEffort,
  redactSshText,
  type OpenSshAuth,
  type OpenSshKnownHostsMode,
} from './openSshTransport.js';

export {
  closeOpenSshLocalPortForward,
  isOpenSshLocalPortForwardRunning,
  openSshLocalPortForward,
  withOpenSshLocalPortForward,
  type CloseOpenSshLocalPortForwardRequest,
  type OpenSshLocalPortForwardDeps,
  type OpenSshLocalPortForwardHandle,
  type OpenSshLocalPortForwardRequest,
} from './openSshLocalPortForward.js';

export {
  OpenSshExecutionError,
  runOpenSshCommand,
  runOpenSshRemoteCommand,
  transferOpenSshFile,
  copyLocalDirectoryToRemoteSync,
  sshKeyscanSync,
  type OpenSshCommandResult,
  type OpenSshExecutionErrorCode,
} from './openSshRunner.js';

export {
  REMOTE_HOST_SSH_PROVISIONER,
  parseRemoteHostWorkspaceBindingV1,
  type RemoteHostWorkspaceBindingV1,
} from './remoteHostWorkspaceBinding.js';
