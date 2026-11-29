export type ServerSelectionActivationAuthStatus = 'signedIn' | 'signedOut' | 'unknown';

export type ServerSelectionGroupActivation = Readonly<{
    serverId: string;
    authStatus: ServerSelectionActivationAuthStatus;
}>;

/**
 * Chooses the one Home that must own focus when a group becomes effective.
 * Credential lookup stays at the caller-provided boundary; the ordering decision lives here.
 */
export async function resolveServerSelectionGroupActivation(params: Readonly<{
    currentServerId: string;
    serverIds: ReadonlyArray<string>;
    resolveAuthStatus: (serverId: string) => Promise<ServerSelectionActivationAuthStatus>;
}>): Promise<ServerSelectionGroupActivation | null> {
    const serverIds = Array.from(new Set(params.serverIds.map((id) => String(id ?? '').trim()).filter(Boolean)));
    if (serverIds.length === 0) return null;

    if (serverIds.includes(params.currentServerId)) {
        return {
            serverId: params.currentServerId,
            authStatus: await params.resolveAuthStatus(params.currentServerId),
        };
    }

    // Start all lookups together. Consume them in group order so a later
    // member's rejection or delay cannot displace an earlier signed-in Home.
    const reads = serverIds.map(async (serverId) => {
        try {
            return { kind: 'resolved', candidate: { serverId, authStatus: await params.resolveAuthStatus(serverId) } } as const;
        } catch (error) {
            return { kind: 'failed', error } as const;
        }
    });
    let fallback: ServerSelectionGroupActivation | null = null;
    for (const read of reads) {
        const result = await read;
        if (result.kind === 'failed') throw result.error;
        const { candidate } = result;
        fallback ??= candidate;
        if (candidate.authStatus === 'signedIn') return candidate;
    }
    return fallback;
}
