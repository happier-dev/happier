import { invokeTauri, isTauriDesktop } from '@/utils/platform/tauri';

/** Open the native desktop folder picker; returns an absolute path or null when cancelled. */
export async function pickDesktopPetDirectory(): Promise<string | null> {
    if (!isTauriDesktop()) return null;
    const picked = await invokeTauri<string | null>('desktop_pick_directory');
    if (typeof picked !== 'string') return null;
    const trimmed = picked.trim();
    return trimmed.length > 0 ? trimmed : null;
}
