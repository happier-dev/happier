/** Report carrier cleanup separately from the result of a finished request. */
export async function releaseCompletedServerRequest(owner?: Readonly<{ release?: () => Promise<void> | void }> | null): Promise<void> {
    try {
        await owner?.release?.();
    } catch {
        console.warn('Failed to release a Home request carrier');
    }
}
