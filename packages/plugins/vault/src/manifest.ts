import { definePlugin } from '@happier-dev/plugin-sdk';
import { acquireVaultField, ADDRESS_SETTING, listVaultFields, NAMESPACE_SETTING, storeVaultField, TOKEN_SETTING, verifyVaultConnection } from './vault.js';

export const VAULT_PLUGIN = definePlugin({
    id: 'happier.secret-source.vault', version: '0.0.0', displayName: 'HashiCorp Vault',
    description: { key: 'bundledPlugins.vault.description', fallback: 'Link and use Saved Secret fields, store new ones and test the connection to your HashiCorp Vault server.' },
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    // The server is whatever address the person saves below, so there is no fixed host to declare.
    hostAccess: { required: [], optional: [] },
    settings: { connection: {
        version: 1, title: 'HashiCorp Vault', target: { kind: 'plugin' }, scope: 'account',
        fields: [
            { id: ADDRESS_SETTING, title: { key: 'bundledPlugins.vault.text.serverAddress', fallback: 'Server address' },
                description: { key: 'bundledPlugins.vault.text.serverAddressDescription', fallback: 'For example https://vault.example.com:8200. Enter the same address as the account when you link a secret.' },
                schema: { type: 'string' } },
            { id: TOKEN_SETTING, title: { key: 'bundledPlugins.vault.text.token', fallback: 'Token' },
                description: { key: 'bundledPlugins.vault.text.tokenDescription', fallback: 'A Vault token kept as a Saved Secret in Happier. It is sent only to the server above.' },
                schema: { type: 'string' }, secret: true },
            { id: NAMESPACE_SETTING, title: { key: 'bundledPlugins.vault.text.namespace', fallback: 'Namespace' },
                description: { key: 'bundledPlugins.vault.text.namespaceDescription', fallback: 'Only for HCP Vault and Vault Enterprise, for example admin.' },
                schema: { type: 'string' } },
        ],
    } },
    secretSources: { vault: { declaration: { title: 'HashiCorp Vault' }, runtime: {
        acquire: acquireVaultField, list: listVaultFields, store: storeVaultField, verify: verifyVaultConnection,
    } } },
});
export const PLUGIN_MANIFEST = VAULT_PLUGIN.manifest;
export const manifest = PLUGIN_MANIFEST;
