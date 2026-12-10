import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { SyncServerTarget } from './sync';

export type SyncLocalHydrator = (credentials: AuthCredentials, target?: SyncServerTarget) => void;

let localHydrator: SyncLocalHydrator | null = null;

/**
 * Registers the canonical synchronous local warm-cache hydrator so cold boot can
 * populate cached rows immediately while the full SyncEngine chunk loads in parallel.
 */
export function registerSyncLocalHydrator(hydrator: SyncLocalHydrator): void {
    localHydrator = hydrator;
}

export function getSyncLocalHydrator(): SyncLocalHydrator | null {
    return localHydrator;
}
