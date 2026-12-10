import { getRemoteHostTrustedHostKeyStore } from '@/sync/domains/remoteHosts/hostKeys/trustedHostKeyStore';

import { createNativeSshBridge } from './createNativeSshBridge';
import type { SystemTasksBridge } from './types';

export function createDefaultNativeSshSystemTaskBridge(): SystemTasksBridge {
    return createNativeSshBridge({
        trustedHostKeyStore: getRemoteHostTrustedHostKeyStore(),
    });
}
