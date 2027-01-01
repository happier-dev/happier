import { describe, expect, it, vi } from 'vitest';


vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({
        translate: (key: string) => `t:${key}`,
    });
});

import { resolveExecutionRunLauncherBackendChoices, resolveInitialExecutionRunBackendTargetKey } from './resolveExecutionRunLauncherBackendChoices';
import { AcpCatalogRecordV1Schema, type AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { readBundledAgentPresentation } from '@happier-dev/agents/presentation';
import { readReviewLauncherReviewerReason } from './reviewLauncherReviewerPresentation';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';

const record = AcpCatalogRecordV1Schema.parse({
    v: 1,
    definitions: [
        {
            id: 'review-bot',
            name: 'review-bot',
            title: 'Review Bot',
            launch: { kind: 'command' as const, command: 'acp', args: [] },
            env: {},
            capabilities: {
                supportsLoadSession: false as const,
                supportsModes: 'unknown' as const,
                supportsModels: 'unknown' as const,
                supportsConfigOptions: 'unknown' as const,
                promptImageSupport: 'unknown' as const,
            },
            createdAt: 1,
            updatedAt: 1,
        },
    ],
});
const acpCatalogSnapshot: AcpCatalogSnapshotV1 = {
    status: 'ready', revision: 4, record,
};

describe('resolveExecutionRunLauncherBackendChoices', () => {
    it('keeps the built-in Codex and its same-named configured Agent on their own inventory entries', () => {
        const configured = 'agent:happier.agent.custom-acp/custom-acp:definition:codex';
        const bundled = 'agent:happier.agent.codex/codex';
        const choices = resolveExecutionRunLauncherBackendChoices({
            enabledAgentIds: ['codex'], intent: 'delegate',
            acpCatalogSnapshot: { ...acpCatalogSnapshot, record: AcpCatalogRecordV1Schema.parse({
                ...record, definitions: [{ ...record.definitions[0], id: 'codex', name: 'codex', title: 'Local Codex' }],
            }) },
            executionRunsBackends: { codex: { available: true, intents: ['delegate'] },
                [configured]: { available: false, intents: ['delegate'] } },
        });
        expect(choices.map(({ targetKey, disabled }) => ({ targetKey, disabled }))).toEqual(expect.arrayContaining([
            { targetKey: bundled, disabled: false }, { targetKey: configured, disabled: true },
        ]));
        expect(choices).toHaveLength(2);
    });

    it('projects declared engine runners without standalone reviewer readiness', () => {
        const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
        const choices = resolveExecutionRunLauncherBackendChoices({ enabledAgentIds: ['codex'], intent: 'review', executionRunsBackends: {},
            reviewEngines: [
                { engineId: 'deepsec', value: 'agent:happier.review.deepsec/deepsec', label: 'DeepSec', enabled: true,
                    capabilities: { structuredNarration: false }, runnerAgents: [{ agentTarget, providerProtocols: ['openai-responses'] }] },
                { engineId: 'codex', value: 'agent:happier.agent.codex/codex', label: 'Codex', enabled: false,
                    readiness: 'needsSignIn', capabilities: { structuredNarration: false } },
            ] });
        expect(choices[0]).toMatchObject({ reviewRunnerChoices: [{ agentTarget, providerProtocols: ['openai-responses'],
            choice: { backendTarget: agentTarget, title: 'Codex', disabled: false,
                agentCatalogEntry: { identity: agentTarget.identity, connectedAccounts: expect.arrayContaining([
                    expect.objectContaining({ purpose: 'primary' }),
                ]) } } }] });
        expect(choices[1]?.disabled).toBe(true);
    });
    it('leaves out a custom Agent the person switched off while the start wakes a computer nobody has read', () => {
        const review = 'agent:happier.agent.custom-acp/custom-acp:definition:review-bot';
        const read = (backendEnabledByTargetKey: Record<string, boolean>) => resolveExecutionRunLauncherBackendChoices({
            enabledAgentIds: ['claude'], intent: 'delegate', executionRunsBackends: null, startsUnreadMachine: true, acpCatalogSnapshot,
            backendEnabledByTargetKey }).filter(choice => !choice.disabled).map(choice => choice.targetKey);
        expect(read({})).toContain(review);
        expect(read({ [review]: false })).toEqual(['agent:happier.agent.claude/claude']);
    });
    it('projects exact ready and unavailable engines from the daemon Review Action without reading UI eligibility', () => {
        const targetKey = 'agent:acme.review/reviewer';
        const configured = 'agent:happier.agent.custom-acp/custom-acp:definition:review-bot';
        const items = [{ engineId: 'acme.review/reviewer', value: targetKey, backendId: 'acme.review/reviewer',
            label: 'Acme Reviewer', enabled: false, available: false, readiness: 'needsSignIn' as const,
            unavailableCode: 'needsSignIn', capabilities: { structuredNarration: false } },
        { engineId: configured, value: configured, backendId: 'review-bot', label: 'Exact ACP reviewer',
            enabled: true, available: true, readiness: 'ready' as const, capabilities: { structuredNarration: false } }];
        const launcher = { enabledAgentIds: ['claude'], intent: 'review', executionRunsBackends: {
            claude: { available: true, intents: ['review'] }, [targetKey]: { available: true, intents: ['delegate'] },
        } };
        expect(resolveExecutionRunLauncherBackendChoices(launcher)).toEqual([]);
        const choices = resolveExecutionRunLauncherBackendChoices({ ...launcher, reviewEngines: items });
        expect(choices).toEqual([
            expect.objectContaining({ targetKey, reviewEngineId: items[0]!.engineId,
                title: 'Acme Reviewer', disabled: true, reviewInventoryItem: items[0] }),
            expect.objectContaining({ targetKey: configured, backendId: 'review-bot', agentId: 'custom-acp',
                title: 'Exact ACP reviewer', disabled: false, reviewInventoryItem: items[1] }),
        ]);
        expect(resolveInitialExecutionRunBackendTargetKey(choices[0]!.backendTarget, choices)).toBeNull();
    });

    it('keeps a qualified configured delegate target executable and definition-qualified in the Action key', () => {
        const targetKey = 'agent:happier.agent.custom-acp/custom-acp:definition:review-bot';
        const choices = resolveExecutionRunLauncherBackendChoices({ enabledAgentIds: [], intent: 'delegate', acpCatalogSnapshot,
            executionRunsBackends: { [targetKey]: { available: true, intents: ['delegate'] } } });
        expect(choices).toEqual([expect.objectContaining({ backendId: 'review-bot', agentId: 'custom-acp',
            targetKey, disabled: false })]);
    });
    it.each([
        { where: 'comes along with the start', bringsOwnAgents: true, own: { disabled: false } },
        { where: 'cannot run there', bringsOwnAgents: false, own: { disabled: true, unavailableReason: 't:machineAgents.cantRunOnThisMachine' } },
    ])('offers or explains an own Agent the computer does not list when it $where', ({ bringsOwnAgents, own }) => {
        const choices = resolveExecutionRunLauncherBackendChoices({ enabledAgentIds: ['claude', 'codex'], intent: 'delegate', acpCatalogSnapshot,
            bringsOwnAgents, executionRunsBackends: { claude: { available: true, intents: ['delegate'] }, codex: { available: false, intents: ['delegate'] } } });
        expect(choices.find(choice => choice.backendId === 'review-bot')).toMatchObject(own);
        // An Agent of the computer itself never comes along.
        expect(choices.find(choice => choice.backendId === 'codex')).toMatchObject({ disabled: true, unavailableReason: 't:machineAgents.cantRunOnThisMachine' });
        expect(choices.find(choice => choice.backendId === 'claude')).not.toHaveProperty('unavailableReason');
    });
    it('resolves configured launch choices from the ready Account row after Settings root removal', () => {
        const choices = resolveExecutionRunLauncherBackendChoices({
            enabledAgentIds: ['claude'],
            executionRunsBackends: { 'review-bot': { available: true, intents: ['delegate'] } },
            acpCatalogSnapshot,
            intent: 'delegate',
        });
        expect(choices).toContainEqual(expect.objectContaining({
            backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'review-bot' },
            title: 'Review Bot', disabled: false,
        }));
    });

    it('keeps native delegate choices independent of an incomplete configured catalog', () => {
        const choices = resolveExecutionRunLauncherBackendChoices({
            enabledAgentIds: ['claude'],
            executionRunsBackends: { claude: { available: true, intents: ['delegate'] } },
            acpCatalogSnapshot: { status: 'partial', reason: 'incomplete-inventory', record: { v: 1, definitions: [] }, diagnostics: [] },
            intent: 'delegate',
        });
        expect(choices).toEqual([expect.objectContaining({ backendId: 'claude', disabled: false })]);
    });

    it('prefers the configured ACP backend entry when discovered backend ids collide with configured ACP ids', () => {
        const choices = resolveExecutionRunLauncherBackendChoices({
            enabledAgentIds: ['claude'],
            executionRunsBackends: {
                claude: { available: true, intents: ['delegate'] },
                'review-bot': { available: true, intents: ['delegate'] },
            },
            acpCatalogSnapshot,
            intent: 'delegate',
        });

        expect(choices.filter((choice) => choice.title === 'Review Bot')).toEqual([
            expect.objectContaining({
                backendTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'review-bot' },
                targetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:review-bot',
                backendId: 'review-bot',
                title: 'Review Bot',
                disabled: false,
            }),
        ]);
    });

    it('uses the resolved backend catalog title for built-in launcher choices instead of the raw backend id', () => {
        const choices = resolveExecutionRunLauncherBackendChoices({
            enabledAgentIds: ['claude'],
            executionRunsBackends: {
                claude: { available: true, intents: ['delegate'] },
            },
            acpCatalogSnapshot,
            intent: 'delegate',
        });

        expect(choices).toContainEqual(expect.objectContaining({
            backendTarget: {
                kind: 'agent',
                identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            },
            targetKey: 'agent:happier.agent.claude/claude',
            backendId: 'claude',
            title: readBundledAgentPresentation('claude')!.name,
            disabled: false,
        }));
    });

    it('uses merged daemon projection titles for plugin backend choices when available', () => {
        const choices = resolveExecutionRunLauncherBackendChoices({
            enabledAgentIds: ['claude'],
            executionRunsBackends: {
                claude: { available: true, intents: ['delegate'] },
                'acme.plugin.backend1': { available: true, intents: ['delegate'] },
            },
            acpCatalogSnapshot,
            intent: 'delegate',
            mergedBackendProjectionById: {
                'acme.plugin.backend1': {
                    backendId: 'acme.plugin.backend1',
                    agentId: 'acme.plugin.provider1',
                    title: 'Acme Plugin Backend',
                    subtitle: 'acme.plugin.backend1',
                    catalogAgentId: null,
                    iconAgentId: null,
                },
            },
            mergedProviderProjectionById: {
                'acme.plugin.provider1': {
                    agentId: 'acme.plugin.provider1',
                    qualifiedId: 'acme.plugin.provider1',
                    identity: { pluginId: 'acme.plugin', localId: 'provider1' },
                    title: 'Acme Plugin Provider',
                    subtitle: 'acme.plugin.provider1',
                    channel: 'plugin',
                    isBuiltIn: false,
                    iconAgentId: null,
                },
            },
        });

        expect(choices).toContainEqual(expect.objectContaining({
            backendTarget: {
                kind: 'agent',
                identity: { pluginId: 'acme.plugin', localId: 'provider1' },
            },
            targetKey: 'agent:acme.plugin/provider1',
            backendId: 'acme.plugin.backend1',
            title: 'Acme Plugin Backend',
            disabled: false,
        }));
    });

    it('keeps a scope-refused engine visible with the inventory reason and no setup action', () => {
        const choices = resolveExecutionRunLauncherBackendChoices({ enabledAgentIds: [], intent: 'review', executionRunsBackends: {},
            reviewEngines: [{ engineId: 'clawpatch', label: 'clawpatch', enabled: false, available: false,
                readiness: 'ready', unavailableCode: 'review_scope_unsupported', reviewScopes: ['repository'],
                capabilities: { structuredNarration: false } }] });
        expect(choices[0]).toMatchObject({ disabled: true, unavailableReason: expect.any(String) });
        expect(choices[0]?.setup).toBeUndefined();
    });

    it('shows the reason carried by inventory when Machine readiness is unavailable', () => {
        const choices = resolveExecutionRunLauncherBackendChoices({ enabledAgentIds: [], intent: 'review', executionRunsBackends: {},
            reviewEngines: [{ engineId: 'codex', label: 'Codex', enabled: false, available: false, readiness: 'unknown',
                unavailableCode: 'unknown', capabilities: { structuredNarration: false } }] });
        expect(choices[0]).toMatchObject({ disabled: true, unavailableReason: expect.any(String) });
    });

    it('keeps a reviewer switched off by the Full guest out of fresh picks', () => {
        const codex = 'agent:happier.agent.codex/codex';
        const claude = 'agent:happier.agent.claude/claude';
        const capabilities = { structuredNarration: false };
        const choices = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: ['claude'],
            executionRunsBackends: null, bringsOwnAgents: true, backendEnabledByTargetKey: { [codex]: false }, reviewEngines: [
                { engineId: 'codex', value: codex, label: 'Codex', enabled: true, capabilities },
                { engineId: 'claude', value: claude, label: 'Claude', enabled: true, capabilities },
            ] });
        expect(choices).toEqual([
            expect.objectContaining({ targetKey: codex, disabled: true, searchOnly: true }),
            expect.objectContaining({ targetKey: claude, disabled: false }),
        ]);
        expect(resolveInitialExecutionRunBackendTargetKey(choices[0]!.backendTarget, choices)).toBeNull();
    });

    describe('Machine facts', () => {
        const machineAgent = (overrides: Partial<MachineAgent>): MachineAgent => ({
            agentId: 'claude', title: 'Claude', state: 'ready', installed: true, version: '1.0.0', latestVersion: null, update: null,
            signIn: { status: 'unknown', via: null, nativeLogin: 'terminal', connectedServices: [] },
            platform: { supported: true },
            install: { available: true, mode: 'vendor_recipe', sizeBytes: null, guideUrl: null, requiresVendorConsent: false },
            dependencies: [], job: null, stale: false, ...overrides,
        });

        it('shows missing Machine sign-in only when a Review would use it and discovery supplied no readiness', () => {
            const capabilities = { structuredNarration: false };
            const choices = resolveExecutionRunLauncherBackendChoices({ intent: 'review', enabledAgentIds: [], executionRunsBackends: null,
                reviewEngines: [{ engineId: 'claude', label: 'Claude', enabled: true, capabilities }],
                machineAgents: [machineAgent({ state: 'needsSignIn', signIn: { status: 'signedOut', via: null,
                    nativeLogin: 'terminal', connectedServices: [] } })],
            });
            const choice = choices[0]!;
            const reviewer = { kind: 'engine' as const, engineId: 'claude' };
            expect(readReviewLauncherReviewerReason(reviewer, choice)).toBe('t:machineAgents.needsSignIn');
            expect(readReviewLauncherReviewerReason({ ...reviewer, modelSelection: {
                agentTargetKey: choice.targetKey,
                providerConnectionId: ProviderConnectionIdSchema.parse('6a37defb-c9fd-46bd-8b59-5a341cf630a9'),
                modelId: 'claude-sonnet',
            } }, choice)).toBeUndefined();
        });

        it('reads not-ready Agents by the shared picker rule: placed and opening setup, never a fresh choice', () => {
            const capabilities = { structuredNarration: true };
            const reviewEngines = [{ engineId: 'claude', label: 'Claude', enabled: true, readiness: 'ready' as const, capabilities },
                { engineId: 'codex', label: 'Codex', enabled: false, readiness: 'needsSignIn' as const, unavailableCode: 'needsSignIn', capabilities },
                { engineId: 'opencode', label: 'OpenCode', enabled: false, readiness: 'notInstalled' as const, unavailableCode: 'notInstalled', capabilities }];
            const choices = resolveExecutionRunLauncherBackendChoices({
                enabledAgentIds: [], intent: 'review', executionRunsBackends: null, reviewEngines,
                machineAgents: [
                    machineAgent({ agentId: 'claude' }),
                    machineAgent({ agentId: 'codex', state: 'needsSignIn', signIn: { status: 'signedOut', via: null, nativeLogin: 'terminal', connectedServices: [] } }),
                    machineAgent({ agentId: 'opencode', state: 'notInstalled', installed: false, version: null }),
                ],
            });
            // Readiness is decided by inventory; the shared picker supplies setup presentation.
            expect(choices.map((choice) => [choice.backendId, choice.disabled, choice.setup?.placement.group ?? null,
                choice.setup?.placement.marker ?? null])).toEqual([
                ['claude', false, null, null],
                ['codex', true, 'onMachine', 'needsSignIn'],
                ['opencode', true, 'notOnMachine', 'download'],
            ]);
            // Never a fresh choice: the parent's not-ready Agent is not preselected.
            expect(resolveInitialExecutionRunBackendTargetKey(choices.find((choice) => choice.backendId === 'codex')!.backendTarget, choices)).toBeNull();
        });
    });
});
