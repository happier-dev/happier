export const EXTENDED_DB_OWNER_LABEL: 'happier.extended-db.owner';

export function extendedDbOwnerToken(pid?: number): string;
export function isExtendedDbOwnerAlive(token: string): boolean;
export function selectOrphanedExtendedDbContainers(
  rows: string,
  isOwnerAlive?: (token: string) => boolean,
): string[];
