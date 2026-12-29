import { plugin } from './definition.js';

export const { activate, collectionMigrations } = plugin;
export const readManifest = () => plugin.manifest;
export { executeAdmittedSessionSqliteRead } from './sessionFileTarget.js';
