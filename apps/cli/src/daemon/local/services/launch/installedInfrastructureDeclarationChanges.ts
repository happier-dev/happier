const declarationListeners = new Set<(machineId: string) => void>();

/** Wakes on settled native install/replace/removal of any infrastructure service. */
export function notifyInstalledInfrastructureDeclarationChanged(machineId: string): void {
    for (const listener of declarationListeners) listener(machineId);
}

export function observeInstalledInfrastructureDeclarationChanges(listener: (machineId: string) => void): () => void {
    declarationListeners.add(listener);
    return () => { declarationListeners.delete(listener); };
}
