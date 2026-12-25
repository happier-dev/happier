import { definePlugin } from '@happier-dev/plugin-sdk';
import { acquireInfisicalSecret, ADDRESS_SETTING, CLIENT_ID_SETTING, CLIENT_SECRET_SETTING, listInfisicalSecrets, storeInfisicalSecret, verifyInfisicalConnection } from './infisical.js';

export const INFISICAL_PLUGIN = definePlugin({
    id: 'happier.secret-source.infisical', version: '0.0.0', displayName: 'Infisical',
    description: { key: 'bundledPlugins.infisical.description', fallback: 'Link and use Saved Secret fields, store new ones and test the connection to Infisical, hosted or on your own server.' },
    brand: { iconResourceId: 'brand-icon', monochrome: true },
    resources: { 'brand-icon': { kind: 'asset', path: 'assets/brand.png', contentType: 'image/png' } },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    // The server is whatever address the person saves below, so there is no fixed host to declare.
    hostAccess: { required: [], optional: [] },
    settings: { connection: {
        version: 1, title: 'Infisical', target: { kind: 'plugin' }, scope: 'account',
        fields: [
            { id: ADDRESS_SETTING, title: { key: 'bundledPlugins.infisical.text.serverAddress', fallback: 'Server address' },
                description: { key: 'bundledPlugins.infisical.text.serverAddressDescription', fallback: 'For example https://app.infisical.com, or your own server. Enter the same address as the account when you link a secret.' },
                schema: { type: 'string' } },
            { id: CLIENT_ID_SETTING, title: { key: 'bundledPlugins.infisical.text.clientId', fallback: 'Client ID' },
                description: { key: 'bundledPlugins.infisical.text.clientIdDescription', fallback: 'From a machine identity that uses Universal Auth and belongs to the projects you want to use.' },
                schema: { type: 'string' } },
            { id: CLIENT_SECRET_SETTING, title: { key: 'bundledPlugins.infisical.text.clientSecret', fallback: 'Client secret' },
                description: { key: 'bundledPlugins.infisical.text.clientSecretDescription', fallback: 'The identity’s client secret, kept as a Saved Secret in Happier. It is sent only to the server above.' },
                schema: { type: 'string' }, secret: true },
        ],
    } },
    secretSources: { infisical: { declaration: { title: 'Infisical' }, runtime: {
        acquire: acquireInfisicalSecret, list: listInfisicalSecrets, store: storeInfisicalSecret, verify: verifyInfisicalConnection,
    } } },
});
export const PLUGIN_MANIFEST = INFISICAL_PLUGIN.manifest;
export const manifest = PLUGIN_MANIFEST;
