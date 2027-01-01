import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import type { PluginProjectionEntry } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import {
    EMPTY_PLUGIN_UI_PROJECTION,
    type PluginUiProjectionModel,
} from '@/sync/domains/plugins/ui/projection';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import { normalizeInputHintsText } from '@happier-dev/protocol/inputs/inputFields';
import { ingestPluginManifestV2 } from '@happier-dev/protocol/plugins/manifest';
import { EMAIL_SETUP_INPUT_SCHEMA } from '../../../../../../packages/plugins/channel-email/src/config';
import { EMAIL_CHANNEL_ACTION_IDS } from '../../../../../../packages/plugins/channel-email/src/constants';

import type { PluginLocalizedStringV2} from '@happier-dev/protocol/plugins/contributions/public-types';
import type { PluginProjectedActionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import type {
    PluginUiTargetedContributionOperationV1,
    PluginUiTargetedContributionsV1,
} from '@happier-dev/protocol/plugins/ui';
import { PluginUiSelectActionInputResultV1Schema } from '@happier-dev/protocol/plugins/ui';

import {
    createPluginActionInputSelectionHostApiHandler,
} from './pluginActionInputSelectionHostApi';

const emittedEmailManifest = readIndexedBundledDeclarationManifest(new URL('../../../../../../apps/cli/assets/bundled-plugin-manifests/channel-email.json', import.meta.url));

// Only the daemon RPC boundary is substituted; schema reading and form admission remain real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc');
    const { QualifiedConnectedAccountRefJsonSchema } = await import('@happier-dev/protocol/connect/qualified-connected-account-persistence');
    return {
        machineRpcWithServerScope: async (request: Readonly<{
            method: string;
            payload: Readonly<{ qualifiedActionId: string; expectedOccurrenceId: string }>;
        }>) => request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ
            && request.payload.qualifiedActionId === 'acme.setup/email/setup-v1'
            ? { ok: true, inputSchema: EMAIL_SETUP_INPUT_SCHEMA.jsonSchema }
            : request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE
                && request.payload.qualifiedActionId === 'acme.setup/email/setup-v1'
                ? { ok: true, options: [{ label: 'Mailbox', value: {
                    service: { pluginId: 'acme.setup', localId: 'mailbox' }, accountId: 'mailbox-1',
                } }] }
            : request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ
            && request.payload.qualifiedActionId === 'acme.setup/connection/prepare-v1'
            && request.payload.expectedOccurrenceId === 'setup-generation-a'
            ? { ok: true, inputSchema: {
                type: 'object',
                properties: { repository: { type: 'string' }, credentialRef: QualifiedConnectedAccountRefJsonSchema },
                required: ['repository'],
                additionalProperties: false,
            } }
            : request.method === RPC_METHODS.DAEMON_PLUGIN_ACTION_FORM_CONNECTED_ACCOUNT_OPTIONS_RESOLVE
                && request.payload.qualifiedActionId === 'acme.setup/connection/prepare-v1'
                && request.payload.expectedOccurrenceId === 'setup-generation-a'
                ? { ok: true, options: [{ label: 'Mailbox', value: {
                    service: { pluginId: 'acme.setup', localId: 'mailbox' }, accountId: 'mailbox-1',
                } }] }
            : { ok: false, code: 'plugin_action_schemas_unavailable' },
    };
});

const accountLifetime = Object.freeze({
    scope: Object.freeze({ serverId: 'server-a', accountId: 'account-a' }),
    isCurrent: () => true,
    onRetire: () => Object.freeze({ dispose() {} }),
});

const operation: PluginUiTargetedContributionOperationV1 = {
    point: { pointId: 'connection', protocol: { id: 'provider', version: 1 } },
    contributor: {
        pluginId: 'acme.setup',
        contributionId: 'provider',
        occurrenceId: 'setup-generation-a',
        sourceCustody: { kind: 'development', registeredRootId: 'setup-root' },
    },
    role: 'setup',
    action: { pluginId: 'acme.setup', localId: 'connection/prepare-v1' },
};

const serverStartDraft = {
    executionTarget: { serverId: 'server-a', machineId: 'machine-a' },
    directory: { kind: 'path', path: '/workspace' },
    agentTarget: {
        kind: 'agent' as const,
        identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
    },
} satisfies SessionServerStartSpawnDraftV1;

function targetedContributions(): PluginUiTargetedContributionsV1 {
    return {
        target: {
            pluginId: 'acme.caller',
            occurrenceId: 'caller-generation-a',
            sourceCustody: { kind: 'development', registeredRootId: 'caller-root' },
        },
        points: [{
            pointId: 'connection',
            protocols: [{
                protocol: { id: 'provider', version: 1 },
                contributions: [{
                    contributor: operation.contributor,
                    protocol: { id: 'provider', version: 1 },
                    operations: [operation],
                    surfaces: [],
                }],
            }],
        }],
    };
}

function projection(): Readonly<Record<string, PluginProjectionEntry>> {
    return {
        'acme.setup': {
            pluginId: 'acme.setup',
            immutableGenerationId: 'setup-generation-a',
            title: 'Setup',
            description: null,
            version: '1.0.0',
            enabled: true,
            generation: 7,
            generationLabel: '7',
            status: null,
            provenance: null,
            diagnostics: [],
            actions: [{
                id: 'connection/prepare-v1',
                occurrenceId: 'setup-generation-a',
                title: 'Prepare connection',
                description: null,
                icon: null,
                scopes: ['settings'],
                surfaces: ['plugin'],
                placementBindings: [],
                inputHints: {
                    fields: [{ path: 'repository', title: 'Repository', widget: 'text', required: true }],
                },
                slash: null,
                priority: null,
                dangerLevel: 'safe',
                confirmation: null,
                available: true,
            }],
            resources: [],
            editableSettingsGroups: [],
        },
    };
}

/**
 * The exact raw V2 declaration for the admitted operation's Action, declaring a
 * client execution realm whose executable registration has not committed here.
 */
function clientProjectedAction(): PluginProjectedActionV2 {
    return {
        id: operation.action.localId,
        pluginId: operation.action.pluginId,
        occurrenceId: operation.contributor.occurrenceId,
        title: 'Prepare connection',
        scopes: ['settings'],
        surfaces: ['plugin'],
        execution: {
            target: 'client',
            client: {
                artifactId: 'client-main',
                exportName: 'activate',
            },
            platforms: ['web', 'ios', 'android'],
        },
        placementBindings: [],
        priority: 0,
        dangerLevel: 'safe',
        available: true,
    };
}

function request() {
    return {
        version: 1 as const,
        requestId: 'request-1',
        surface: {
            pluginId: 'acme.caller',
            contributionId: 'settings',
            surfaceId: 'surface-1',
            placement: 'appSurface' as const,
            platform: 'web' as const,
            channel: 'internal' as const,
            resourceScope: [],
            diagnostics: [],
        },
        method: 'selectActionInput' as const,
        payload: {
            operation,
            draft: { repository: 'happier-dev/happier' },
        },
    };
}

describe('plugin Action input selection Host API producer', () => {
    it('forwards a Connected Account options refusal through the targeted Host API', async () => {
        const projected = projection();
        const plugin = projected['acme.setup']!;
        const inputHints = { fields: [...plugin.actions[0]!.inputHints!.fields,
            { path: 'credentialRef', title: 'Account', widget: 'select' as const, connectedAccountOptions: true as const }] };
        let result = DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema.parse({ ok: true, options: [] });
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: { ...projected, 'acme.setup': { ...plugin, actions: plugin.actions.map(action => ({ ...action, inputHints })) } },
            targetedContributions: targetedContributions(),
            host: { machineId: 'machine-a', serverId: 'server-a', targetPluginId: 'acme.caller', accountLifetime },
            isCurrent: () => true,
            resolveConnectedAccountOptions: async () => ({ supported: true, result }),
            present: ({ form }) => form.cancel(),
        });
        await expect(handler(request())).resolves.toEqual({ kind: 'cancelled' });
        result = DaemonPluginActionFormConnectedAccountOptionsResolveResponseSchema.parse({ ok: false, code: 'credential_scope_denied' });
        await expect(handler(request())).resolves.toMatchObject({ code: 'credential_scope_denied', diagnostics: ['credential_scope_denied'] });
    });

    it.each([
        { name: 'goes on with the setup once the missing account is connected', connected: true, presented: 2, outcome: 'submitted' },
        { name: 'ends the setup when connecting is given up', connected: false, presented: 1, outcome: 'cancelled' },
    ])('$name', async ({ connected, presented, outcome }) => {
        const service = { pluginId: 'acme.setup', localId: 'mailbox' };
        const account = { service, accountId: 'mailbox-1' };
        const projected = projection();
        const plugin = projected['acme.setup']!;
        const inputHints = { fields: [...plugin.actions[0]!.inputHints!.fields,
            { path: 'credentialRef', title: 'Account', widget: 'select' as const, connectedAccountOptions: true as const, required: true }] };
        let accounts: readonly (typeof account)[] = [];
        let forms = 0;
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: { ...projected, 'acme.setup': { ...plugin, actions: plugin.actions.map(action => ({ ...action, inputHints })) } },
            targetedContributions: targetedContributions(),
            host: { machineId: 'machine-a', serverId: 'server-a', targetPluginId: 'acme.caller', accountLifetime },
            isCurrent: () => true,
            resolveConnectedAccountOptions: async () => ({ supported: true, result: {
                ok: true, service, options: accounts.map(value => ({ value, label: 'Mailbox' })) } }),
            present: ({ form, onConnectAccount }) => {
                forms += 1;
                if (accounts.length > 0) { void form.submit(); return; }
                form.cancel();
                if (connected) accounts = [account];
                onConnectAccount?.(Promise.resolve(connected ? { kind: 'connected', account } : { kind: 'dismissed' }));
            },
        });
        await expect(handler(request())).resolves.toMatchObject({ kind: outcome,
            ...(connected ? { input: { repository: 'happier-dev/happier' }, connectedAccount: { kind: 'selected', ref: account } } : {}) });
        expect(forms).toBe(presented);
    });

    it.each(['development', 'managed'] as const)('initializes the published Email setup and reopens an explicit false draft for a %s contributor', async (custodyKind) => {
        const selectedOperation: PluginUiTargetedContributionOperationV1 = {
            ...operation,
            action: { pluginId: 'acme.setup', localId: 'email/setup-v1' },
            contributor: {
                ...operation.contributor,
                sourceCustody: custodyKind === 'development'
                    ? { kind: 'development', registeredRootId: 'setup-root' }
                    : { kind: 'managed', immutableGenerationId: 'setup-generation-a', installSource: 'archive' },
            },
        };
        const initialTargeted = targetedContributions();
        const targeted: PluginUiTargetedContributionsV1 = {
            ...initialTargeted,
            points: [{ ...initialTargeted.points[0]!, protocols: [{
                ...initialTargeted.points[0]!.protocols[0]!,
                contributions: [{
                    ...initialTargeted.points[0]!.protocols[0]!.contributions[0]!,
                    contributor: selectedOperation.contributor, operations: [selectedOperation],
                }],
            }] }],
        };
        const projected = projection();
        const plugin = projected['acme.setup']!;
        // The daemon discovers this published declaration, not the authored
        // setupHints module. Keep that producer seam in the real form path.
        const admittedManifest = ingestPluginManifestV2(emittedEmailManifest);
        if (!admittedManifest.ok) throw new Error(JSON.stringify(admittedManifest.diagnostics));
        const setupAction = admittedManifest.manifest.contributes.actions?.find(action => action.id === EMAIL_CHANNEL_ACTION_IDS.setup);
        if (!setupAction?.inputHints) throw new Error('Expected the published setup Action.');
        const hints = normalizeInputHintsText<PluginLocalizedStringV2>(setupAction.inputHints, value => typeof value === 'string' ? value : value.fallback);
        const account = { service: { pluginId: 'acme.setup', localId: 'mailbox' }, accountId: 'mailbox-1' };
        const draft = {
            mailbox: 'wilson@test.local',
            trustStrategy: { kind: 'authenticationResults', authservId: 'mx.seed1.test.local' },
            allowedDomains: ['test.local'], quotedHistory: 'stripKnown', stripSignatures: false, bodyFormat: 'markdown',
        };
        const present = vi.fn(({ form }: Parameters<NonNullable<Parameters<typeof createPluginActionInputSelectionHostApiHandler>[0]['present']>>[0]) => {
            expect(form.getInput()).toEqual(present.mock.calls.length === 1
                ? { stripSignatures: true, credentialRef: account } : { ...draft, credentialRef: account });
            form.replaceInput({ ...draft, credentialRef: account });
            void form.submit();
        });
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: { ...projected, 'acme.setup': { ...plugin, actions: [{
                ...plugin.actions[0]!, id: selectedOperation.action.localId, inputHints: hints,
            }] } },
            targetedContributions: targeted,
            host: { machineId: 'machine-a', serverId: 'server-a', targetPluginId: 'acme.caller', accountLifetime },
            isCurrent: () => true,
            present,
        });
        const firstSelection = await handler({ ...request(), payload: { operation: selectedOperation } });
        expect(firstSelection).toMatchObject({ kind: 'submitted', input: draft });
        const selected = PluginUiSelectActionInputResultV1Schema.parse(firstSelection);
        if (selected.kind !== 'submitted') throw new Error('Expected the initial setup selection.');
        await expect(handler({ ...request(), payload: { operation: selectedOperation, draft: selected.input } })).resolves.toMatchObject({
            kind: 'submitted', input: draft,
            connectedAccount: { kind: 'selected', fieldPath: 'credentialRef', ref: account },
        });
        expect(present).toHaveBeenCalledTimes(2);
        await expect(handler({ ...request(), payload: { operation: selectedOperation,
            draft: { ...draft, trustStrategy: { kind: 'unsupported', authservId: 'mx.seed1.test.local' } } } })).resolves.toEqual({
            code: 'invalid_payload', diagnostics: ['invalid_draft'],
        });
        // A complete draft that already names one of the person's offered accounts settles as the form would,
        // without presenting it (owner ruling, AGENT-ACTIONS-UI-1107 account carriage).
        await expect(handler({ ...request(), payload: { operation: selectedOperation, draft: { ...draft, credentialRef: account } } }))
            .resolves.toMatchObject({ kind: 'submitted', input: draft,
                connectedAccount: { kind: 'selected', fieldPath: 'credentialRef', ref: account } });
        expect(present).toHaveBeenCalledTimes(2);
    });

    it('presents a targeted provider setup form through real schema and Connected Account RPC adapters', async () => {
        const projected = projection();
        const plugin = projected['acme.setup']!;
        const pluginProjectionById = { ...projected, 'acme.setup': { ...plugin, actions: plugin.actions.map(action => ({
            ...action, inputHints: { fields: [...action.inputHints!.fields, {
                path: 'credentialRef', title: 'Account', widget: 'select' as const, connectedAccountOptions: true as const, required: true,
            }] },
        })) } };
        const account = { service: { pluginId: 'acme.setup', localId: 'mailbox' }, accountId: 'mailbox-1' };
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById, targetedContributions: targetedContributions(),
            host: { machineId: 'machine-a', serverId: 'server-a', targetPluginId: 'acme.caller', accountLifetime },
            isCurrent: () => true,
            present: ({ form }) => {
                form.replaceInput({ repository: 'happier-dev/happier', credentialRef: account });
                void form.submit();
            },
        });
        await expect(handler(request())).resolves.toMatchObject({
            kind: 'submitted', action: operation.action, input: { repository: 'happier-dev/happier' },
            connectedAccount: { kind: 'selected', fieldPath: 'credentialRef', ref: account },
            presentation: { connectedAccountLabel: 'Mailbox' },
        });
    });

    it('presents the incumbent form and returns normalized input without invocation', async () => {
        const present = vi.fn(({ form }) => {
            void form.submit();
        });
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: projection(),
            targetedContributions: targetedContributions(),
            host: {
                machineId: 'machine-a',
                serverId: 'server-a',
                targetPluginId: 'acme.caller',
                accountLifetime,
            },
            isCurrent: () => true,
            present,
        });

        await expect(handler(request())).resolves.toEqual({
            kind: 'submitted',
            action: { pluginId: 'acme.setup', localId: 'connection/prepare-v1' },
            input: { repository: 'happier-dev/happier' },
            selection: {
                target: {
                    pluginId: targetedContributions().target.pluginId,
                    sourceCustody: targetedContributions().target.sourceCustody,
                },
                point: operation.point,
                contributor: {
                    pluginId: operation.contributor.pluginId,
                    contributionId: operation.contributor.contributionId,
                    sourceCustody: operation.contributor.sourceCustody,
                },
            },
            connectedAccount: { kind: 'none' },
            presentation: { connectedAccountLabel: null, machineDisplayName: null },
        });
        expect(present).toHaveBeenCalledOnce();
    });

    it('resolves localized Action form presentation from the mounted projection', async () => {
        await preloadTranslations('es');
        setPreferredLanguageFromSettings('es');
        try {
            const projected = projection();
            const setup = projected['acme.setup']!;
            const sourceAction = setup.actions[0]!;
            const localizedProjection = Object.freeze({
                ...projected,
                'acme.setup': Object.freeze({
                    ...setup,
                    actions: [Object.freeze({
                        ...sourceAction,
                        localizedPresentation: Object.freeze({
                            title: { key: 'actions.prepare.title', fallback: 'Prepare connection' },
                            description: { key: 'actions.prepare.description', fallback: 'Prepare the connection.' },
                            inputHints: {
                                title: { key: 'actions.prepare.form.title', fallback: 'Prepare connection' },
                                fields: [{
                                    path: 'repository',
                                    title: { key: 'actions.prepare.form.repository', fallback: 'Repository' },
                                    widget: 'text' as const,
                                    required: true,
                                }],
                            },
                        }),
                    })],
                }),
            });
            const pluginUiProjection: PluginUiProjectionModel = Object.freeze({
                ...EMPTY_PLUGIN_UI_PROJECTION,
                translationsByPluginId: Object.freeze({
                    'acme.setup': Object.freeze({
                        id: 'translations:acme.setup',
                        pluginId: 'acme.setup',
                        contributionKind: 'translations' as const,
                        locales: ['en', 'es'],
                        bundles: Object.freeze({
                            en: Object.freeze({}),
                            es: Object.freeze({
                                'actions.prepare.title': 'Preparar conexión',
                                'actions.prepare.description': 'Prepara la conexión.',
                                'actions.prepare.form.title': 'Preparar conexión',
                                'actions.prepare.form.repository': 'Repositorio',
                            }),
                        }),
                    }),
                }),
            });
            const handlerInput = {
                pluginProjectionById: localizedProjection,
                // The mounted host already owns this exact normalized projection;
                // this test proves selection does not discard its Action presentation.
                pluginUiProjection,
                targetedContributions: targetedContributions(),
                host: {
                    machineId: 'machine-a',
                    serverId: 'server-a',
                    targetPluginId: 'acme.caller',
                    accountLifetime,
                },
                isCurrent: () => true,
                present: ({ form }: { form: { presentation: unknown; submit: () => Promise<unknown> } }) => {
                    expect(form.presentation).toEqual({
                        title: 'Preparar conexión',
                        description: 'Prepara la conexión.',
                        inputHints: {
                            title: 'Preparar conexión',
                            fields: [{
                                path: 'repository',
                                title: 'Repositorio',
                                widget: 'text',
                                required: true,
                            }],
                        },
                    });
                    void form.submit();
                },
            };
            const handler = createPluginActionInputSelectionHostApiHandler(handlerInput);

            await expect(handler(request())).resolves.toMatchObject({ kind: 'submitted' });
        } finally {
            setPreferredLanguageFromSettings(null);
        }
    });

    it('settles explicit dismissal as cancellation', async () => {
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: projection(),
            targetedContributions: targetedContributions(),
            host: {
                machineId: 'machine-a',
                targetPluginId: 'acme.caller',
                accountLifetime,
            },
            isCurrent: () => true,
            present: ({ form }) => form.cancel(),
        });
        await expect(handler(request())).resolves.toEqual({ kind: 'cancelled' });
    });

    it('retires the form and returns a typed failure when the caller aborts', async () => {
        const abort = new AbortController();
        let capturedForm: { getInput(): Readonly<Record<string, unknown>> } | undefined;
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: projection(),
            targetedContributions: targetedContributions(),
            host: {
                machineId: 'machine-a',
                targetPluginId: 'acme.caller',
                accountLifetime,
            },
            isCurrent: () => true,
            present: ({ form }) => {
                capturedForm = form;
                abort.abort();
            },
        });
        await expect(handler(request(), { signal: abort.signal })).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['select_action_input_aborted'],
        });
        expect(capturedForm?.getInput()).toEqual({});
    });

    it('settles typed-stale when the exact bound target retires before submission', async () => {
        let current = true;
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: projection(),
            targetedContributions: targetedContributions(),
            host: {
                machineId: 'machine-a',
                targetPluginId: 'acme.caller',
                accountLifetime,
            },
            isCurrent: () => current,
            present: ({ form }) => {
                current = false;
                void form.submit();
            },
        });

        const outcome = await handler(request());
        expect(outcome).toEqual({ code: 'stale_surface', diagnostics: ['host_retired'] });
    });

    it('rejects a submitted value outside the canonical host-input bound', async () => {
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: projection(),
            targetedContributions: targetedContributions(),
            host: {
                machineId: 'machine-a',
                targetPluginId: 'acme.caller',
                accountLifetime,
            },
            isCurrent: () => true,
            present: ({ form }) => {
                form.replaceInput({ repository: 'a'.repeat(8_192) });
                void form.submit();
            },
        });

        await expect(handler({
            ...request(),
            payload: {
                operation,
            },
        })).resolves.toEqual({
            code: 'invalid_payload',
            diagnostics: ['select_action_input_result_invalid'],
        });
    });

    it('routes the one literal Session host request to the no-invoke Session composer', async () => {
        const composeSessionServerStartDraft = vi.fn(async () => ({
            kind: 'submitted' as const,
            draft: serverStartDraft,
        }));
        const handler = createPluginActionInputSelectionHostApiHandler({
            // There is deliberately no targeted projection/snapshot here: this
            // request must not enter the contributed-Action selector.
            host: {
                machineId: 'machine-a',
                serverId: 'server-a',
                targetPluginId: 'acme.caller',
                accountLifetime,
            },
            isCurrent: () => true,
            composeSessionServerStartDraft,
        });

        await expect(handler({
            ...request(),
            payload: {
                hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
                draft: { directory: '/workspace', agentId: 'claude' },
            },
        })).resolves.toEqual({ kind: 'serverStartDraft', draft: serverStartDraft });
        expect(composeSessionServerStartDraft).toHaveBeenCalledOnce();
    });

    it('refuses a literal Session draft whose server disagrees with the captured Account scope', async () => {
        const composeSessionServerStartDraft = vi.fn(async () => ({
            kind: 'submitted' as const,
            draft: serverStartDraft,
        }));
        const handler = createPluginActionInputSelectionHostApiHandler({
            host: {
                machineId: 'machine-a',
                serverId: 'server-b',
                targetPluginId: 'acme.caller',
                accountLifetime,
            },
            isCurrent: () => true,
            composeSessionServerStartDraft,
        });

        await expect(handler({
            ...request(),
            payload: {
                hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
            },
        })).resolves.toEqual({
            code: 'unavailable',
            diagnostics: ['host_unavailable'],
        });
        expect(composeSessionServerStartDraft).not.toHaveBeenCalled();
    });
    it('withholds a targeted client Action form until its executable registration commits', async () => {
        const present = vi.fn(({ form }: { form: { submit: () => Promise<unknown> } }) => {
            void form.submit();
        });
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: projection(),
            targetedContributions: targetedContributions(),
            resolveContributedAction: (identity) => (
                identity.pluginId === operation.action.pluginId
                    && identity.localId === operation.action.localId
                    ? clientProjectedAction()
                    : null
            ),
            host: {
                machineId: 'machine-a',
                serverId: 'server-a',
                targetPluginId: 'acme.caller',
                accountLifetime,
            },
            isCurrent: () => true,
            present,
        });

        await expect(handler(request())).resolves.toEqual({
            code: 'stale_surface',
            diagnostics: ['action_retired'],
        });
        expect(present).not.toHaveBeenCalled();
    });

    it('still presents a targeted daemon Action form through the same raw resolver', async () => {
        const present = vi.fn(({ form }: { form: { submit: () => Promise<unknown> } }) => {
            void form.submit();
        });
        const handler = createPluginActionInputSelectionHostApiHandler({
            pluginProjectionById: projection(),
            targetedContributions: targetedContributions(),
            resolveContributedAction: (identity) => (
                identity.pluginId === operation.action.pluginId
                    && identity.localId === operation.action.localId
                    ? { ...clientProjectedAction(), execution: { target: 'daemon' as const } }
                    : null
            ),
            host: {
                machineId: 'machine-a',
                serverId: 'server-a',
                targetPluginId: 'acme.caller',
                accountLifetime,
            },
            isCurrent: () => true,
            present,
        });

        await expect(handler(request())).resolves.toMatchObject({ kind: 'submitted' });
        expect(present).toHaveBeenCalledOnce();
    });
});

describe('New Task participant selection through the App Host API', () => {
    afterEach(async () => (await import('@/dev/testkit')).standardCleanup());

    it('selects a whole Crew and distinguishes a connected person, None, and dismissal', async () => {
        const React = await import('react');
        const { act } = await import('react-test-renderer');
        const { renderHook, renderScreen } = await import('@/dev/testkit');
        const { installRealActionExecutorModuleLoader, serveActionHomes } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
        const { createArtifactStoreBoundary } = await import('@/dev/testkit/harness/artifactStoreBoundary');
        const { buildCrewArtifactHeaderV1, CrewArtifactV1Schema } = await import('@happier-dev/protocol/sessions/crews/crewArtifactV1');
        const { CREW_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } = await import('@happier-dev/protocol/storage/artifactStoredContent');
        const { useServerCredentialAccountScopeBindings } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const { Modal } = await import('@/modal');
        const { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } = await import('@happier-dev/agents/agent-ids');
        const { resolveBackendTargetKeyV2 } = await import('@/agents/backendCatalog/backendTargetKeyV2');
        const { presentTaskParticipantSelection } = await import('@/components/sessions/authoring/presentTaskParticipantSelection');
        onTestFinished(await installRealActionExecutorModuleLoader());

        const crewId = 'delivery';
        const ownerAccountId = 'task-account';
        const crew = CrewArtifactV1Schema.parse({
            name: 'Delivery', lead: { rowId: 'lead', label: 'Lead', as: 'session', job: '' },
            members: [],
        });
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => ownerAccountId, encryptionMode: 'plain' });
        artifacts.replaceStoredRow({
            id: crewId, ownerAccountId, access: 'owner', publicAudience: 'none', encryptionMode: 'plain',
            kindHint: deriveArtifactStoredKindV1({ kind: CREW_ARTIFACT_KIND_V1 }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, header: encodePlainArtifactStoredContent(buildCrewArtifactHeaderV1(crew)),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify(crew) }),
            headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
        const served = await serveActionHomes({
            homes: [{ key: 'task', serverUrl: 'https://task-participant.test', accountId: ownerAccountId, currentAccount: true }],
            route: request => {
                if (request.path === '/v1/user/search') return Response.json({
                    users: [['in-discussion', 'Sam'], ['outside-discussion', 'Kim']].map(([id, firstName]) => ({
                        id, firstName, lastName: null, avatar: null, username: id,
                        bio: null, badges: [], status: 'none', publicKey: null,
                    })),
                    nextCursor: null,
                });
                return artifacts.handle(request.path + request.url.search, {
                    method: request.method, ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
                }) ?? undefined;
            },
        });
        onTestFinished(served.dispose);
        const homeId = served.homes.task!.id;
        const binding = await renderHook(() => useServerCredentialAccountScopeBindings([homeId]));
        await vi.waitFor(() => expect(binding.getCurrent().get(homeId)?.scope.accountId).toBe(ownerAccountId));
        const lifetime = binding.getCurrent().get(homeId)!;
        const handler = createPluginActionInputSelectionHostApiHandler({
            host: { serverId: homeId, accountLifetime: lifetime },
            isCurrent: lifetime.isCurrent,
        });
        const show = vi.spyOn(Modal, 'show').mockReturnValue('task-participant');
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        onTestFinished(() => { show.mockRestore(); hide.mockRestore(); });
        const selectionRequest = { ...request(), payload: {
            hostAction: { action: 'session.spawn_new', projection: 'taskParticipant' },
            people: [{ id: 'connector-kim', label: 'Kim' }],
        } };
        const renderPicker = async (index: number) => {
            const modal = show.mock.calls[index]?.[0];
            if (!modal) throw new Error('Expected the App picker modal');
            const screen = await renderScreen(React.createElement(modal.component, { ...modal.props, onClose: modal.onRequestClose }));
            return { screen, dismiss: modal.onRequestClose };
        };
        const open = async (payload: typeof selectionRequest.payload & {
            includeAccountPeople?: true; discussionAccountIds?: string[] | null; discussionHasCollectiveGrant?: true;
        } = selectionRequest.payload) => {
            const count = show.mock.calls.length;
            const pending = handler({ ...selectionRequest, payload });
            await Promise.race([
                vi.waitFor(() => expect(show.mock.calls).toHaveLength(count + 1)),
                pending.then(settlement => { throw new Error(`The picker settled before opening: ${JSON.stringify(settlement)}`); }),
            ]);
            return { pending, ...await renderPicker(count) };
        };

        const wholeCrew = await open();
        const wholeCrewId = 'task-participant-crew:' + crewId;
        await vi.waitFor(() => expect(wholeCrew.screen.findByTestId(wholeCrewId), wholeCrew.screen.getTextContent()).toBeTruthy());
        // A lead named “Lead” says it once.
        const crewRow = wholeCrew.screen.findByTestId('selection-list:task-participant:option-wrapper:crew:' + crewId)!;
        expect(wholeCrew.screen.getTextContent(crewRow).match(/Lead/gu)).toHaveLength(1);
        await wholeCrew.screen.pressByTestIdAsync(wholeCrewId);
        await expect(wholeCrew.pending).resolves.toEqual({
            kind: 'taskParticipant', choice: { kind: 'crew', crewId, label: 'Delivery' },
        });
        await wholeCrew.screen.update(React.createElement(React.Fragment));

        const person = await open();
        await person.screen.pressByTestIdAsync('task-participant-person:connector-kim');
        await expect(person.pending).resolves.toEqual({ kind: 'taskParticipant', choice: { kind: 'person', id: 'connector-kim', label: 'Kim' } });
        await person.screen.update(React.createElement(React.Fragment));

        const none = await open();
        await none.screen.pressByTestIdAsync('task-participant-none');
        await expect(none.pending).resolves.toEqual({ kind: 'taskParticipant', choice: null });
        await none.screen.update(React.createElement(React.Fragment));

        const dismissed = await open();
        dismissed.dismiss?.();
        await expect(dismissed.pending).resolves.toEqual({ kind: 'cancelled' });

        const accountPicker = { ...selectionRequest.payload, includeAccountPeople: true as const };
        const agentTarget = { kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude } as const;
        const agentRowId = 'task-participant-agent:' + resolveBackendTargetKeyV2(agentTarget);
        const outsidePersonRowId = 'task-participant-person:outside-discussion';
        const selfRowId = 'task-participant-person:' + ownerAccountId;
        const openDirect = async (options: Parameters<typeof presentTaskParticipantSelection>[1]) => {
            const count = show.mock.calls.length;
            const { result } = presentTaskParticipantSelection(lifetime, options);
            return { result, ...await renderPicker(count) };
        };

        const agents = await openDirect({ ...accountPicker, only: 'agents' });
        await vi.waitFor(() => expect(agents.screen.findByTestId(agentRowId)).not.toBeNull());
        expect(agents.screen.findByTestId(wholeCrewId)).toBeNull();
        expect(agents.screen.findByTestId(outsidePersonRowId)).toBeNull();
        expect(agents.screen.findByTestId(selfRowId)).toBeNull();
        expect(agents.screen.findByTestId('task-participant-none')).toBeNull();
        await agents.screen.pressByTestIdAsync(agentRowId);
        await expect(agents.result).resolves.toMatchObject({ kind: 'taskParticipant', choice: { kind: 'agent', agentTarget } });
        await agents.screen.unmount();

        const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit');
        const { getStorage } = await import('@/sync/domains/state/storage');
        const { machineAgentInventoryStore } = await import('@/agents/machineAgents/machineAgentInventoryStore');
        const { serverAccountScopedResourceKey } = await import('@/sync/domains/scope/serverAccountScope');
        const { MachineAgentInventoryItemSchema } = await import('@happier-dev/protocol/capabilities/machineAgentInventory');
        const { getEnabledAgentIds } = await import('@/agents/catalog/enabled');
        const { readAgentUniverseBackendTargetKey } = await import('@/agents/catalog/agentUniverse');
        const keyFor = (id: 'claude' | 'codex' | 'opencode') => resolveBackendTargetKeyV2({
            kind: 'agent', identity: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[id],
        });
        const rowFor = (id: Parameters<typeof keyFor>[0]) => 'task-participant-agent:' + keyFor(id);
        const wanted = new Set([keyFor('claude'), keyFor('codex'), keyFor('opencode')]);
        const backendEnabledByTargetKey = Object.fromEntries(getEnabledAgentIds({ backendEnabledByTargetKey: null })
            .flatMap(id => {
                const key = readAgentUniverseBackendTargetKey(id);
                return key ? [[key, wanted.has(key)]] : [];
            }));
        const storage = getStorage();
        await act(async () => storage.setState({
            settingsScope: lifetime.scope,
            settings: { ...storage.getState().settings, backendEnabledByTargetKey,
                favoriteBackendTargetKeysV1: [keyFor('codex'), keyFor('claude')] },
        }));

        const unplaced = await openDirect({ ...accountPicker, only: 'agents' });
        await vi.waitFor(() => expect(unplaced.screen.findByTestId(rowFor('opencode'))).not.toBeNull());
        expect(unplaced.screen.getTextContent()).not.toContain('with your account');
        unplaced.dismiss?.();
        await unplaced.screen.unmount();

        // The picker can observe held inventory for a sleeping Machine. The store drives the
        // transitions below without a competing RPC to the test's synthetic Account home.
        const machine = createMachineFixture({ id: 'task-laptop', active: false, activeAt: 0,
            metadata: createMachineMetadataFixture({ displayName: 'Laptop' }) });
        const inventoryKey = serverAccountScopedResourceKey(lifetime.scope, 'machine-agents', machine.id);
        const item = (agentId: string, installed: boolean, accountLabel?: string) => MachineAgentInventoryItemSchema.parse({
            agentId, title: agentId, installed, version: null, latestVersion: null, update: { supported: false, command: null },
            signIn: { status: 'signedIn', loginSupport: 'login_terminal', ...(accountLabel ? { accountLabel } : {}) },
            platform: { supported: true }, install: { available: true, mode: 'managed', sizeBytes: null, guideUrl: null },
            dependencies: [],
        });
        const observed = [item('claude', true), item('codex', true, 'Shared account'), item('opencode', false)];
        await act(async () => {
            storage.getState().applyMachines([machine], false, { sourceServerId: homeId });
            machineAgentInventoryStore.publish(inventoryKey, { status: 'ready', lastCheckedAt: 1, items: observed });
        });
        const who = await openDirect({ ...accountPicker, discussionAccountIds: null });
        await act(async () => machineAgentInventoryStore.publish(inventoryKey, { status: 'ready', lastCheckedAt: 1, items: observed }));
        await vi.waitFor(() => {
            expect(who.screen.findByTestId(outsidePersonRowId)).not.toBeNull();
            expect(who.screen.findByTestId(rowFor('opencode'))).toBeNull();
        });
        const shownRows = () => [...new Set(who.screen.findAll(node => typeof node.props.testID === 'string'
            && /^task-participant-(agent|person):/.test(node.props.testID)).map(node => node.props.testID))];
        expect(shownRows().slice(0, 3)).toEqual([rowFor('codex'), rowFor('claude'), selfRowId]);
        expect(shownRows()).toContain(outsidePersonRowId);
        expect(who.screen.getTextContent()).toContain('On Laptop, with your account');
        expect(who.screen.getTextContent()).toContain('On Laptop, with Shared account');

        for (const status of ['loading', 'offline'] as const) {
            await act(async () => machineAgentInventoryStore.publish(inventoryKey, { status, lastCheckedAt: null, items: [], descriptors: observed }));
            expect(shownRows().slice(0, 3), status).toEqual([rowFor('codex'), rowFor('claude'), selfRowId]);
            expect(who.screen.findByTestId(rowFor('opencode'))).toBeNull();
        }
        await act(async () => who.screen.changeTextByTestId('selection-list:header:input', 'opencode'));
        expect(who.screen.findByTestId(rowFor('opencode'))).toBeNull();
        await act(async () => machineAgentInventoryStore.publish(inventoryKey, { status: 'ready', lastCheckedAt: 2, items: observed }));
        expect(who.screen.findByTestId(rowFor('opencode'))).not.toBeNull();
        who.dismiss?.();
        await who.screen.unmount();

        const personOnly = { ...accountPicker, anotherPersonOnly: true };
        const others = await openDirect(personOnly);
        await vi.waitFor(() => expect(others.screen.findByTestId(outsidePersonRowId)).not.toBeNull());
        expect(others.screen.findByTestId(selfRowId)).toBeNull();
        expect(others.screen.findByTestId(wholeCrewId)).toBeNull();
        expect(others.screen.findByTestId(agentRowId)).toBeNull();
        expect(others.screen.findByTestId('task-participant-none')).toBeNull();
        await others.screen.pressByTestIdAsync(outsidePersonRowId);
        await expect(others.result).resolves.toEqual({ kind: 'taskParticipant', choice: { kind: 'person', id: 'outside-discussion', label: 'Kim' } });
        await others.screen.unmount();

        const hint = {
            self: t('session.collaboration.discussion.controls.taskParticipantSelf'),
            inside: t('session.collaboration.discussion.controls.taskParticipantAsk'),
            outside: t('session.collaboration.discussion.controls.taskParticipantOutsideDiscussion'),
            collective: t('sessionWork.cameBack.person.getsTask'),
        };
        const byRoster: Array<{ roster?: string[] | null; collective?: true; inside: string | null; outside: string | null }> = [
            { roster: ['in-discussion'], inside: hint.inside, outside: hint.outside },
            { roster: ['in-discussion'], collective: true, inside: hint.inside, outside: hint.collective },
            { roster: null, inside: null, outside: null },
            { inside: hint.inside, outside: hint.inside },
        ];
        for (const { roster, collective, inside, outside } of byRoster) {
            const picker = await open({ ...accountPicker, ...(roster === undefined ? {} : { discussionAccountIds: roster }),
                ...(collective === undefined ? {} : { discussionHasCollectiveGrant: collective }) });
            const personRow = (id: string) => picker.screen.findByTestId('task-participant-person:' + id);
            await vi.waitFor(() => expect(personRow('outside-discussion'), picker.screen.getTextContent()).toBeTruthy());
            for (const [id, expected] of [[ownerAccountId, hint.self], ['in-discussion', inside], ['outside-discussion', outside]] as const) {
                const row = personRow(id);
                expect(row).toBeTruthy();
                const displayed = picker.screen.getTextContent(row ?? undefined);
                expect(Object.values(hint).filter(value => displayed.includes(value))).toEqual(expected === null ? [] : [expected]);
            }
            picker.dismiss?.();
            await expect(picker.pending).resolves.toEqual({ kind: 'cancelled' });
            await picker.screen.update(React.createElement(React.Fragment));
        }

        // Whom the directory finds is a result of the search, never "No matches" with a person under it.
        const search = await open(accountPicker);
        const found = () => search.screen.findByTestId('task-participant-person:in-discussion');
        await vi.waitFor(() => expect(found()).toBeTruthy());
        const field = search.screen.tree.findAll(node => typeof node.type === 'string' && typeof node.props.onChangeText === 'function')[0];
        await act(async () => { field!.props.onChangeText('Sam'); });
        await vi.waitFor(() => expect(search.screen.findByTestId('task-participant-none')).toBeFalsy());
        await vi.waitFor(() => expect(found()).toBeTruthy());
        expect(search.screen.tree.findAll(node => Object.values(node.props as Record<string, unknown>)
            .some(value => typeof value === 'string' && value.includes(t('selectionList.emptyMatch'))))).toEqual([]);
        search.dismiss?.();
        await expect(search.pending).resolves.toEqual({ kind: 'cancelled' });
        await search.screen.update(React.createElement(React.Fragment));
    });

    it('opens the requester-scoped picker and cancels it when its mounted surface retires', async () => {
        const { Modal } = await import('@/modal');
        const show = vi.spyOn(Modal, 'show').mockReturnValue('task-participant');
        const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
        const controller = new AbortController();
        const lifetime = { ...accountLifetime, isCurrent: () => !controller.signal.aborted };
        const host = { serverId: lifetime.scope.serverId, accountLifetime: lifetime, signal: controller.signal };
        const handler = createPluginActionInputSelectionHostApiHandler({ host, isCurrent: lifetime.isCurrent });
        const selectionRequest = { ...request(), payload: {
            hostAction: { action: 'session.spawn_new', projection: 'taskParticipant' },
            people: [{ id: 'connector-kim', label: 'Kim' }],
        } };
        try {
            const unbound = createPluginActionInputSelectionHostApiHandler({ host: { serverId: 'other-home', accountLifetime: lifetime }, isCurrent: lifetime.isCurrent });
            await expect(unbound(selectionRequest)).resolves.toMatchObject({ code: 'unavailable' });
            await expect(handler({ ...selectionRequest, payload: { ...selectionRequest.payload, serverId: 'other-home' } }))
                .resolves.toMatchObject({ code: 'invalid_payload' });
            expect(show).not.toHaveBeenCalled();

            const pending = handler(selectionRequest);
            await Promise.race([
                vi.waitFor(() => expect(show).toHaveBeenCalledOnce()),
                pending.then(settlement => { throw new Error(`The picker settled before opening: ${JSON.stringify(settlement)}`); }),
            ]);
            expect(show.mock.calls[0]?.[0]).toMatchObject({
                props: { accountLifetime: lifetime, people: selectionRequest.payload.people },
            });
            controller.abort();
            await expect(pending).resolves.toMatchObject({ code: 'stale_surface' });
            expect(hide).toHaveBeenCalledWith('task-participant');
        } finally {
            controller.abort();
            show.mockRestore();
            hide.mockRestore();
        }
    });
});
