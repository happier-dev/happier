import { tailscaleMembershipPrograms } from './providers/tailscale/membership.js';
import { normalizeRelayAccessCanonicalPublicServerUrl } from './normalizePublicServerUrl.js';
import type { BuiltinAccessProviderDefinition } from './types.js';
import { isRecord } from '@happier-dev/protocol/common/records';
import type { AccessProviderContributionV1 } from '@happier-dev/protocol/plugins/contributions/catalog';
import {
    AccessProviderSelectionV1Schema, accessProviderRefsEqualV1,
    type AccessProviderRefV1, type AccessCredentialPurposeRefV1,
} from '@happier-dev/protocol/plugins/contributions/accessProviderSelection';
import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion,
    type ProtocolComposableSchema,
} from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import type { RelayAccessConfig, RelayAccessProviderDescriptor, RelayAccessProviderId } from './types.js';
export type { RelayAccessConfig, RelayAccessProviderDescriptor, RelayAccessProviderId, RelayAccessRemedyId } from './types.js';

type BuiltinDeclaration = Readonly<{
    id: string; title: string; exposure: AccessProviderContributionV1['exposure'];
    configSchema: AccessProviderContributionV1['configSchema']; homeAccessMethod?: AccessProviderContributionV1['homeAccessMethod'];
    requiresUpstreamUrl: boolean; prerequisites: RelayAccessProviderDescriptor['prerequisites'];
    homeSetupTaskKind?: 'secureAccess.tailscale.v1'; credentialPurposes?: AccessProviderContributionV1['credentialPurposes'];
    icon: AccessProviderContributionV1['icon']; homeUi?: RelayAccessProviderDescriptor['homeUi'];
    capabilities?: AccessProviderContributionV1['capabilities'];
    membership?: AccessProviderContributionV1['membership'];
    remedies?: RelayAccessProviderDescriptor['remedies'];
    targets: AccessProviderContributionV1['targets']; https?: AccessProviderContributionV1['https'];
    temporary?: RelayAccessProviderDescriptor['temporary'];
}>;

const nonEmptyString = defineProtocolString({ minLength: 1 });
const emptyConfigSchema = defineProtocolObject({}, { policy: 'closed' });
const lanConfigSchema = defineProtocolObject({ url: nonEmptyString }, { policy: 'closed' });
const cloudflareNamedConfigSchema = defineProtocolObject({
    hostname: nonEmptyString,
    // Existing hostname-only Home selections remain readable. The
    // reviewed Domain selection carries the complete explicit leaf,
    // never inferred Cloudflare or connector image coordinates.
    controller: defineProtocolObject({
        accountId: nonEmptyString,
        zoneId: nonEmptyString,
        connector: defineProtocolObject({
            imageRef: nonEmptyString,
            version: nonEmptyString,
        }, { policy: 'closed' }),
        tunnel: defineProtocolUnion([
            defineProtocolObject({ kind: defineProtocolLiteral('create'), name: nonEmptyString }, { policy: 'closed' }),
            defineProtocolObject({ kind: defineProtocolLiteral('adopt'), tunnelId: nonEmptyString, name: nonEmptyString }, { policy: 'closed' }),
        ]),
        owned: defineProtocolArray(defineProtocolObject({
            hostname: nonEmptyString,
            path: nonEmptyString.optional(),
            expectedService: nonEmptyString,
        }, { policy: 'closed' })),
        dnsOwnership: defineProtocolArray(defineProtocolObject({
            hostname: nonEmptyString,
            recordId: nonEmptyString,
        }, { policy: 'closed' })),
    }, { policy: 'closed' }).optional(),
}, { policy: 'closed' });

const builtinConfigSchemas = new WeakMap<object, ProtocolComposableSchema<unknown>>([
    [emptyConfigSchema.jsonSchema, emptyConfigSchema],
    [lanConfigSchema.jsonSchema, lanConfigSchema],
    [cloudflareNamedConfigSchema.jsonSchema, cloudflareNamedConfigSchema],
]);
const emptyConfig = emptyConfigSchema.jsonSchema;

const declarations: readonly BuiltinDeclaration[] = [
    { id: 'localOnly', title: 'Local only', exposure: 'local', homeAccessMethod: 'local_only', configSchema: emptyConfig,
        icon: 'lock', homeUi: { titleKey: 'settings.relayAccess.providers.localOnly.title', subtitleKey: 'settings.relayAccess.providers.localOnly.subtitle' },
        targets: ['homeRelay'], requiresUpstreamUrl: false, prerequisites: [] },
    { id: 'lan', title: 'LAN / custom URL', exposure: 'lan', homeAccessMethod: 'lan',
        icon: 'wifi-high', homeUi: { titleKey: 'settings.relayAccess.providers.lan.title', subtitleKey: 'settings.relayAccess.providers.lan.subtitle', configStep: {
            testIDPrefix: 'relay-access-lan', hintKey: 'setupOnboarding.relayAccessUrlBody', fields: [{ id: 'url', labelKey: 'settings.relayAccess.fields.urlLabel', placeholderKey: 'common.urlPlaceholder', format: 'url', settingKey: 'lanUrl' }],
        } },
        configSchema: lanConfigSchema.jsonSchema,
        targets: ['homeRelay'], requiresUpstreamUrl: false, prerequisites: [{ kind: 'manualUrl' }] },
    { id: 'tailscaleServe', title: 'Tailscale Serve', exposure: 'privateNetwork', homeAccessMethod: 'tailscale_serve', configSchema: emptyConfig,
        temporary: { audience: 'tailnet', testOnly: false },
        icon: 'shield-check', homeUi: { titleKey: 'settings.relayAccess.providers.tailscaleServe.title', subtitleKey: 'settings.relayAccess.providers.tailscaleServe.subtitle', buildPolicyFeatureId: 'setup.relayAccess.allowTailscale' },
        remedies: { reasons: { tailscale_not_installed: 'tailscale.install', tailscale_command_not_found: 'tailscale.install', tailscale_serve_approval_required: 'tailscale.serve.approve' }, needsAuth: 'tailscale.login', notConfigured: 'tailscale.serve.enable' },
        targets: ['domainRoute', 'homeRelay'], https: { hostname: 'providerAssigned', ports: [443], paths: true },
        requiresUpstreamUrl: true, homeSetupTaskKind: 'secureAccess.tailscale.v1', prerequisites: [{ kind: 'tailscaleInstalled' }, { kind: 'tailscaleAuth' }] },
    { id: 'tailscaleFunnel', title: 'Tailscale Funnel', exposure: 'public', homeAccessMethod: 'tailscale_funnel', configSchema: emptyConfig,
        icon: 'globe', homeUi: { titleKey: 'settings.relayAccess.providers.tailscaleFunnel.title', subtitleKey: 'settings.relayAccess.providers.tailscaleFunnel.subtitle', buildPolicyFeatureId: 'setup.relayAccess.allowTailscale' },
        remedies: { reasons: { tailscale_not_installed: 'tailscale.install', tailscale_command_not_found: 'tailscale.install', tailscale_funnel_approval_required: 'tailscale.funnel.approve' }, needsAuth: 'tailscale.login', missingShareUrl: 'tailscale.funnel.approve' },
        targets: ['domainRoute', 'homeRelay'], https: { hostname: 'providerAssigned', ports: [443], paths: true },
        requiresUpstreamUrl: true, homeSetupTaskKind: 'secureAccess.tailscale.v1', prerequisites: [{ kind: 'tailscaleInstalled' }, { kind: 'tailscaleAuth' }] },
    { id: 'cloudflareQuick', title: 'Cloudflare Quick Tunnel', exposure: 'public', configSchema: emptyConfig,
        icon: 'cloud', targets: ['domainRoute'], https: { hostname: 'providerAssigned', ports: [443], paths: false },
        temporary: { audience: 'public', testOnly: true }, requiresUpstreamUrl: true, prerequisites: [] },
    { id: 'cloudflareNamed', title: 'Cloudflare (named tunnel)', exposure: 'public', homeAccessMethod: 'cloudflare_tunnel',
        icon: 'cloud', homeUi: { titleKey: 'settings.relayAccess.providers.cloudflareNamed.title', subtitleKey: 'settings.relayAccess.providers.cloudflareNamed.subtitle', buildPolicyFeatureId: 'setup.relayAccess.allowCloudflareTunnel',
            credentialBindings: [{ purpose: 'tunnel.manage', kind: 'connectedAccount', service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, settingKey: 'cloudflareToken' }], configStep: {
            testIDPrefix: 'relay-access-cloudflare', hintKey: 'setupOnboarding.relayAccessCloudflareBody', fields: [{ id: 'hostname', labelKey: 'settings.relayAccess.fields.hostnameLabel', format: 'hostname', settingKey: 'cloudflareHostname' }],
        } },
        remedies: { notConfigured: 'cloudflare.configure' },
        configSchema: cloudflareNamedConfigSchema.jsonSchema,
        targets: ['domainRoute', 'homeRelay'], https: { hostname: 'custom', ports: [443], paths: true },
        requiresUpstreamUrl: true, prerequisites: [{ kind: 'cloudflareHostname' }, { kind: 'credentialPurpose', purpose: 'tunnel.manage' }],
        credentialPurposes: [{ purpose: 'tunnel.manage', required: true }] },
    { id: 'tailscale', title: 'Tailscale', exposure: 'privateNetwork', configSchema: emptyConfig,
        icon: 'network', targets: ['machine'], capabilities: ['management', 'privateNetwork'],
        membership: tailscaleMembershipPrograms, requiresUpstreamUrl: false,
        prerequisites: [{ kind: 'tailscaleInstalled' }], credentialPurposes: [{ purpose: 'network.join', required: false }] },
    { id: 'caddy', title: 'Caddy', exposure: 'public', configSchema: emptyConfig,
        icon: 'globe', targets: ['machine', 'domainRoute'], capabilities: ['ingress'],
        // Actual HTTPS ports arrive only from the owned native listener observation.
        requiresUpstreamUrl: false, prerequisites: [] },
];

/** One declaration source projects the native codecs and pre-plugin Home subset. */
export const relayAccessProviderDescriptors: readonly RelayAccessProviderDescriptor[] = declarations.map(declaration => {
    const definition: BuiltinAccessProviderDefinition = {
        id: declaration.id, title: declaration.title, icon: declaration.icon, schemaVersion: 1,
        targets: declaration.targets, capabilities: declaration.capabilities ?? ['ingress'],
        exposure: declaration.exposure, configSchema: declaration.configSchema,
        ...(declaration.https ? { https: declaration.https } : {}), inboundPorts: [],
        credentialPurposes: declaration.credentialPurposes ?? [],
        actions: declaration.membership
            ? { inspect: 'machines.reachability.inspect', join: 'machines.reachability.configure', leave: 'machines.reachability.configure' }
            : { inspect: 'machines.reachability.inspect', configure: 'machines.reachability.configure', disable: 'machines.reachability.configure' },
        ...(declaration.homeAccessMethod ? { homeAccessMethod: declaration.homeAccessMethod } : {}),
        ...(declaration.membership ? { membership: declaration.membership } : {}),
    };
    return Object.freeze({ id: declaration.id, title: declaration.title, provider: { kind: 'builtin' as const, id: declaration.id }, definition,
        exposure: declaration.exposure === 'public' ? 'public' as const : 'private' as const,
        prerequisites: declaration.prerequisites, requiresUpstreamUrl: declaration.requiresUpstreamUrl,
        ...(declaration.temporary ? { temporary: declaration.temporary } : {}),
        ...(declaration.homeUi ? { homeUi: declaration.homeUi } : {}),
        ...(declaration.remedies ? { remedies: declaration.remedies } : {}),
        ...(declaration.homeSetupTaskKind ? { homeSetupTaskKind: declaration.homeSetupTaskKind } : {}) });
});
export const relayAccessProviderIds: readonly string[] = relayAccessProviderDescriptors.map(descriptor => descriptor.id);
export const relayAccessProviderDescriptorsById: Readonly<Record<string, RelayAccessProviderDescriptor>> = Object.freeze(
    Object.fromEntries(relayAccessProviderDescriptors.map(descriptor => [descriptor.id, descriptor])),
);
export type RelayAccessBuildPolicy = Readonly<{ allowTailscale: boolean; allowCloudflareTunnel: boolean }>;

/** Build constraints are projected once from declarations, not re-decided by surfaces. */
export function filterRelayAccessProviderDescriptors(
    policy: RelayAccessBuildPolicy,
    descriptors: readonly RelayAccessProviderDescriptor[] = relayAccessProviderDescriptors,
): readonly RelayAccessProviderDescriptor[] {
    const allowed = {
        'setup.relayAccess.allowTailscale': policy.allowTailscale,
        'setup.relayAccess.allowCloudflareTunnel': policy.allowCloudflareTunnel,
    };
    return descriptors.filter(descriptor => !descriptor.homeUi?.buildPolicyFeatureId || allowed[descriptor.homeUi.buildPolicyFeatureId]);
}

export function getRelayAccessProviderDescriptor(provider: AccessProviderRefV1): RelayAccessProviderDescriptor {
    const descriptor = relayAccessProviderDescriptors.find(candidate => accessProviderRefsEqualV1(candidate.provider, provider));
    if (!descriptor) throw Object.assign(new Error('access_provider_unavailable'), { code: 'access_provider_unavailable' });
    return descriptor;
}

export type AccessProviderCatalogEntry = Readonly<{ provider: AccessProviderRefV1; definition: AccessProviderContributionV1 }>;

/**
 * Shared structural parsing and closed descriptor config admission boundary.
 * Builtin descriptors validate directly through protocolComposableSchema with 0 AJV;
 * custom plugin schemas delegate to the caller-provided schema validator (fail-closed when omitted).
 */
export function parseRelayAccessConfigWithValidator(
    value: unknown,
    catalog: readonly AccessProviderCatalogEntry[] = relayAccessProviderDescriptors,
    validateCustomConfig?: (configSchema: AccessProviderContributionV1['configSchema'], config: unknown) => boolean,
): RelayAccessConfig | null {
    const selection = AccessProviderSelectionV1Schema.safeParse(value);
    if (!selection.success) return null;
    const provider = selection.data.provider;
    const descriptor = catalog === relayAccessProviderDescriptors && 'kind' in provider && provider.kind === 'builtin'
        ? (Object.hasOwn(relayAccessProviderDescriptorsById, provider.id) ? relayAccessProviderDescriptorsById[provider.id] : undefined)
        : catalog.find(entry => accessProviderRefsEqualV1(entry.provider, provider));
    if (!descriptor) return null;
    const builtinSchema = builtinConfigSchemas.get(descriptor.definition.configSchema);
    const configValid = builtinSchema
        ? builtinSchema.safeParse(selection.data.config).success
        : (validateCustomConfig ? validateCustomConfig(descriptor.definition.configSchema, selection.data.config) : false);
    if (!configValid) return null;
    if (selection.data.credentialRefs.length > 0) {
        const purposes = new Set(descriptor.definition.credentialPurposes.map(requirement => requirement.purpose));
        if (selection.data.credentialRefs.some(ref => !purposes.has(ref.purpose))) return null;
    }
    return selection.data;
}

/** Admits new selections against builtin relay-access descriptors without importing AJV. */
export function parseBuiltinRelayAccessConfig(
    value: unknown,
    catalog: readonly RelayAccessProviderDescriptor[] = relayAccessProviderDescriptors,
): RelayAccessConfig | null {
    const selection = parseRelayAccessConfigWithValidator(value, catalog);
    if (!selection || readBuiltinRelayAccessProviderId(selection.provider) !== 'lan') return selection;
    const config = selection.config;
    return isRecord(config) && normalizeRelayAccessCanonicalPublicServerUrl(config.url) !== null ? selection : null;
}

export function createBuiltinRelayAccessSelection(
    id: RelayAccessProviderId,
    config: RelayAccessConfig['config'] = {},
    credentialRefs: readonly AccessCredentialPurposeRefV1[] = [],
): RelayAccessConfig {
    const selection = parseBuiltinRelayAccessConfig({ provider: { kind: 'builtin', id }, config, credentialRefs: [...credentialRefs] });
    if (!selection) throw Object.assign(new Error('invalid_access_provider_selection'), { code: 'invalid_access_provider_selection' });
    return selection;
}

/** A native/Home display key never grants installed-plugin authority. */
export function readBuiltinRelayAccessProviderId(provider: AccessProviderRefV1): string | null {
    return 'kind' in provider && provider.kind === 'builtin' && Object.hasOwn(relayAccessProviderDescriptorsById, provider.id) ? provider.id : null;
}
