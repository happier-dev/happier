import { SettingsDeclarationActionInputSchemasV1 } from '@happier-dev/protocol/actions/settingsDeclarationActionFamily';
import { readBuiltInSettingDeclarationV1 } from '@happier-dev/protocol/actions/settings/settingsDeclarations';
import { createAccountRoleActionExecutorV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { readServerEnabledBit } from '@happier-dev/protocol/features/serverEnabledBit';
import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/catalogSchemasV1';
import type { AccountProfileResponse } from '@happier-dev/protocol/account/profile';
import { readSettingsPageGate } from '@/components/settings/catalog/pageCatalog';
import { resolveSettingsHost } from '@/components/settings/catalog/settingDeclarations';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import { createSettingsDeclarationAction } from '@/sync/ops/actions/settingsDeclarationAction';
import { demoUnavailableError, demoUnavailableResult } from '@/sync/runtime/demoUnavailable';
import { applyAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';
import { applyProfileCatalogSnapshot } from '@/sync/store/settings/profileCatalogSnapshot';
import { applyMcpServerCatalogSnapshot } from '@/sync/store/settings/mcpServerCatalogSnapshot';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { DemoBackend } from './demoBackend';
import type { createDemoFeaturesResponse } from './demoFeatures';

export function registerDemoSettings(backend: DemoBackend, scope: ServerAccountScope, profile: AccountProfileResponse,
    features: ReturnType<typeof createDemoFeaturesResponse>, now: number) {
    applyAcpCatalogSnapshot(scope, {
        status: 'ready',
        revision: 1,
        record: AcpCatalogRecordV1Schema.parse({
            v: 1,
            definitions: [{
                id: 'northstar-review',
                name: 'northstar-review',
                title: 'Northstar Review',
                description: 'Reviews changes to the Northstar Store.',
                launch: { kind: 'command', command: 'northstar-review-acp', args: [] },
                createdAt: now,
                updatedAt: now,
            }],
        }),
    }, true);
    applyMcpServerCatalogSnapshot(scope, {
        status: 'ready',
        revision: 1,
        authority: 'active',
        diagnostics: [],
        catalog: McpServerCatalogV1Schema.parse({
            v: 1,
            servers: [{
                id: 'northstar-docs',
                name: 'northstar-docs',
                title: 'Northstar Docs',
                description: 'Search the Release docs for Northstar Store.',
                transport: 'http',
                remote: { url: 'https://docs.northstar.example/mcp', headers: {} },
                env: {},
                createdAt: now,
                updatedAt: now,
            }],
            bindings: [],
        }),
    }, true);
    // The Demo Account keeps no saved launch profiles: the catalog is read and empty, and the built-in profiles remain.
    applyProfileCatalogSnapshot(scope, {
        status: 'ready', authority: 'inactive', source: 'destination', control: null, controlRevision: 'absent',
        records: [], diagnostics: [], referenceGuardRevision: 1,
    }, true);
    backend.registerHttp('/v1/account/profile', (url, init, input) => {
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        if (method.toUpperCase() !== 'GET') throw demoUnavailableError(url.pathname);
        return Response.json(profile);
    });
    // The address an assistant would connect to; the Demo Home exists only in this page.
    backend.registerHttp('/.well-known/oauth-protected-resource/mcp', () => Response.json({ resource: 'https://home.northstar.example/mcp' }));
    const host = resolveSettingsHost();
    const invokeSetting = createSettingsDeclarationAction({
        host, serverId: scope.serverId,
        accountScope: scope,
        readPageGate: readSettingsPageGate,
        isFeatureEnabled: async feature => readServerEnabledBit(features, feature) === true,
        readAccountSettings: async () => storage.getState().settings,
        readAccountSettingsSnapshot: async () => {
            const { settings, settingsVersion } = storage.getState();
            return { raw: settings, version: settingsVersion ?? 0 };
        },
        writeAccountSettings: async delta => storage.getState().applySettingsLocal(delta),
        mutateAccountSettings: async mutate => {
            const state = storage.getState();
            state.applySettingsLocal(settingsParse(mutate(state.settings)));
        },
        readLocalSettings: () => storage.getState().localSettings,
        writeLocalSettings: delta => storage.getState().applyLocalSettings(delta, { source: 'ui' }),
    });
    // The built-in roles are the Demo Account's role catalog: the real reader with no stored or plugin roles.
    const readRoles = createAccountRoleActionExecutorV1({ generateId: () => { throw demoUnavailableError('roles.create'); } });
    for (const actionId of ['roles.list', 'roles.get'] as const) {
        backend.registerAction(actionId, async (input, context) => ({ ok: true, result: await readRoles({ actionId, input, context: { surface: 'ui', ...context } }) }));
    }
    backend.registerAction('settings.get', async (input, context) => {
        const request = SettingsDeclarationActionInputSchemasV1['settings.get'].parse(input);
        const declaration = readBuiltInSettingDeclarationV1(request.anchor);
        const binding = declaration?.storage;
        if (!binding || (binding.scope !== 'account' && binding.scope !== 'local')
            || declaration.sensitive || request.target) return demoUnavailableResult();
        const result = await invokeSetting({ actionId: 'settings.get', input: request, context });
        return 'ok' in result && result.ok === false && 'errorCode' in result && 'error' in result
            ? result : { ok: true, result };
    });
    backend.registerAction('settings.set', async (input, context) => {
        const request = SettingsDeclarationActionInputSchemasV1['settings.set'].parse(input);
        const declaration = readBuiltInSettingDeclarationV1(request.anchor);
        const binding = declaration?.storage;
        if (!declaration || !binding || binding.access !== 'read_write'
            || (binding.scope !== 'account' && binding.scope !== 'local')
            || declaration.sensitive || declaration.permissionChanging || declaration.operation
            || (declaration.agentSafety !== 'safe' && !(binding.scope === 'local' && declaration.pageId === 'appearance'))
            || request.target || request.reversal || request.expectedSettingsVersion !== undefined) return demoUnavailableResult();
        const result = await invokeSetting({ actionId: 'settings.set', input: request, context });
        return 'ok' in result && result.ok === false && 'errorCode' in result && 'error' in result
            ? result : { ok: true, result };
    });
}
