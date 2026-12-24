/** The launcher's side of the pipe: Node gives a process one only when it was spawned with it. */
type LauncherChannel = Pick<NodeJS.Process, 'once' | 'off' | 'exit'> & Partial<Pick<NodeJS.Process, 'send' | 'disconnect'>>;

/**
 * A development Home replaces a running one that owns the same database and port. Loading the
 * code takes most of a start and needs neither, so the launcher (apps/stack utils/dev/server.mjs)
 * asks the replacement to load first, stops the running Home, and then activates it.
 */
export async function waitForActivation(
    loadModules: () => Promise<void>,
    launcher: LauncherChannel = process,
): Promise<void> {
    await loadModules();
    if (!launcher.send) return;
    await new Promise<void>((resolve) => {
        // Without its launcher nobody will activate or stop this process.
        const onLauncherGone = () => launcher.exit(1);
        launcher.once('disconnect', onLauncherGone);
        launcher.once('message', () => {
            launcher.off('disconnect', onLauncherGone);
            launcher.disconnect?.();
            resolve();
        });
        launcher.send?.({ type: 'loaded' });
    });
}
