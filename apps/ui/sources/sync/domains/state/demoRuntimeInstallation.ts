let installed = false;

export function markDemoRuntimeInstalled(): void {
    installed = true;
}

export function isDemoRuntimeInstalled(): boolean {
    return installed;
}
