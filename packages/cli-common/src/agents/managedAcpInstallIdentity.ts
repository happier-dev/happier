import { createHash } from 'node:crypto';

/** Filesystem-safe Account namespace; independent of credentials and token rotation. */
export function managedAcpAccountNamespace(accountId: string): string {
  if (!accountId.trim()) throw new Error('Managed ACP installation requires an Account');
  return createHash('sha256').update(accountId).digest('hex');
}

function versionKey(definitionId: string, version: string): string {
  return createHash('sha256').update(JSON.stringify([definitionId, version])).digest('hex');
}

function archiveSuffix(sha256: string | null | undefined): string {
  if (sha256 === undefined) return '';
  if (sha256 === null) return '.unpinned';
  if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid managed ACP archive SHA-256');
  return `.${sha256}`;
}

/** New archives supply their selected SHA-256, or null when the publisher supplies none. */
export function managedAcpInstallId(input: Readonly<{
  accountId: string; definitionId: string; version: string; archiveSha256?: string | null;
}>): string {
  return `acp.${managedAcpAccountNamespace(input.accountId)}.${versionKey(input.definitionId, input.version)}${archiveSuffix(input.archiveSha256)}`;
}

/** A receipt is authoritative within the root matching its install identity. */
export function readManagedAcpInstallNamespace(
  installId: string, definitionId: string, version: string, archiveSha256?: string | null,
): string | null {
  const match = /^acp\.([a-f0-9]{64})\.(.+)$/.exec(installId);
  return match?.[2] === `${versionKey(definitionId, version)}${archiveSuffix(archiveSha256)}` ? match[1]! : null;
}
