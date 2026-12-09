import type { DaemonVoiceModelCatalogState } from '@/voice/settings/panels/modelCatalog/useDaemonVoiceModelCatalogState';

import type { DeviceLocalModelCatalogController } from './useDeviceLocalModelCatalogState';

const EMPTY_STATE: DaemonVoiceModelCatalogState = Object.freeze({
    statuses: Object.freeze([]),
    errorCode: null,
    loading: false,
    actionPackId: null,
    actionError: null,
});

const NOOP_ASYNC = async () => {};
const NOOP = () => {};

/** Web has no native Expo FS model store. */
export function useDeviceLocalModelCatalogState(_params: Readonly<{ enabled: boolean }>): DeviceLocalModelCatalogController {
    return {
        supported: false,
        state: EMPTY_STATE,
        refresh: NOOP_ASYNC,
        install: NOOP_ASYNC,
        remove: NOOP_ASYNC,
        cancel: NOOP,
    };
}
