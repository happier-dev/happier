import { type BackupDestinationContributionV1, type BackupDestinationOpenV1 } from '@happier-dev/plugin-sdk';
import { joinNativePath, joinPosixPath, isWindowsAbsolutePath } from '@happier-dev/plugin-sdk/fs';
import { defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString,
  defineProtocolUnion, defineProtocolUniqueArray, ProtocolValidationError } from '@happier-dev/plugin-sdk/protocol';

// Restic cleans these segments, which would silently change the repository identity.
const exactPrefixSegment = '(?!\\.{1,2}(?:/|$))[^/]+';
export const ExactDestinationPrefixSchema = defineProtocolString({
  pattern: `^(?:${exactPrefixSegment}(?:/${exactPrefixSegment})*)?$`,
});

export function assertDestinationOwnershipPrefix(prefix: string): void {
  if (!ExactDestinationPrefixSchema.safeParse(prefix).success) {
    throw new ProtocolValidationError([{ path: ['ownershipPrefix'], code: 'invalid_value',
      message: 'Use an exact repository prefix without empty or dot path segments.' }]);
  }
  if (/[\\\u0000-\u001F\u007F]/.test(prefix) || isWindowsAbsolutePath(prefix)) {
    throw new ProtocolValidationError([{ path: ['ownershipPrefix'], code: 'invalid_value',
      message: 'Use a relative repository prefix with forward slashes and no control characters.' }]);
  }
}

const text = () => defineProtocolString({ minLength: 1, pattern: '^[^\\u0000-\\u001F\\u007F]+$' });
export const LocalDestinationConfigSchema = defineProtocolObject({ path: text() }, { policy: 'closed' });
export const SftpDestinationConfigSchema = defineProtocolObject({
  host: defineProtocolString({ minLength: 1, pattern: '^[A-Za-z0-9][A-Za-z0-9.:%_-]*$' }),
  port: defineProtocolNumber({ integer: true, minimum: 1, maximum: 65535 }).optional(),
  username: text(),
  path: text(),
  hostKey: text(),
}, { policy: 'closed' });

const localRoles = ['repositoryPassword'] as const;
const sftpRoles = [...localRoles, 'sshPrivateKey'] as const;
export const LOCAL_DESTINATION_CREDENTIAL_ROLES: BackupDestinationContributionV1['credentialRoles'] = localRoles.map(role => ({ role }));
export const SFTP_DESTINATION_CREDENTIAL_ROLES: BackupDestinationContributionV1['credentialRoles'] = sftpRoles.map(role => ({ role }));
export const LocalDestinationRolesSchema = defineProtocolUniqueArray(defineProtocolLiteral(localRoles[0]),
  { minItems: localRoles.length, maxItems: localRoles.length });
export const SftpDestinationRolesSchema = defineProtocolUniqueArray(defineProtocolUnion([
  defineProtocolLiteral(sftpRoles[0]), defineProtocolLiteral(sftpRoles[1]),
]), { minItems: sftpRoles.length, maxItems: sftpRoles.length });

const binding = (role: BackupDestinationOpenV1['credentialBindings'][number]['role']) =>
  ({ purpose: 'backupDestination' as const, configKey: 'destination' as const, role });

export function prepareLocalDestination(input: unknown, roles: readonly string[] = localRoles, ownershipPrefix = ''): BackupDestinationOpenV1 {
  const config = LocalDestinationConfigSchema.parse(input);
  LocalDestinationRolesSchema.parse(roles);
  assertDestinationOwnershipPrefix(ownershipPrefix);
  // Host expansion/canonicalization and mount admission belong to the executing daemon, so a home path keeps its
  // spelling: joining would resolve `..` against `~` itself.
  const ownedPath = /^~[\\/]/u.test(config.path) ? `${config.path.replace(/[\\/]+$/u, '')}/${ownershipPrefix}`
    : joinNativePath(config.path, ownershipPrefix);
  return { repository: ownershipPrefix ? joinPosixPath('/run/happier/backup/repository', ownershipPrefix) : '/run/happier/backup/repository',
    local: ownershipPrefix ? { path: ownedPath, mountPath: config.path } : config,
    credentialBindings: localRoles.map(binding) };
}

export function prepareSftpDestination(input: unknown, roles: readonly string[] = sftpRoles, ownershipPrefix = ''): BackupDestinationOpenV1 {
  const config = SftpDestinationConfigSchema.parse(input);
  SftpDestinationRolesSchema.parse(roles);
  assertDestinationOwnershipPrefix(ownershipPrefix);
  // restic 0.19.1 sftp/config.go strips one URL slash before interpreting the
  // remote path. A home-relative path never expands against the sender's home.
  const base = config.path.startsWith('~/') ? config.path.slice(2) : config.path;
  const path = ownershipPrefix ? joinPosixPath(base, ownershipPrefix) : base;
  const host = config.host.includes(':') ? `[${config.host}]` : config.host;
  return { repository: `sftp://${encodeURIComponent(config.username)}@${host}${config.port === undefined ? '' : `:${config.port}`}/${path.split('/').map(encodeURIComponent).join('/')}`,
    credentialBindings: sftpRoles.map(binding),
    sftp: { host: config.host, ...(config.port === undefined ? {} : { port: config.port }), username: config.username, hostKey: config.hostKey } };
}
