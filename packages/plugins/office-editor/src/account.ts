import { definePlugin, type PluginConnectedAccountDefinition } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    OFFICE_EDITOR_AUTH_MODE, OFFICE_EDITOR_PLUGIN_ID, OFFICE_EDITOR_PURPOSE, OFFICE_EDITOR_SERVER_FIELD,
    OFFICE_EDITOR_SERVICES, OFFICE_EDITOR_WORKSPACE_SERVICE, readOfficeEditorDestination,
} from './connection.js';

const title = 'Collabora Online';
const unavailable = () => ({ status: 'unavailable' as const, diagnostic: { code: 'office_editor_broker_enrollment_unavailable', severity: 'error' as const } });
const accountArtifact = { artifactId: 'connected-account-authentication', exportName: 'activateAccount' } as const;

function connectionDefinition(): PluginConnectedAccountDefinition {
    const authentication: ConnectedAccountPortableRuntime['authentication'] = { modes: {
        [OFFICE_EDITOR_AUTH_MODE]: { kind: 'manual', async complete(_input, context, options) {
            const value = context.configuration.values[OFFICE_EDITOR_SERVER_FIELD];
            const destination = readOfficeEditorDestination(value);
            if ('code' in destination) {
                return { status: 'rejected', diagnostic: { code: destination.code, severity: 'error' } };
            }
            const { server } = destination;
            await context.attemptCredentials.set(OFFICE_EDITOR_SERVER_FIELD, server.href, options);
            return { status: 'connected', accountId: server.href, displayName: server.host, scopes: [] };
        } },
    } };
    return {
    declaration: {
        title,
        ui: { setup: { catalogDescription: { key: 'connectedServicesSettings.catalogCollabora', fallback: 'Your own server for Word, Excel and PowerPoint files. Enter its address.' } } },
        authentication: { account: accountArtifact, defaultModeId: OFFICE_EDITOR_AUTH_MODE, modes: [{
            id: OFFICE_EDITOR_AUTH_MODE, kind: 'manual', title, outcomeReconciliation: 'none',
            fields: [],
            configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [{
                id: OFFICE_EDITOR_SERVER_FIELD, title: 'Server URL', schema: { type: 'string', minLength: 1 }, semantic: 'connectedAccountOrigin',
                secret: false, required: true,
            }] },
        }] },
    },
    runtime: {
        authentication,
        async status() { return unavailable(); },
        async refresh() { return unavailable(); },
        async revoke() { return { status: 'remoteUnsupported' }; },
        async materialize() { throw new PluginError({ code: 'office_editor_broker_enrollment_unavailable' }); },
    },
    accountRuntime: { authentication },
    };
}

export const officeConnectedAccounts = {
    id: OFFICE_EDITOR_PLUGIN_ID,
    version: '0.0.0',
    engines: { happier: '>=0.3.0-0' },
    displayName: 'Office editor',
    description: 'Connect an office editor you run.',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    hostAccess: { required: [{
        id: OFFICE_EDITOR_PURPOSE, capability: 'connectedAccounts', reason: 'Use the selected office editor connection.',
        scope: { serviceRefs: OFFICE_EDITOR_SERVICES, operations: ['select', 'use'] },
    }], optional: [] },
    connectedAccountDescriptors: { [OFFICE_EDITOR_WORKSPACE_SERVICE.localId]: connectionDefinition() },
} as const;

export const { activateAccount } = definePlugin(officeConnectedAccounts);
