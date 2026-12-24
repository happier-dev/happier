import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';

/**
 * A page's path for somebody else, naming the Home it lives on. A Home this device knows only by its own local id is
 * left out: that id means nothing on another device.
 */
export function homeShareLinkPath(path: string, serverId: string): string {
    const portable = resolvePortableServerIdentityForRoutingId(serverId);
    return portable ? `${path}?serverId=${encodeURIComponent(portable)}` : path;
}
