import type { MachineSpawnReadinessV1 } from '@happier-dev/protocol/machines/machineSpawnReadinessV1';
import type { SessionCredentialReadinessV1 } from '@happier-dev/protocol/sessions/control/sessionReadinessV1';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor';
import type { AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';
import type { QualifiedConnectedAccountListResponseV4 } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { t, tLoose } from '@/text';
import { isCloudRuntimeDescriptor, readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';
import { getAgentSessionId } from '@/agents/runtime/resumeCapabilities';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveAgentUiBehaviorFromSessionMetadata, type AgentUiBehavior } from './registryUiBehavior';

export type AgentCloudControllerProps = Readonly<{
    hostedByHome?: boolean;
    machineId: string | null;
    machineName?: string | null;
    scope: Readonly<{ serverId: string; accountId: string }> | null;
    targetKey: string;
    controller: MachineSpawnReadinessV1['status'];
    awaitingWake: boolean;
    awaitingPreparation: boolean;
    openAgentSetup: () => void;
}>;

export type AgentCloudHeaderPresentation = Readonly<{
    navigation?: Readonly<{ label: string; url: string }>;
    copy: readonly Readonly<{ id: 'id' | 'resume'; label: string; value: string }>[];
    waiting: string;
    paused: (accepted: boolean) => string;
}>;

export type AgentCloudCredentialReadiness =
    | Readonly<{ status: 'checking' | 'unavailable' }>
    | Readonly<{ status: 'observed'; fact: SessionCredentialReadinessV1 }>;

type CloudLabelParams = Readonly<Record<string, string>>;
export type TranslateCloudLabel = (key: string, params?: CloudLabelParams) => string;

export function translateAgentCloudLabel(behavior: Pick<AgentUiBehavior, 'cloudTranslation'> | null): TranslateCloudLabel {
    return (key, params) => {
        const translated = behavior?.cloudTranslation?.(key);
        if (translated) return params ? translated.replace(/\{(\w+)\}/g, (match, name: string) => params[name] ?? match) : translated;
        return params ? (t as TranslateCloudLabel)(key, params) : tLoose(key);
    };
}

const CLOUD_FIELD_PATTERN_CACHE_LIMIT = 64;
const cloudFieldPatternCache = new Map<string, RegExp | null>();

export function matchesCloudFieldPattern(value: string, pattern: string, ignoreCase = false): boolean {
    const key = `${ignoreCase ? '1' : '0'}:${pattern}`;
    let compiled = cloudFieldPatternCache.get(key);
    if (compiled === undefined) {
        try {
            compiled = new RegExp(pattern, ignoreCase ? 'iu' : 'u');
        } catch {
            compiled = null;
        }
        if (cloudFieldPatternCache.size >= CLOUD_FIELD_PATTERN_CACHE_LIMIT) {
            const oldestKey = cloudFieldPatternCache.keys().next().value;
            if (oldestKey !== undefined) cloudFieldPatternCache.delete(oldestKey);
        }
        cloudFieldPatternCache.set(key, compiled);
    }
    return compiled !== null && compiled.test(value);
}

export function readAgentCloudHeader(
    link: AgentUiCloudDeclarationV1['vendorLink'],
    descriptor: RuntimeDescriptorV1,
    publishedProviderSessionId: string | null | undefined,
    translate: TranslateCloudLabel,
): AgentCloudHeaderPresentation | null {
    if (!link) return null;
    const candidate = publishedProviderSessionId ?? descriptor.agent.providerSessionId;
    const id = typeof candidate === 'string' && candidate.trim().length > 0
        && (!link.idPattern || matchesCloudFieldPattern(candidate, link.idPattern.source, link.idPattern.ignoreCase))
        ? candidate : null;
    const url = link.appendSessionId
        ? id && id !== '.' && id !== '..' ? link.url.replace(/\/$/u, '') + '/' + encodeURIComponent(id) : null
        : link.url;
    if (!url && !id && link.appendSessionId && !link.idPattern) return null;
    const copy: AgentCloudHeaderPresentation['copy'][number][] = [];
    if (id && link.copyIdKey) copy.push({ id: 'id', label: translate(link.copyIdKey), value: id });
    if (id && link.idPattern && link.resume) copy.push({ id: 'resume', label: translate(link.resume.labelKey), value: link.resume.command + ' ' + id });
    return {
        navigation: url ? { url, label: translate(link.labelKey) } : undefined,
        copy,
        waiting: translate(link.waitingKey),
        paused: accepted => translate(accepted && link.activePausedKey ? link.activePausedKey : link.pausedKey),
    };
}

export function readSessionAgentCloudPresentation(
    metadata: Parameters<typeof getAgentSessionId>[0],
    accountScope?: ServerAccountScope | null,
) {
    const descriptor = readRuntimeDescriptorV1FromMetadata(metadata);
    const behavior = descriptor && isCloudRuntimeDescriptor(descriptor)
        ? resolveAgentUiBehaviorFromSessionMetadata(metadata, accountScope) : null;
    const declaration = behavior?.cloud;
    const translate = translateAgentCloudLabel(behavior);
    return {
        declaration,
        translate,
        header: descriptor && declaration
            ? readAgentCloudHeader(declaration.vendorLink, descriptor, getAgentSessionId(metadata), translate) : null,
    };
}

export function readCloudPayerLabel(
    payer: AgentUiCloudDeclarationV1['payer'],
    machine: string | null,
    environment: Readonly<Record<string, string>>,
    translate: TranslateCloudLabel,
): string {
    const environmentName = payer.environmentFieldKey ? environment[payer.environmentFieldKey] : undefined;
    if (environmentName && payer.environmentLabelKey) return translate(payer.environmentLabelKey, { environment: environmentName });
    if (machine && payer.controllerLabelKey) return translate(payer.controllerLabelKey, { machine });
    return translate(payer.labelKey);
}

export function readCloudEnvironmentFields(
    environment: AgentUiCloudDeclarationV1['environment'],
    savedEnvironmentId: string,
    object: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> {
    if (environment.selection.kind === 'object') return object ?? {};
    if (environment.selection.choices) {
        const index = savedEnvironmentId.indexOf(':');
        const field = environment.fields[0];
        return index >= 0 && field ? { [field.key]: savedEnvironmentId.slice(index + 1) } : {};
    }
    const separator = environment.selection.separator;
    const fields: Record<string, string> = {};
    for (const [index, field] of environment.fields.entries()) {
        // The last field may itself contain the separator (for example owner/repository).
        const end = separator && index < environment.fields.length - 1 ? savedEnvironmentId.indexOf(separator) : -1;
        const value = end < 0 ? savedEnvironmentId : savedEnvironmentId.slice(0, end);
        savedEnvironmentId = end < 0 ? '' : savedEnvironmentId.slice(end + (separator?.length ?? 0));
        if (value || !field.defaultFromProviderIdentity) fields[field.key] = value;
    }
    return fields;
}

type CloudEnvironment = AgentUiCloudDeclarationV1['environment'];
type CloudEnvironmentFields = Readonly<Record<string, string>>;

export function readCloudEnvironmentDefaults(
    fields: CloudEnvironment['fields'],
    identity: QualifiedConnectedAccountListResponseV4['accounts'][number]['providerIdentity'],
): CloudEnvironmentFields {
    const defaults: Record<string, string> = {};
    for (const field of fields) {
        const value = field.defaultFromProviderIdentity && identity?.[field.defaultFromProviderIdentity];
        if (value && (!field.pattern || matchesCloudFieldPattern(value, field.pattern))) defaults[field.key] = value;
    }
    return defaults;
}

export function buildCloudEnvironmentSelection(
    environment: CloudEnvironment,
    fields: CloudEnvironmentFields,
    options: Readonly<{ choiceId?: string; allowIncompleteDraft?: boolean }> = {},
): Record<string, string | Record<string, string>> | undefined {
    const normalized: Record<string, string> = {};
    for (const field of environment.fields) {
        const value = fields[field.key]?.trim() ?? '';
        if (!value) {
            if (!options.allowIncompleteDraft || (field.defaultFromProviderIdentity && fields[field.key] !== undefined)) return undefined;
            continue;
        }
        if (field.pattern && !matchesCloudFieldPattern(value, field.pattern)) return undefined;
        normalized[field.key] = value;
    }
    if (Object.keys(normalized).length === 0) return undefined;
    if (environment.selection.kind === 'object') return { [environment.selection.key]: normalized };
    // Empty segments keep an authored field in the draft while another field is filled at launch.
    const id = environment.fields.map(field => normalized[field.key] ?? '').join(environment.selection.separator ?? '');
    return { savedEnvironmentId: options.choiceId ? options.choiceId + ':' + id : id };
}

export function readCloudCredential(declaration: AgentUiCloudDeclarationV1 | undefined) {
    const readiness = declaration?.readiness;
    return readiness?.kind === 'credential' ? readiness : readiness?.credential;
}

/** Use the requester's already selected profile for the Action's declared service. */
export function readCloudEnvironmentCredentialRef(
    options: AgentUiCloudDeclarationV1['environment']['options'],
    bindings: ConnectedServiceBindingsV2 | null,
) {
    const service = options?.credentialService;
    if (!service) return undefined;
    const binding = bindings?.bindingsByServiceId[buildQualifiedPluginContributionKey(service)];
    return binding?.source === 'connected' && binding.selection === 'profile'
        ? { service, accountId: binding.profileId }
        : undefined;
}
