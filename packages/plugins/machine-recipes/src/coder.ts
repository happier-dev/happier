import type { MachineRecipeV1 } from '@happier-dev/plugin-sdk';

export const coder: Omit<MachineRecipeV1, 'id'> = {
  revision: '2', title: 'Coder', software: true, icon: 'desktop',
  description: { key: 'bundledPlugins.machineRecipes.recipes.coder.description', fallback: 'Host a Coder server for your development workspaces.' },
  inputSchema: { type: 'object', properties: {
    accessUrl: { type: 'string', pattern: '^https://[A-Za-z0-9.-]+(:[0-9]+)?/?$' },
  }, required: ['accessUrl'], additionalProperties: false },
  inputHints: { fields: [{ path: 'accessUrl', title: { key: 'bundledPlugins.machineRecipes.text.externalHttpsUrl', fallback: 'External HTTPS URL' }, widget: 'url', required: true }] },
  steps: [
    { id: 'install', kind: 'coderPackage', requiredFacts: [{ kind: 'init', system: 'systemd' }] },
    { id: 'config', kind: 'file', path: '/etc/coder.d/coder.env', owner: 'root', group: 'root', mode: 0o600,
      content: { kind: 'template', value: 'CODER_ACCESS_URL={accessUrl}\nCODER_HTTP_ADDRESS=127.0.0.1:3000\n',
        variables: { accessUrl: { kind: 'input', path: 'accessUrl' } } },
      onChange: { serviceStepId: 'server', action: 'restart' } },
    { id: 'docker-access', kind: 'group', name: 'docker', members: ['coder'], existingOnly: true,
      review: { title: { key: 'bundledPlugins.machineRecipes.text.dockerWorkspaceHost', fallback: 'Docker workspace host' }, description: { key: 'bundledPlugins.machineRecipes.text.installDockerEngineFirstTheCoderService', fallback: 'Install Docker Engine first. The Coder service can create and manage containers on this Machine.' } } },
    { id: 'server', kind: 'serviceUnit', unit: 'coder.service', enabled: true, running: true },
  ],
  // Retain all server/workspace data and the package. Destruction stays explicit.
  removeSteps: [{ id: 'server', kind: 'serviceUnit', unit: 'coder.service', enabled: false, running: false }],
};
