import { definePlugin } from '@happier-dev/plugin-sdk';
import { bigQueryEngine } from './connection.js';

export const plugin = definePlugin({
    id: 'happier.database.bigquery',
    version: '0.1.0',
    engines: { happier: '>=0.3.0-0' },
    displayName: 'BigQuery',
    description: 'Read BigQuery queries from Database Workbench.',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    databaseEngines: { bigquery: bigQueryEngine },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const activate = plugin.activate;
