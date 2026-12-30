import { createUnavailableSystemTaskBridge } from './createUnavailableSystemTaskBridge';
import type { SystemTasksBridge } from './types';

export type NativeSshBridgeInterruptionMarker = Readonly<{
    taskId: string;
    key: string;
    startedAtMs: number;
}>;

export type NativeSshBridgeInterruptionStore = Readonly<{
    read: (key: string) => NativeSshBridgeInterruptionMarker | null;
    write: (marker: NativeSshBridgeInterruptionMarker) => void;
    remove: (key: string) => void;
    list?: () => readonly NativeSshBridgeInterruptionMarker[];
}>;

export function createNativeSshBridge(): SystemTasksBridge {
    return createUnavailableSystemTaskBridge();
}
