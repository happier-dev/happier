function readRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : {};
}

type NativeSshTaskSpec = Readonly<{ kind: string; params: unknown }>;

function readSavedHostTaskKey({ kind, params }: NativeSshTaskSpec): string | null {
    const { remoteHostId } = readRecord(params);
    return typeof remoteHostId === 'string' && remoteHostId.trim() ? `${remoteHostId.trim()}:${kind}` : null;
}

/** Only for memory: without a saved host it contains the typed sign-in. */
export function readNativeSshBootstrapDedupeKey(spec: NativeSshTaskSpec): string {
    return readSavedHostTaskKey(spec) ?? `${JSON.stringify(readRecord(spec.params).ssh ?? {})}:${spec.kind}`;
}

/** The stored marker belongs to a saved host; without one nothing is kept on the device. */
export function readNativeSshBridgeInterruptionKey(spec: NativeSshTaskSpec): string | null {
    const savedHostKey = readSavedHostTaskKey(spec);
    return savedHostKey && `native-ssh-interrupted:${savedHostKey}`;
}
