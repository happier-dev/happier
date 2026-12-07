export { collectDesignGeometry, collectFixedRenderStyles } from '@happier-dev/protocol/plugins/ui/collectFixedRenderStyles';
export { PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY } from '@happier-dev/protocol/plugins/ui/mountedRenderBridgeKindV1';
export {
    HostedMountedRenderHostMessageV1Schema,
    RenderStyleObservationV1Schema,
    mountedRenderMethodV1,
} from '@happier-dev/protocol/plugins/ui/mountedRenderV1';
export type {
    HostedMountedRenderGuestMessageV1,
    MountedRenderGuestTransport,
    MountedRenderRequestV1,
    MountedRenderResponseV1,
    RenderGeometryObservationV1,
    RenderStyleObservationResultV1,
    RenderTargetV1,
} from '@happier-dev/protocol/plugins/ui/mountedRenderV1';
