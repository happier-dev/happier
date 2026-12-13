import { createPluginTestkit, type PluginTestkitOptions } from '@happier-dev/plugin-sdk/testing';

const unsupported = (method: string): never => {
  throw new Error(`Unexpected Vercel Connected Account ${method} call`);
};

/** Fake the host's purpose materialization, independently of the Action's requested Team. */
export function createVercelPluginTestkit(options: PluginTestkitOptions, team = 'team_exact') {
  const connectedAccounts: NonNullable<NonNullable<PluginTestkitOptions['services']>['connectedAccounts']> = {
    async getBinding() { return unsupported('getBinding'); },
    async requestSelection() { return unsupported('requestSelection'); },
    async materialize(purpose, request) {
      if (purpose !== 'deploy.manage' || request.kind !== 'environment'
        || request.keys.length !== 1 || request.keys[0] !== 'VERCEL_TEAM_ID') {
        throw new Error('Unexpected Vercel Connected Account request');
      }
      return { kind: 'environment', env: { VERCEL_TEAM_ID: team } };
    },
    async listAccounts() { return unsupported('listAccounts'); },
    async materializeListedAccount() { return unsupported('materializeListedAccount'); },
    watch() { return unsupported('watch'); },
    ...options.services?.connectedAccounts,
  };
  return createPluginTestkit({ ...options, services: {
    ...options.services,
    connectedAccounts,
  } });
}
