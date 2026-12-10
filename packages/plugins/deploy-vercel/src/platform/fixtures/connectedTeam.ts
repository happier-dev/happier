import { createPluginTestkit, type PluginTestkitOptions } from '@happier-dev/plugin-sdk/testing';

/** Fake the host's purpose materialization, independently of the Action's requested Team. */
export function createVercelPluginTestkit(options: PluginTestkitOptions, team = 'team_exact') {
  return createPluginTestkit({ ...options, services: {
    ...options.services,
    connectedAccounts: {
      async materialize(purpose, request) {
        if (purpose !== 'deploy.manage' || request.kind !== 'environment'
          || request.keys.length !== 1 || request.keys[0] !== 'VERCEL_TEAM_ID') {
          throw new Error('Unexpected Vercel Connected Account request');
        }
        return { kind: 'environment', env: { VERCEL_TEAM_ID: team } };
      },
      ...options.services?.connectedAccounts,
    },
  } });
}
