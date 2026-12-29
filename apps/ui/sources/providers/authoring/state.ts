import { CUSTOM_PROVIDER_AUTHORING_PROTOCOLS_V1, defaultCustomProviderCatalogParserV1, defaultCustomProviderModelsPathV1, normalizeCustomProviderAdvancedTemplateV1, normalizeCustomProviderTemplateV1, type CustomProviderCredentialStyleV1, type CustomProviderSimpleFormV1 } from '@happier-dev/protocol/providers/connections/normalizeCustomTemplateV1';
import { isBundledProviderCatalogParserV1, type BundledProviderCatalogParserV1 } from '@happier-dev/protocol/providers/catalog/descriptorV1';
import type { CustomProviderTemplateV1 } from '@happier-dev/protocol/providers/connections/customTemplateV1';
import type { ProviderReasoningEffortLevelV1 } from '@happier-dev/protocol/providers/catalog/reasoningEffort';
import { hasOnlyAnthropicVersionHeader, normalizeProviderPublicHeaders, providerPublicHeaderValuesAreSendable, PROVIDER_PUBLIC_HEADER_VALUE_ENCODING_ERROR } from '@happier-dev/protocol/providers/credential-headers';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1 } from '@happier-dev/protocol/providers/capabilities/v1';

export type CustomProviderPreset = CustomProviderSimpleFormV1['protocol'];

export type CustomProviderAdvancedEndpointDraft = Readonly<{
    protocol: CustomProviderPreset;
    enabled: boolean;
    baseUrl: string;
    credentialStyle: CustomProviderCredentialStyleV1;
    credentialHeader: string;
    publicHeadersText: string;
    /** Null uses the preset's default. An empty field disables probing this endpoint. */
    probePathsText: string | null;
    probeParser: BundledProviderCatalogParserV1;
}>;

export type CustomProviderDraft = Readonly<{
    name: string;
    protocol: CustomProviderPreset;
    baseUrl: string;
    requiresApiKey: boolean;
    credentialStyle: CustomProviderCredentialStyleV1;
    credentialHeader: string;
    catalog: 'manual' | 'probe';
    modelsPath: string;
    advanced: boolean;
    endpoints: readonly CustomProviderAdvancedEndpointDraft[];
    manualModelsText: string;
    /** Tiers every model in `manualModelsText` declares; none declares none. */
    manualReasoningEffortLevels: readonly ProviderReasoningEffortLevelV1[];
    manualContextWindowText: string;
}>;

/**
 * The advanced form lays out one endpoint card per authoring protocol.
 * MEMBERSHIP is owned by Protocol; only the on-screen ORDER is local, and the
 * rank map is exhaustive over that membership, so a protocol added upstream
 * cannot silently disappear from this screen.
 */
const CUSTOM_PROTOCOL_DISPLAY_RANK = {
    'openai-responses': 0,
    'openai-chat': 1,
    anthropic: 2,
    [OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1]: 3,
} as const satisfies Record<CustomProviderPreset, number>;

export const CUSTOM_PROTOCOLS: readonly CustomProviderPreset[] = [...CUSTOM_PROVIDER_AUTHORING_PROTOCOLS_V1]
    .sort((left, right) => CUSTOM_PROTOCOL_DISPLAY_RANK[left] - CUSTOM_PROTOCOL_DISPLAY_RANK[right]);

function endpointDraft(protocol: CustomProviderPreset, enabled: boolean, baseUrl = ''): CustomProviderAdvancedEndpointDraft {
    const defaults = protocolDefaults(protocol);
    return {
        protocol,
        enabled,
        baseUrl,
        credentialStyle: defaults.credentialStyle,
        credentialHeader: '',
        publicHeadersText: protocol === 'anthropic' ? 'anthropic-version: 2023-06-01' : '',
        probePathsText: defaults.catalog === 'probe' ? null : '',
        probeParser: defaultCustomProviderCatalogParserV1(protocol),
    };
}

function protocolDefaults(protocol: CustomProviderPreset): Pick<
    CustomProviderDraft,
    'protocol' | 'credentialStyle' | 'catalog'
> {
    if (protocol === 'anthropic') {
        return {
            protocol,
            credentialStyle: 'x-api-key',
            catalog: 'probe',
        };
    }
    if (protocol === OPENAI_REALTIME_PROVIDER_WIRE_PROTOCOL_V1) {
        return { protocol, credentialStyle: 'bearer', catalog: 'manual' };
    }
    return { protocol, credentialStyle: 'bearer', catalog: 'probe' };
}

export function readCustomProviderDefaultModelsPath(protocol: CustomProviderPreset, baseUrl: string): string {
    try {
        return defaultCustomProviderModelsPathV1(protocol, baseUrl);
    } catch {
        return ''; // The base URL is still being edited.
    }
}

export function customProviderAdvancedEndpointHasProbe(endpoint: CustomProviderAdvancedEndpointDraft): boolean {
    return endpoint.probePathsText === null || endpoint.probePathsText.trim().length > 0;
}

export function createCustomProviderDraft(protocol: CustomProviderPreset): CustomProviderDraft {
    const defaults = protocolDefaults(protocol);
    return {
        name: '',
        baseUrl: '',
        requiresApiKey: true,
        credentialHeader: '',
        ...defaults,
        modelsPath: '',
        advanced: false,
        endpoints: CUSTOM_PROTOCOLS.map((candidate) => endpointDraft(candidate, candidate === protocol)),
        manualModelsText: '',
        manualReasoningEffortLevels: [],
        manualContextWindowText: '',
    };
}

export function updateCustomProviderDraftPreset(
    draft: CustomProviderDraft,
    protocol: CustomProviderPreset,
): CustomProviderDraft {
    const defaults = protocolDefaults(protocol);
    return {
        ...draft,
        ...defaults,
        modelsPath: '',
        endpoints: CUSTOM_PROTOCOLS.map((candidate) => endpointDraft(
            candidate,
            candidate === protocol,
            candidate === protocol ? draft.baseUrl : '',
        )),
    };
}

function readProbePaths(value: string): string[] {
    return value.split(/\r?\n/u).map((path) => path.trim()).filter(Boolean);
}

function simpleDraftForEndpoint(draft: CustomProviderDraft, endpoint: CustomProviderAdvancedEndpointDraft): CustomProviderDraft {
    return {
        ...draft,
        advanced: false,
        protocol: endpoint.protocol,
        baseUrl: endpoint.baseUrl,
        credentialStyle: endpoint.credentialStyle,
        credentialHeader: endpoint.credentialHeader,
        catalog: customProviderAdvancedEndpointHasProbe(endpoint) ? 'probe' : 'manual',
        modelsPath: readProbePaths(endpoint.probePathsText ?? '')[0] ?? '',
    };
}

/** Switch to Simple only when its saved template would keep the Advanced settings. */
export function updateCustomProviderDraftAdvanced(
    draft: CustomProviderDraft,
    advanced: boolean,
): CustomProviderDraft {
    if (draft.advanced === advanced) return draft;
    if (advanced) {
        return {
            ...draft,
            advanced,
            endpoints: draft.endpoints.map((endpoint) => endpoint.enabled && endpoint.protocol === draft.protocol ? {
                ...endpoint,
                baseUrl: draft.baseUrl,
                credentialStyle: draft.credentialStyle,
                credentialHeader: draft.credentialHeader,
                probePathsText: draft.catalog === 'probe' ? draft.modelsPath.trim() || null : '',
            } : endpoint),
        };
    }
    const endpoint = draft.endpoints.find((candidate) => candidate.enabled);
    if (!endpoint) return draft;
    const simple = simpleDraftForEndpoint(draft, endpoint);
    // Compare the shared fields with valid values so an unfinished draft can still change presentation.
    const comparableEndpoint = { ...endpoint, baseUrl: 'https://example.invalid', credentialHeader: 'x-provider-key' };
    const comparableAdvanced = {
        ...draft,
        name: 'Provider',
        endpoints: draft.endpoints.map((candidate) => candidate === endpoint ? comparableEndpoint : candidate),
    };
    return sameTemplate(simpleDraftForEndpoint(comparableAdvanced, comparableEndpoint), comparableAdvanced)
        ? simple
        : draft;
}

function parsePublicHeaders(value: string): Readonly<Record<string, string>> {
    const result: Record<string, string> = Object.create(null) as Record<string, string>;
    const names = new Set<string>();
    for (const [index, rawLine] of value.split(/\r?\n/u).entries()) {
        const line = rawLine.trim();
        if (!line) continue;
        const separator = line.indexOf(':');
        if (separator <= 0 || !line.slice(separator + 1).trim()) {
            throw new TypeError(`Public header line ${index + 1} must use Name: Value`);
        }
        const name = line.slice(0, separator).trim();
        const normalizedName = name.toLowerCase();
        if (names.has(normalizedName)) throw new TypeError(`Duplicate public header: ${name}`);
        names.add(normalizedName);
        result[name] = line.slice(separator + 1).trim();
    }
    return result;
}

export function customProviderDraftOffersClaudeSignIn(draft: CustomProviderDraft): boolean {
    if (draft.requiresApiKey) return false;
    if (!draft.advanced) return draft.protocol === 'anthropic';
    return draft.endpoints.some(endpoint => {
        if (!endpoint.enabled || endpoint.protocol !== 'anthropic') return false;
        try {
            const headers = normalizeProviderPublicHeaders(parsePublicHeaders(endpoint.publicHeadersText));
            return hasOnlyAnthropicVersionHeader(headers) && providerPublicHeaderValuesAreSendable(headers);
        } catch {
            return false;
        }
    });
}

export function readCustomProviderPublicHeadersError(value: string): string | null {
    if (!value) return null;
    try {
        return providerPublicHeaderValuesAreSendable(parsePublicHeaders(value)) ? null : PROVIDER_PUBLIC_HEADER_VALUE_ENCODING_ERROR;
    } catch (error) {
        return error instanceof TypeError ? error.message : null;
    }
}

export function buildCustomProviderTemplate(draft: CustomProviderDraft): CustomProviderTemplateV1 {
    if (draft.advanced) {
        const endpoints = draft.endpoints.filter((endpoint) => endpoint.enabled);
        return normalizeCustomProviderAdvancedTemplateV1({
            name: draft.name,
            endpoints: endpoints.map((endpoint) => ({
                protocol: endpoint.protocol,
                baseUrl: endpoint.baseUrl,
                ...(endpoint.publicHeadersText.trim()
                    ? { publicHeaders: parsePublicHeaders(endpoint.publicHeadersText) }
                    : {}),
                ...(draft.requiresApiKey ? {
                    credentialStyle: endpoint.credentialStyle,
                    ...(endpoint.credentialStyle === 'custom-header' || endpoint.credentialStyle === 'custom-header-bearer'
                        ? { credentialHeader: endpoint.credentialHeader }
                        : {}),
                } : {}),
            })),
            probes: endpoints.flatMap((endpoint) => readProbePaths(endpoint.probePathsText
                ?? defaultCustomProviderModelsPathV1(endpoint.protocol, endpoint.baseUrl))
                .map((path) => ({ protocol: endpoint.protocol, path, parser: endpoint.probeParser }))),
        });
    }
    return normalizeCustomProviderTemplateV1({
        name: draft.name,
        protocol: draft.protocol,
        baseUrl: draft.baseUrl,
        ...(draft.requiresApiKey ? {
            credentialStyle: draft.credentialStyle,
            ...(draft.credentialStyle === 'custom-header' || draft.credentialStyle === 'custom-header-bearer'
                ? { credentialHeader: draft.credentialHeader }
                : {}),
        } : {}),
        catalog: draft.catalog,
        ...(draft.catalog === 'probe' && draft.modelsPath.trim() ? { modelsPath: draft.modelsPath.trim() } : {}),
    });
}

function isCustomProviderPreset(protocol: string): protocol is CustomProviderPreset {
    return (CUSTOM_PROTOCOLS as readonly string[]).includes(protocol);
}

/** The form's credential shorthand for a stored header destination (the inverse of the normalizer's). */
function credentialStyleFromDestination(destination: Readonly<{ name: string; format: 'raw' | 'bearer' }>): Pick<
    CustomProviderAdvancedEndpointDraft, 'credentialStyle' | 'credentialHeader'
> {
    const name = destination.name.toLowerCase();
    if (destination.format === 'bearer' && name === 'authorization') return { credentialStyle: 'bearer', credentialHeader: '' };
    if (destination.format === 'raw' && name === 'x-api-key') return { credentialStyle: 'x-api-key', credentialHeader: '' };
    if (destination.format === 'raw' && name === 'api-key') return { credentialStyle: 'api-key', credentialHeader: '' };
    return {
        credentialStyle: destination.format === 'bearer' ? 'custom-header-bearer' : 'custom-header',
        credentialHeader: destination.name,
    };
}

function sameTemplate(draft: CustomProviderDraft, expected: CustomProviderTemplateV1 | CustomProviderDraft): boolean {
    try {
        return sameStrictJsonValue(buildCustomProviderTemplate(draft),
            'advanced' in expected ? buildCustomProviderTemplate(expected) : expected);
    } catch {
        return false;
    }
}

/**
 * Reopens a saved custom template in the authoring form (F08): the simple form when it can express
 * it, otherwise the advanced one. Null when neither form can — the editor is offered only where
 * saving it back without changes writes exactly the template it showed, so editing never drops a
 * header, probe or credential the form has no field for.
 */
export function createCustomProviderDraftFromTemplate(template: CustomProviderTemplateV1): CustomProviderDraft | null {
    const endpoints = new Map(template.endpointTemplates.map((endpoint) => [endpoint.protocol, endpoint] as const));
    const first = template.endpointTemplates[0];
    if (!first || !isCustomProviderPreset(first.protocol)) return null;
    if (template.endpointTemplates.some((endpoint) => !isCustomProviderPreset(endpoint.protocol))) return null;
    const probes = template.catalog.source === 'probe' ? template.catalog.probes : [];
    const endpointDrafts: CustomProviderAdvancedEndpointDraft[] = [];
    for (const protocol of CUSTOM_PROTOCOLS) {
        const endpoint = endpoints.get(protocol);
        if (!endpoint) {
            endpointDrafts.push(endpointDraft(protocol, false));
            continue;
        }
        const transport = template.credential?.transports.find((candidate) => candidate.protocols.includes(protocol));
        const ownProbes = probes.filter((probe) => probe.endpointTemplateId === endpoint.id);
        const parser = ownProbes[0]?.parser ?? defaultCustomProviderCatalogParserV1(protocol);
        if (!isBundledProviderCatalogParserV1(parser)) return null;
        endpointDrafts.push({
            ...endpointDraft(protocol, true, endpoint.baseUrl ?? ''),
            ...(transport ? credentialStyleFromDestination(transport.destination) : {}),
            publicHeadersText: Object.entries(endpoint.publicHeaders ?? {}).map(([name, value]) => `${name}: ${value}`).join('\n'),
            probePathsText: ownProbes.map((probe) => probe.path).join('\n'),
            probeParser: parser,
        });
    }
    const advanced: CustomProviderDraft = {
        ...createCustomProviderDraft(first.protocol),
        name: template.name,
        requiresApiKey: template.credential !== undefined,
        advanced: true,
        endpoints: endpointDrafts,
    };
    const onlyEndpoint = template.endpointTemplates.length === 1
        ? endpointDrafts.find((endpoint) => endpoint.enabled)
        : undefined;
    if (onlyEndpoint) {
        const simple = simpleDraftForEndpoint(advanced, onlyEndpoint);
        if (sameTemplate(simple, template)) return simple;
    }
    return sameTemplate(advanced, template) ? advanced : null;
}
