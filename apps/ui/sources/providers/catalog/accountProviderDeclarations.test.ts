import { describe, expect, it } from 'vitest';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { TeamCredentialResourceCatalogEntryV1Schema } from '@happier-dev/protocol/teams';
import { teamCredentialDisplayNameFixture } from '@/dev/testkit';
import { buildSessionModelPickerSections } from '@/components/sessions/modelPicker/buildSessionModelPickerSections';
import {
    readAccountAgentCatalogConnectedServices,
    readAccountAgentProviderDeclarations,
    readAccountAgentProviderRequirements,
    readAccountAgentBrokeredUse,
    readAccountAgentConnectedAccountServiceKeys,
    readAccountProviderDeclarations,
    readAccountProviderDeclaration,
    readProviderConnectionPickerKind,
    readProviderContributionIcon,
    resolveAccountAgentProviderRequirements,
    type ProviderDeclarationContext,
} from './accountProviderDeclarations';

describe('admitted Provider declarations', () => {
    it('can configure current Cloudflare account routes and Kilo billing without a Machine projection', () => {
        const account = { kind: 'account' } as const;
        const cloudflare = 'happier.provider.cloudflare-ai-gateway/cloudflare-ai-gateway';
        const routes = [
            ...(readAccountProviderDeclaration(cloudflare, account)?.definition.endpointTemplates ?? []),
            ...(readAccountProviderDeclaration(`${cloudflare}-account`, account)?.definition.endpointTemplates ?? []),
        ].filter(endpoint => endpoint.addressConstraint?.origin === 'https://api.cloudflare.com');
        expect(routes.map(endpoint => endpoint.protocol)).toEqual(['openai-chat', 'openai-responses', 'anthropic']);
        for (const route of routes) expect(Object.keys(route.publicHeaderHints ?? {})).toEqual(expect.arrayContaining([
            'cf-aig-request-timeout', 'cf-aig-max-attempts', 'cf-aig-retry-delay', 'cf-aig-backoff',
        ]));
        expect(readAccountProviderDeclaration('happier.agent.kilo/kilo-gateway', account)?.definition.usageSources).toMatchObject([
            { id: 'account-credits', billingCredential: { origin: 'https://api.kilo.ai', slotId: 'billingKey' } },
        ]);
    });

    it('derives installed native-login constraints from the same exact declaration as brokered selection', () => {
        const service = { pluginId: 'acme.login', localId: 'subscription' };
        const requirements = readAccountAgentProviderRequirements('agent:happier.agent.codex/codex', { kind: 'account' })!;
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
            native: { id: 'native', identity: { pluginId: 'acme.agent', localId: 'native' }, title: 'Acme Native',
                connectedAccounts: [{ purpose: 'login', service, materializationKinds: ['environment'] }] },
            provider: { id: 'provider', identity: { pluginId: 'acme.agent', localId: 'provider' }, title: 'Acme Provider',
                providerRequirements: requirements, connectedAccounts: [{ purpose: 'login', service, materializationKinds: ['environment'] }] },
        } });
        const context: ProviderDeclarationContext = { kind: 'machine', projection };
        expect(readAccountAgentBrokeredUse('agent:acme.agent/native', context)).toEqual({ kind: 'native_login_required' });
        expect(readAccountAgentBrokeredUse('agent:acme.agent/provider', context)).toEqual({ kind: 'supported', requirements });
        expect(readAccountAgentBrokeredUse('agent:missing.plugin/native', context)).toEqual({ kind: 'unknown' });
    });
    it('requests selected custom-upstream account catalogs only for the exact Agent declarations', () => {
        const connected = { source: 'connected' as const, selection: 'profile' as const, profileId: 'selected-account' };
        const selected = readAccountAgentCatalogConnectedServices('agent:happier.agent.copilot/copilot', { kind: 'account' }, {
            v: 2, bindingsByServiceId: {
                'happier.agent.codex/openai-codex': connected,
                'happier.voice.openai/openai': connected,
                'foreign.plugin/undeclared': connected,
            },
        });
        expect(selected?.bindingsByServiceId['happier.agent.codex/openai-codex']).toEqual(connected);
        expect(selected?.bindingsByServiceId['foreign.plugin/undeclared']).toBeUndefined();
        expect(readAccountAgentCatalogConnectedServices('agent:happier.agent.copilot/copilot', { kind: 'machine', projection: null },
            { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': connected } })).toBeNull();
    });
    it.each(['ohMyPi', 'ohmypi', 'oh-my-pi', 'omp'])('resolves connected services for legacy bundled routing id %s through its declared identity', (agentId) => {
        expect(readAccountAgentConnectedAccountServiceKeys(`backend:${agentId}`, { kind: 'account' }))
            .toContain('happier.agent.claude/anthropic');
        expect(readAccountAgentConnectedAccountServiceKeys(`backend:${agentId}`, { kind: 'machine', projection: null }))
            .toBeNull();
    });

    it('supplements Account facts with admitted dynamic declarations without weakening exact Machine reads', () => {
        const bundled = readAccountProviderDeclarations({ kind: 'account' }).find(row => row.definition.id === 'deepseek')!;
        const requirements = readAccountAgentProviderRequirements('agent:happier.agent.codex/codex', { kind: 'account' })!;
        const contributionKey = 'acme.provider/deepseek';
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            agentsById: { dynamic: { id: 'dynamic', identity: { pluginId: 'acme.agent', localId: 'dynamic' }, providerRequirements: requirements } },
            familiesById: {
            providers: { family: 'providers', entriesById: { [contributionKey]: {
                id: contributionKey, pluginId: 'acme.provider', provenance: 'external', sourceKind: 'path', definition: bundled.definition,
            } } },
        } });
        const context: ProviderDeclarationContext = { kind: 'account', projection };
        expect(readAccountProviderDeclarations(context).map(row => row.contributionKey)).toEqual(expect.arrayContaining([
            bundled.contributionKey, contributionKey,
        ]));
        expect(readProviderConnectionPickerKind({ kind: 'contribution', contributionKey }, context)).toBe('frontier');
        expect(readProviderConnectionPickerKind({ kind: 'contribution', contributionKey: bundled.contributionKey }, context)).toBe('frontier');
        expect(readProviderConnectionPickerKind({ kind: 'contribution', contributionKey: bundled.contributionKey }, { kind: 'machine', projection })).toBeUndefined();
        expect(readProviderConnectionPickerKind({ kind: 'contribution', contributionKey }, { kind: 'account' })).toBeUndefined();
        expect(readAccountAgentProviderDeclarations(context)).toEqual([
            { agentTargetKey: 'agent:acme.agent/dynamic', pluginId: 'acme.agent', requirements },
        ]);
        expect(readAccountAgentProviderRequirements('agent:acme.agent/dynamic', context)).toEqual(requirements);
    });

    it('reads only the addressed Provider declaration for kind and icon in a large Machine registry', () => {
        const definition = readAccountProviderDeclarations({ kind: 'account' }).find(row => row.definition.managedRuntime)!.definition;
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {
            providers: { family: 'providers', entriesById: Object.fromEntries(Array.from({ length: 1_000 }, (_, index) => {
                const id = `acme.provider-${index}/gateway`;
                return [id, { id, pluginId: `acme.provider-${index}`, provenance: 'external', sourceKind: 'path',
                    definition: { ...definition, id: 'gateway', icon: 'cloud-outline' } }];
            })) },
        } });
        let declarationsRead = 0;
        const entries = projection.familiesById.providers!.entriesById;
        for (const entry of Object.values(entries)) {
            const admittedDefinition = entry.definition;
            Object.defineProperty(entry, 'definition', { get: () => { declarationsRead++; return admittedDefinition; } });
        }
        const context: ProviderDeclarationContext = { kind: 'machine', projection };
        expect(readProviderConnectionPickerKind({ kind: 'contribution', contributionKey: 'acme.provider-999/gateway' }, context)).toBe(definition.kind);
        expect(readProviderContributionIcon('acme.provider-999/gateway', context)).toBe('cloud-outline');
        expect(readProviderContributionIcon('acme.missing/gateway', context)).toBeNull();
        // Two exact reads inspect two definitions; unrelated registry entries and a missing key inspect none.
        expect(declarationsRead).toBe(2);
    });

    it('keeps missing or invalid Agent targets unknown during anonymous catalog composition', () => {
        const contexts: ProviderDeclarationContext[] = [
            { kind: 'account' },
            { kind: 'machine', projection: null },
            { kind: 'machine', projection: undefined },
            { kind: 'machine', projection: PluginProjectionV2Schema.parse({ v: 2, generation: 1 }) },
        ];
        for (const context of contexts) for (const target of ['', ' ', 'not-a-target']) {
            expect(readAccountAgentProviderRequirements(target, context)).toBeNull();
            expect(resolveAccountAgentProviderRequirements(target, context)).toEqual({ kind: 'unknown' });
        }
    });

    it('keeps an addressed bundled Agent unknown before its Machine answers', () => {
        const agentTargetKey = 'agent:happier.agent.codex/codex';
        const requirements = readAccountAgentProviderRequirements(agentTargetKey, { kind: 'account' })!;
        const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, agentsById: {
            codex: { id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' }, providerRequirements: requirements },
        } });
        for (const unavailable of [null, undefined]) {
            expect(resolveAccountAgentProviderRequirements(agentTargetKey, { kind: 'machine', projection: unavailable })).toEqual({ kind: 'unknown' });
            expect(readAccountProviderDeclarations({ kind: 'machine', projection: unavailable })).toEqual([]);
        }
        expect(resolveAccountAgentProviderRequirements(agentTargetKey, { kind: 'machine', projection })).toEqual({ kind: 'known', requirements });
        expect(resolveAccountAgentProviderRequirements(agentTargetKey, { kind: 'machine', projection: null })).toEqual({ kind: 'unknown' });
        expect(resolveAccountAgentProviderRequirements(agentTargetKey, { kind: 'account' })).toEqual({ kind: 'known', requirements });
        expect(readAccountProviderDeclarations({ kind: 'account' }).length).toBeGreaterThan(0);
    });
    it('reads exact installed identities, including local-id collisions, and withdraws absent requirements', () => {
        const requirements = readAccountAgentProviderRequirements('agent:happier.agent.codex/codex', { kind: 'account' })!;
        const definition = readAccountProviderDeclarations({ kind: 'account' }).find(row => row.definition.managedRuntime)!.definition;
        const projection = PluginProjectionV2Schema.parse({
            ...PluginProjectionV2Schema.parse({ v: 2, generation: 9 }),
            agentsById: { installed: { id: 'installed', identity: { pluginId: 'acme.agent', localId: 'codex' }, providerRequirements: requirements } },
            familiesById: { providers: { family: 'providers' as const, entriesById: {
                'acme.gateway/managed': { id: 'acme.gateway/managed', pluginId: 'acme.gateway', provenance: 'external' as const,
                    sourceKind: 'path' as const, definition: { ...definition, id: 'managed', icon: 'cloud-outline' } },
            } } },
        });
        expect(readAccountAgentProviderRequirements('agent:acme.agent/codex', { kind: 'machine', projection: projection })).toEqual(requirements);
        expect(readAccountAgentProviderDeclarations({ kind: 'machine', projection })).toEqual([
            { agentTargetKey: 'agent:acme.agent/codex', pluginId: 'acme.agent', requirements },
        ]);
        expect(readAccountAgentProviderRequirements('agent:happier.agent.codex/codex', { kind: 'machine', projection: projection })).toBeNull();
        const declarations = readAccountProviderDeclarations({ kind: 'machine', projection: projection });
        expect(declarations.find(row => row.contributionKey === 'acme.gateway/managed')).toMatchObject({ provenance: 'external', definition: { id: 'managed' } });
        expect(readProviderConnectionPickerKind({ kind: 'contribution', contributionKey: 'acme.gateway/managed' }, { kind: 'machine', projection: projection })).toBe(definition.kind);
        expect(readProviderContributionIcon('acme.gateway/managed', { kind: 'machine', projection: projection })).toBe('cloud-outline');
        const withdrawn = PluginProjectionV2Schema.parse({ ...projection, agentsById: { installed: { id: 'installed', identity: { pluginId: 'acme.agent', localId: 'codex' } } } });
        expect(readAccountAgentProviderRequirements('agent:acme.agent/codex', { kind: 'machine', projection: withdrawn })).toBeNull();
        expect(readAccountAgentProviderDeclarations({ kind: 'machine', projection: withdrawn })).toEqual([]);
    });

    it('does not admit Team models when the exact Agent requirements are unknown', () => {
        const sections = buildSessionModelPickerSections({ declarationContext: { kind: 'account' },
            agentTargetKey: 'agent:acme.missing/agent', nativeModels: [], providerGroups: [],
            hiddenNativeModelKeys: new Set(), providerProjectionAuthoritative: true,
            teamCredentialResources: [TeamCredentialResourceCatalogEntryV1Schema.parse({ id: 'resource', teamId: 'team', displayName: teamCredentialDisplayNameFixture('Models'), resourceRevision: 1,
                readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
                directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
                connectedServiceSelections: [], sourcePresentation: { kind: 'provider', provider: {
                    identity: { pluginId: 'acme.gateway', localId: 'managed' }, definitionRevision: 1 } },
                providerModels: [{ descriptor: { id: 'image', name: 'Image', capabilities: { toolRoundTrips: 'unsupported' } },
                    selection: { kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'resource', expectedResourceRevision: 1,
                        deliveryMode: 'brokered', agentTargetKey: 'agent:acme.missing/agent', modelId: 'image' },
                    application: { agentTargetKey: 'agent:acme.missing/agent', implementationIdentity: { pluginId: 'acme.gateway', localId: 'managed' },
                        endpointTemplateId: 'responses', protocol: 'openai-responses' }, sourceRevision: '1', availability: 'available' }],
            })],
        });
        expect(sections.flatMap(section => section.options)).toEqual([]);
    });

    it('keeps recovery inert when a retained Team selection has unknown Agent requirements', () => {
        const agentTargetKey = 'agent:acme.missing/agent';
        const resource = TeamCredentialResourceCatalogEntryV1Schema.parse({
            id: 'resource', teamId: 'team', displayName: teamCredentialDisplayNameFixture('Models'), resourceRevision: 1,
            readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', providerModels: [],
            sourcePresentation: { kind: 'provider', provider: {
                identity: { pluginId: 'acme.gateway', localId: 'managed' }, definitionRevision: 1 } },
        });
        const sections = buildSessionModelPickerSections({ declarationContext: { kind: 'account' },
            agentTargetKey, nativeModels: [], providerGroups: [], hiddenNativeModelKeys: new Set(),
            providerProjectionAuthoritative: true, teamCredentialResources: [resource],
            selectedTeamCredentialModel: { kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'resource',
                expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey, modelId: 'retained' },
            onRecoverTeamCredentialResource: () => {},
        });
        expect(sections[0]?.options[0]).toMatchObject({ disabled: true });
        expect(sections[0]?.options[0]?.onActivate).toBeUndefined();
    });
});
