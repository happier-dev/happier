export async function unlockPhoneRecoveryKey(isCurrent: () => boolean): Promise<'cancelled' | 'failed' | 'unlocked'> {
    return isCurrent() ? 'failed' : 'cancelled';
}
