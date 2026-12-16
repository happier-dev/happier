import { resolveServerProfileForPortableIdentity } from '@/sync/domains/server/serverProfiles';

/**
 * The Home an approval belongs to, as this device addresses it.
 *
 * A request records the Home that asked twice: `serverId` is the asking device's own profile id for
 * it, and `serverIdentityId` is the Home's portable identity. Only the identity means the same thing
 * on every device, so it is resolved to this device's profile first. When this device does not have
 * that Home, the request is addressed through `readFromServerId`, the Home this device read it from,
 * whose approval page says the asking Home is unavailable; a raw identity is never a route. A request
 * without an identity keeps its recorded id, as does one with an unknown identity and no read Home.
 */
export function resolveApprovalHomeServerId(
  origin: Readonly<Record<string, unknown>> | null | undefined,
  readFromServerId?: string | null,
): string {
  const identity =
    typeof origin?.serverIdentityId === 'string'
      ? origin.serverIdentityId.trim()
      : '';
  if (identity) {
    const resolution = resolveServerProfileForPortableIdentity(identity);
    if (resolution.kind === 'resolved') return resolution.profile.id;
    const readFrom = readFromServerId?.trim() ?? '';
    if (readFrom) return readFrom;
  }
  return typeof origin?.serverId === 'string' ? origin.serverId.trim() : '';
}
