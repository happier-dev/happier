import { definePlugin, type PluginConnectedAccountDefinition } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountPortableRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import {
    OFFICE_EDITOR_AUTH_MODE, OFFICE_EDITOR_FORMATS, OFFICE_EDITOR_PLUGIN_ID, OFFICE_EDITOR_PURPOSE,
    OFFICE_EDITOR_SERVER_FIELD, OFFICE_EDITOR_SERVICES, OFFICE_EDITOR_WORKSPACE_SERVICE, readOfficeEditorDestination,
} from './connection.js';
import { COLLABORA_DISCOVERY_HOST_MISMATCH, collaboraDiscoveryUrl, readCollaboraDiscovery } from './discovery.js';

// Bound how long a person waits for the optional discovery check in Settings.
const SETTINGS_DISCOVERY_WAIT_MS = 10_000;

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
            const signal = options?.signal ?? context.signal;
            signal.throwIfAborted();
            const discovery = await context.services.http.request({
                url: collaboraDiscoveryUrl(server),
                method: 'GET',
                redirect: 'error',
                timeoutMs: SETTINGS_DISCOVERY_WAIT_MS,
            }, { signal }).catch(() => undefined);
            signal.throwIfAborted();

            if (discovery && discovery.status >= 200 && discovery.status < 300) {
                const xml = new TextDecoder().decode(discovery.body);
                for (const format of OFFICE_EDITOR_FORMATS) {
                    try {
                        readCollaboraDiscovery(xml, server, format);
                        break;
                    } catch (error) {
                        if (!isPluginError(error)) break;
                        if (error.code === 'office_editor_discovery_proof_missing') {
                            return { status: 'rejected', diagnostic: { code: error.code, severity: 'error' } };
                        }
                        if (error.code !== 'office_editor_discovery_format_unavailable'
                            && error.code !== COLLABORA_DISCOVERY_HOST_MISMATCH) break;
                    }
                }
            }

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
            setup: {
                url: 'https://docs.happier.dev/code/files-and-editor#use-your-own-document-editor',
                checklist: [
                    { key: 'connectedServicesSettings.collaboraGuide', fallback: 'Set up your server as the [Collabora guide] says.' },
                    { key: 'connectedServicesSettings.collaboraAddress', fallback: 'If text you copy in the editor pastes empty, the address is changed on its way to the server. Let it through unchanged.' },
                ],
                command: {
                    label: { key: 'connectedServicesSettings.collaboraTailscale', fallback: 'With Tailscale, run this on the server' },
                    value: 'tailscale serve --bg --tls-terminated-tcp=443 tcp://127.0.0.1:9980',
                },
            },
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
