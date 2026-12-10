import { createUnavailableSystemTaskBridge } from './createUnavailableSystemTaskBridge';
import type { SystemTasksBridge } from './types';

export function createDefaultNativeSshSystemTaskBridge(): SystemTasksBridge {
    return createUnavailableSystemTaskBridge();
}
