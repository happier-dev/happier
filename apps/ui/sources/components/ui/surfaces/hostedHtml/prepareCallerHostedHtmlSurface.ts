import {
    admitCallerAuthoredUiSurfaceCapabilitiesV1,
    normalizeUiSurfaceCapabilityRequestV1,
    type NormalizedUiSurfaceCapabilityRequestV1,
} from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import {
    PluginHostedHtmlSourceV1Schema,
    type PluginHostedHtmlSourceV1,
} from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlSourceV1';
import {
    PLUGIN_UI_QUESTION_PAGE_HOST_METHODS_V1,
    type PluginUiHostMethodV1,
} from '@happier-dev/protocol/plugins/ui/hostApiDefinition';

export type PreparedCallerHostedHtmlSurface =
    | Readonly<{
        kind: 'admitted';
        /** Raw authored source for HostedFrameHost, which installs the shell once. */
        frameSource: Readonly<{
            bundle: PluginHostedHtmlSourceV1;
            networkOrigins: NormalizedUiSurfaceCapabilityRequestV1['networkOrigins'];
            network?: 'none' | 'open';
        }>;
        advertisedHostMethods: readonly PluginUiHostMethodV1[];
        sessionWork?: true;
        callerConnect: boolean;
        /** The exact immutable mount input; outer Session authority binds refs. */
        capabilityManifest: Readonly<{
            version: 1;
            requested: NormalizedUiSurfaceCapabilityRequestV1;
            advertisedHostMethods: readonly PluginUiHostMethodV1[];
        }>;
    }>
    | Readonly<{
        kind: 'rejected';
        code:
            | 'source_invalid'
            | 'capability_request_invalid'
            | 'host_method_outside_caller_ceiling';
    }>;

/**
 * Prepares caller-authored by-value HTML at the Session authority boundary.
 *
 * Installed plugins do not enter this adapter: their independently admitted
 * public ABI and full trusted Host API continue through PluginSurfaceHost.
 * This adapter validates the caller ceiling. The physical frame's shared
 * document owner resolves local assets and builds the only rendered shell.
 */
export function prepareCallerHostedHtmlSurface(input: Readonly<{
    source: unknown;
    canOpenSessionWorkRow?: boolean;
    requestedCapabilities?: unknown;
    purpose?: 'questionPage';
    admittedHostMethods: readonly PluginUiHostMethodV1[];
}>): PreparedCallerHostedHtmlSurface {
    const source = PluginHostedHtmlSourceV1Schema.safeParse(input.source);
    if (!source.success) return Object.freeze({ kind: 'rejected', code: 'source_invalid' });
    const requested = input.purpose === 'questionPage'
        ? normalizeUiSurfaceCapabilityRequestV1(input.requestedCapabilities)
        : null;
    const admission = input.purpose === 'questionPage'
        ? requested === null
            ? { kind: 'rejected' as const, code: 'capability_request_invalid' as const }
            : {
                kind: 'admitted' as const,
                capabilities: { ...requested, network: 'none' as const, networkOrigins: [], hostMethods: [], actions: [], resources: [] },
                advertisedHostMethods: PLUGIN_UI_QUESTION_PAGE_HOST_METHODS_V1,
                sessionWork: undefined,
            }
        : admitCallerAuthoredUiSurfaceCapabilitiesV1({
            request: input.requestedCapabilities,
            canOpenSessionWorkRow: input.canOpenSessionWorkRow,
            admittedHostMethods: input.admittedHostMethods,
        });
    if (admission.kind === 'rejected') return admission;
    return Object.freeze({
        kind: 'admitted',
        ...(admission.sessionWork ? { sessionWork: true as const } : {}),
        frameSource: Object.freeze({
            bundle: source.data,
            networkOrigins: admission.capabilities.networkOrigins,
            network: admission.capabilities.network === 'origins' ? undefined : admission.capabilities.network,
        }),
        callerConnect: admission.capabilities.actions.length > 0 || admission.capabilities.resources.length > 0,
        advertisedHostMethods: admission.advertisedHostMethods,
        capabilityManifest: Object.freeze({
            version: 1 as const,
            requested: admission.capabilities,
            advertisedHostMethods: admission.advertisedHostMethods,
        }),
    });
}
