import { Platform } from 'react-native';

import { useStorage } from '@/sync/domains/state/storageStore';
import { usePeripheralFeedDemand } from '@/sync/store/hooks';

export function useNativeUpdate(): string | null {
    usePeripheralFeedDemand('nativeUpdate', Platform.OS === 'ios' || Platform.OS === 'android');
    return useStorage((state) => state.nativeUpdateStatus?.updateUrl ?? null);
}
