let sharedInThisProcess = false;

/**
 * Called once by the session host, the one process that holds many Sessions. A runner process holds
 * a single Session, so its one Session client keeps its own socket: there is nothing to share.
 */
export function shareAccountUpdatesInThisProcess(): void {
    sharedInThisProcess = true;
}

export function isAccountUpdatesSocketSharedInThisProcess(): boolean {
    return sharedInThisProcess;
}
