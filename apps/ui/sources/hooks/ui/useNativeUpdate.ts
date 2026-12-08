import { useStorage } from '@/sync/domains/state/storageStore';
import { useShallow } from 'zustand/react/shallow';

export function useNativeUpdate(): string | null {
    // Get native update status from global storage
    const nativeUpdateStatus = useStorage(useShallow((state) => state.nativeUpdateStatus));
    
    // Return the update URL if available, otherwise null
    return nativeUpdateStatus?.updateUrl || null;
}
