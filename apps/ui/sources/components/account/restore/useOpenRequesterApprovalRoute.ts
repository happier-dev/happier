import { useRouter } from 'expo-router';

import type { HomeQrEntryIntent } from '@/auth/pairing/homeQrEntryIntent';
import { buildHomeQrInviteRestoreRoutePath } from '@/auth/pairing/pairingUrl';

/**
 * Open a new device's code on the restore route, where it is asked about on the connect family sheet: the same page a
 * scanner or a link hands it to. For scanners hosted inside another step.
 */
export function useOpenRequesterApprovalRoute(entryIntent: HomeQrEntryIntent): (rawLink: string) => void {
    const router = useRouter();
    return (rawLink) => {
        const path = buildHomeQrInviteRestoreRoutePath(rawLink, entryIntent);
        if (path) router.push(path);
    };
}
