import { definePlugin } from '@happier-dev/plugin-sdk';
import { clickHouseEngine } from './connection.js';

export const plugin = definePlugin({
    id: 'happier.database.clickhouse',
    version: '0.1.0',
    engines: { happier: '>=0.3.0-0' },
    displayName: 'ClickHouse',
    description: 'Read ClickHouse queries from Database Workbench.',
    entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
    databaseEngines: { clickhouse: clickHouseEngine },
});

export const PLUGIN_MANIFEST = plugin.manifest;
export const manifest = PLUGIN_MANIFEST;
export const activate = plugin.activate;
