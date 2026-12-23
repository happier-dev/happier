import { definePlugin } from '@happier-dev/plugin-sdk';
import { duckDbEngine } from './connection.js';

export const plugin = definePlugin({
    id: 'happier.database.duckdb',
    version: '0.1.0',
    engines: { happier: '>=0.3.0-0' },
    displayName: 'DuckDB',
    description: 'Read DuckDB queries from Database Workbench.',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    databaseEngines: { duckdb: duckDbEngine },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const activate = plugin.activate;
