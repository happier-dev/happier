/** Release the captured Pending rows in order once the owner has allowed Home to use the credential. */
export async function releaseHomeCloudCredentialBlockedPending(params: Readonly<{
    localIds: readonly string[];
    isCurrent(): boolean;
    requeue(localId: string): Promise<unknown>;
    wake(): Promise<unknown>;
}>): Promise<void> {
    let released = false;
    for (const localId of params.localIds) {
        if (!params.isCurrent()) return;
        try {
            await params.requeue(localId);
            released = true;
        } catch (error) {
            const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
            if (code !== 'not-found' && code !== 'already-sent' && code !== 'action-conflict') throw error;
        }
    }
    if (released && params.isCurrent()) await params.wake();
}
