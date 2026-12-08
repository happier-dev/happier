export const PLUGIN_HOSTED_WEB_MOUNTED_RENDER_KIND_V1 = 'mountedRender' as const;

/** Host-private carrier shared by the generated bootstrap and the installed renderer bundle. */
export const PLUGIN_UI_MOUNTED_RENDER_TRANSPORT_KEY = Symbol.for('happier.pluginUi.mountedRenderTransport.v1');
