import { createPluginSurfaceActionHostApi, dispatchPluginSurfaceAction, preparePluginSurfaceHostRead } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import type { PluginSurfacePageOrigin } from '@/sync/domains/plugins/availability/pluginCodeOrigin';

/** A page the App itself carries, placed on a computer nobody has said is the person's own. */
const APP_PAGE: PluginSurfacePageOrigin = { kind: 'machine', machineId: null, hasOwnCode: () => true };

/** The real dispatcher for tests about something other than where the page comes from; a stated origin wins. */
export const dispatchAppPageAction: typeof dispatchPluginSurfaceAction = input =>
    dispatchPluginSurfaceAction({ callerPageOrigin: APP_PAGE, ...input });

export const createAppPageActionHostApi: typeof createPluginSurfaceActionHostApi = input =>
    createPluginSurfaceActionHostApi({ callerPageOrigin: APP_PAGE, ...input });

export const prepareAppPageHostRead: typeof preparePluginSurfaceHostRead = (input, ...rest) =>
    preparePluginSurfaceHostRead({ callerPageOrigin: APP_PAGE, ...input }, ...rest);
