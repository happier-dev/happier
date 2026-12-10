export async function canRequestReview(): Promise<boolean> {
    return false;
}

export function requestReview(): void {
    // Store review sheets are native-only.
}
