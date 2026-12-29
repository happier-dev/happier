import { DATABASE_CAPTURE_PLUGIN } from './definition.js';

export const { activate, daemonDatabases, collectionMigrations } = DATABASE_CAPTURE_PLUGIN;
export const readManifest = () => DATABASE_CAPTURE_PLUGIN.manifest;
