import { createUnavailableSystemTaskBridge } from './createUnavailableSystemTaskBridge';
import { readNativeSshBootstrapDedupeKey } from './remoteSshBootstrap/nativeTaskIdentity';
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

export function readNativeSshBridgeInterruptionKey(spec: Readonly<{
    kind: string;
    params: unknown;
}>): string {
    return `native-ssh-interrupted:${readNativeSshBootstrapDedupeKey(spec)}`;
}

export function createNativeSshBridge(): SystemTasksBridge {
    return createUnavailableSystemTaskBridge();
}
