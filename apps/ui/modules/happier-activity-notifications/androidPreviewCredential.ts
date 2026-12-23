import { requireOptionalNativeModule } from 'expo-modules-core';

type AndroidPreviewCredentialModule = Readonly<{
    updateAndroidPreviewCredential?(serverId: string, accountId: string | null, token: string | null): boolean;
}>;

/** Called under TokenStorage's Home mutation authority. Older native hosts have no slot to clear. */
export function updateAndroidPreviewCredential(serverId: string, accountId: string | null, token: string | null): boolean {
    try {
        const module = requireOptionalNativeModule<AndroidPreviewCredentialModule>('HappierActivityNotifications');
        if (!module?.updateAndroidPreviewCredential) return token === null;
        return module.updateAndroidPreviewCredential(serverId, accountId, token);
    } catch {
        return false;
    }
}
