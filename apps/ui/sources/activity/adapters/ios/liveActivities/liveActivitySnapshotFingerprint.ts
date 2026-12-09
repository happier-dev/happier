export function buildStableLiveActivitySnapshotFingerprint(
    snapshot: Readonly<{ generatedAt?: unknown; staleAt?: unknown } & Record<string, unknown>>,
): string {
    const { generatedAt: _generatedAt, staleAt: _staleAt, ...stableSnapshot } = snapshot;
    return JSON.stringify(stableSnapshot);
}
