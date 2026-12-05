/** The access-loss owner publishes this stop reason at the Session's natural boundary. */
export function isSessionMachineAccessRemoved(input: Readonly<{
    session: Readonly<{ active: boolean; metadata: Readonly<Record<string, unknown>> | null }> | null | undefined;
}>): boolean {
    return input.session?.active === false
        && input.session.metadata?.lifecycleStateReason === 'machine_access_withdrawn';
}
