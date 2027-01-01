import { isIPv6 } from 'node:net';

import { parseTimeoutSeconds } from './keyscanInvocation.js';
import { buildSshAskpassEnv } from './sshAskpass.js';
import { readSshHostKeyFailure, SSH_COMMAND_FAILURE_MESSAGES, type SshCommandFailureCode } from '@happier-dev/protocol/ssh/commandFailure';
import { buildSshTarget, parseSshTarget, splitSshHostPort } from '@happier-dev/protocol/ssh/sshTarget';

export type OpenSshAuth =
  | Readonly<{ mode: 'agent' }>
  | Readonly<{ mode: 'keyFile'; privateKeyPath: string; identitiesOnly?: boolean }>
  | Readonly<{ mode: 'passwordPrompt' }>
  | Readonly<{ mode: 'password'; password: string }>;

export type OpenSshKnownHostsMode = 'app' | 'system';

/** Consume OpenSSH diagnostics at the process boundary, returning only a safe code and sentence. */
export function readOpenSshSignInFailure(diagnostic: string, login?: Readonly<{
  target: string;
  mode: OpenSshAuth['mode'];
  hostName?: string;
}>): Readonly<{ code: SshCommandFailureCode; message: string }> | undefined {
  let code: SshCommandFailureCode;
  const hostKeyFailure = readSshHostKeyFailure(diagnostic);
  if (hostKeyFailure) {
    code = hostKeyFailure;
  } else if (/password (?:has expired|change required)|required to change your password/iu.test(diagnostic)) {
    code = 'ssh_password_expired';
  } else if (login) {
    const { username, host: writtenHost } = normalizeOpenSshDestination(login);
    const host = login.hostName ?? writtenHost;
    // OpenSSH lowercases DNS names, while leaving the username and colon-bearing address as written.
    const prefix = `${buildSshTarget({ username, host: host.includes(':') ? host : host.toLowerCase() })}: `;
    if (!diagnostic.split('\n').some(line => line.startsWith(prefix)
      && /^Permission denied \([\w@.,+-]+\)\.$/u.test(line.slice(prefix.length).trimEnd()))) return;
    if (login.mode === 'password') code = 'ssh_password_authentication_failed';
    else if (login.mode === 'keyFile' || login.mode === 'agent') code = 'native_ssh_key_authentication_failed';
    else return;
  } else {
    return;
  }
  return { code, message: SSH_COMMAND_FAILURE_MESSAGES[code] };
}

function validateOpenSshTarget(target: string): string {
  const normalized = String(target ?? '').trim();
  if (!normalized) {
    throw new Error('target is required');
  }
  if (normalized.startsWith('-')) {
    throw new Error('target must not start with "-"');
  }
  if (/\s/u.test(normalized)) {
    throw new Error('target must not contain whitespace');
  }
  return normalized;
}

export function normalizeOpenSshDestination(input: Readonly<{ target: string; port?: number }>) {
  const { username, host: writtenHost } = parseSshTarget(input.target);
  const written = splitSshHostPort(writtenHost);
  const host = written.host.replace(/^\[(.+)\]$/u, '$1');
  const requestedPort = input.port ?? Number(written.port);
  const port = Number.isFinite(requestedPort) && requestedPort > 0 ? Math.floor(requestedPort) : undefined;
  return { target: buildSshTarget({ username, host }), username, host, port };
}

function buildOpenSshTransportArgs(params: Readonly<{
  sshConfigFile?: string;
  logLevel?: 'VERBOSE';
  knownHostsPath?: string;
  knownHostsMode?: OpenSshKnownHostsMode;
  auth: OpenSshAuth;
  port?: number;
  hostName?: string;
  connectTimeoutSec?: number;
  serverAliveIntervalSec?: number;
  serverAliveCountMax?: number;
  tty?: boolean;
  portFlag: '-p' | '-P';
}>): Readonly<{ args: string[]; env?: NodeJS.ProcessEnv }> {
  if (params.auth.mode === 'keyFile' && !String(params.auth.privateKeyPath ?? '').trim()) {
    throw new Error('privateKeyPath is required for keyFile auth');
  }
  if (params.auth.mode === 'password' && !params.auth.password) {
    throw new Error('password is required for password auth');
  }

  const args: string[] = [];
  if (params.sshConfigFile) {
    args.push('-F', params.sshConfigFile);
  }

  // Keep the original target for ssh config matching while connecting to the host that was verified.
  if (params.hostName) args.push('-o', `HostName=${params.hostName}`);

  if (typeof params.port === 'number' && Number.isFinite(params.port) && params.port > 0) {
    args.push(params.portFlag, String(Math.floor(params.port)));
  }

  args.push(
    '-o',
    `BatchMode=${params.auth.mode === 'password' || params.auth.mode === 'passwordPrompt' ? 'no' : 'yes'}`,
    '-o',
    `LogLevel=${params.logLevel ?? 'ERROR'}`,
    '-o',
    `ConnectTimeout=${parseTimeoutSeconds(params.connectTimeoutSec, 10)}`,
    '-o',
    `ServerAliveInterval=${parseTimeoutSeconds(params.serverAliveIntervalSec, 15)}`,
    '-o',
    `ServerAliveCountMax=${parseTimeoutSeconds(params.serverAliveCountMax, 3)}`,
  );

  if ((params.knownHostsMode ?? 'app') === 'app') {
    const knownHostsPath = String(params.knownHostsPath ?? '').trim();
    if (!knownHostsPath) {
      throw new Error('knownHostsPath is required when using app-managed known hosts');
    }
    args.push(
      '-o',
      'GlobalKnownHostsFile=/dev/null',
      '-o',
      `UserKnownHostsFile=${knownHostsPath}`,
    );
  }

  args.push('-o', 'StrictHostKeyChecking=yes');

  if (params.auth.mode === 'keyFile') {
    if (params.auth.identitiesOnly) args.push('-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none');
    args.push('-i', params.auth.privateKeyPath);
  }

  const shouldEnablePasswordOptions = params.auth.mode === 'password' || params.auth.mode === 'passwordPrompt';
  const env = params.auth.mode === 'password'
    ? buildSshAskpassEnv(params.auth.password)
    : undefined;

  if (shouldEnablePasswordOptions) {
    args.push(
      '-o',
      'NumberOfPasswordPrompts=1',
      '-o',
      'PreferredAuthentications=password,keyboard-interactive',
    );
  }

  return { args, ...(env ? { env } : {}) };
}

export function buildOpenSshCommand(params: Readonly<{
  sshBin: string;
  target: string;
  remoteCommand: readonly string[];
  sshConfigFile?: string;
  logLevel?: 'VERBOSE';
  knownHostsPath?: string;
  knownHostsMode?: OpenSshKnownHostsMode;
  auth: OpenSshAuth;
  port?: number;
  hostName?: string;
  connectTimeoutSec?: number;
  serverAliveIntervalSec?: number;
  serverAliveCountMax?: number;
  tty?: boolean;
}>): Readonly<{
  command: string;
  args: string[];
  redactedLabel: string;
  env?: NodeJS.ProcessEnv;
}> {
  validateOpenSshTarget(params.target);
  const { target, port } = normalizeOpenSshDestination(params);
  validateOpenSshTarget(target);
  const { args, env } = buildOpenSshTransportArgs({
    sshConfigFile: params.sshConfigFile,
    logLevel: params.logLevel,
    knownHostsMode: params.knownHostsMode,
    knownHostsPath: params.knownHostsPath,
    auth: params.auth,
    port,
    hostName: params.hostName,
    connectTimeoutSec: params.connectTimeoutSec,
    serverAliveIntervalSec: params.serverAliveIntervalSec,
    serverAliveCountMax: params.serverAliveCountMax,
    portFlag: '-p',
  });

  const nextArgs = [...args, ...(params.tty === false ? ['-T'] : params.tty ? ['-t'] : []), target, ...params.remoteCommand];
  const commandLabel = params.remoteCommand.length >= 2
    ? `${params.remoteCommand[0]} ${params.remoteCommand[1]} …`
    : `${params.remoteCommand[0] ?? 'remote'} …`;

  return {
    command: params.sshBin,
    args: nextArgs,
    redactedLabel: `${params.sshBin} ${target} ${commandLabel}`,
    ...(env ? { env } : {}),
  };
}

export function buildOpenScpCommand(params: Readonly<{
  scpBin: string;
  target: string;
  localPath: string;
  remotePath: string;
  direction?: 'upload' | 'download';
  recursive?: boolean;
  preserveAttributes?: boolean;
  sshConfigFile?: string;
  knownHostsPath?: string;
  knownHostsMode?: OpenSshKnownHostsMode;
  auth: OpenSshAuth;
  port?: number;
  hostName?: string;
  connectTimeoutSec?: number;
  serverAliveIntervalSec?: number;
  serverAliveCountMax?: number;
}>): Readonly<{
  command: string;
  args: string[];
  redactedLabel: string;
  env?: NodeJS.ProcessEnv;
}> {
  validateOpenSshTarget(params.target);
  const { target, username, host, port } = normalizeOpenSshDestination(params);
  validateOpenSshTarget(target);
  const { args, env } = buildOpenSshTransportArgs({
    sshConfigFile: params.sshConfigFile,
    knownHostsMode: params.knownHostsMode,
    knownHostsPath: params.knownHostsPath,
    auth: params.auth,
    port,
    hostName: params.hostName,
    connectTimeoutSec: params.connectTimeoutSec,
    serverAliveIntervalSec: params.serverAliveIntervalSec,
    serverAliveCountMax: params.serverAliveCountMax,
    portFlag: '-P',
  });

  const remoteTarget = isIPv6(host) ? buildSshTarget({ username, host: `[${host}]` }) : target;
  const remoteOperand = `${remoteTarget}:${params.remotePath}`;
  const direction = params.direction ?? 'upload';
  const endpoints = direction === 'upload'
    ? [params.localPath, remoteOperand]
    : [remoteOperand, params.localPath];
  return {
    command: params.scpBin,
    args: [...args, ...(params.preserveAttributes ? ['-p'] : []), ...(params.recursive === false ? [] : ['-r']), ...endpoints],
    ...(env ? { env } : {}),
    redactedLabel: `${params.scpBin} ${direction === 'upload' ? '… ' + target + ':…' : target + ':… …'}`,
  };
}

export function parseJsonLinesBestEffort<T>(stdout: string): T | null {
  const lines = String(stdout ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    try {
      return JSON.parse(line) as T;
    } catch {
      // continue
    }
  }

  return null;
}

export { buildSshKeyscanInvocation } from './keyscanInvocation.js';

export function redactSshText(text: string): string {
  return String(text ?? '')
    .replace(/("(?:claimSecret|pairingSecret|secretKey|masterSecret|approvalSecret|secretB64Url|token)"\s*:\s*")[^"]*(")/giu, '$1[redacted-secret]$2')
    .replace(/("stateFile"\s*:\s*")[^"]*(")/giu, '$1[redacted-path]$2')
    .replace(/(Bearer\s+)[^\s"']+/giu, '$1[redacted-secret]')
    .replace(/(--(?:api-token|claim-secret|pairing-secret)(?:=|\s+))[^\s"']+/giu, '$1[redacted-secret]')
    .replace(/Identity file\s+\S+/gi, 'Identity file [redacted-path]')
    .replace(/password:\s*[^\s]+/gi, 'password: [redacted-secret]')
    .replace(/HAPPIER_SSH_PASSWORD=\S+/gi, 'HAPPIER_SSH_PASSWORD=[redacted-secret]');
}
