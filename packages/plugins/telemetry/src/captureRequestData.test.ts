import { expect, it } from 'vitest';
import { PLUGIN_MANIFEST } from './manifest.js';
import { telemetryCaptureRequestDataActions } from './captureRequestData.js';
import { capturePreferenceKey } from './configuration.js';

const action = telemetryCaptureRequestDataActions['capture/request-data'];
const project = { serverId: 'home', machineId: 'theirs', projectId: 'shop' };
const other = { ...project, projectId: 'blog' };
const names = async (input: unknown) => (await action.run(action.inputSchema.parse({ input }))).kv;

it('names the Capture choice of the Project each request works in', async () => {
  const worktree = { kind: 'worktree', ...project, workspaceId: 'checkout' };
  await expect(names({ project, enabled: true })).resolves.toEqual([capturePreferenceKey(project)]);
  await expect(names({ source: worktree })).resolves.toEqual([capturePreferenceKey(project)]);
  await expect(names({ view: 'queries', input: { source: worktree, limit: 20 } })).resolves.toEqual([capturePreferenceKey(project)]);
  await expect(names({ projects: [project, other, project] })).resolves.toEqual([project, other].map(capturePreferenceKey));
  await expect(names({ source: { kind: 'environment', serverId: 'home', environmentId: 'production' } })).resolves.toEqual([]);
});

it('is asked for exactly the declared work that reads the choice', () => {
  const { actions, resources, serviceLaunchEnvironments } = PLUGIN_MANIFEST.contributes;
  const { requestDataFor } = action.execution;
  const ids = (declared: readonly Readonly<{ id: string }>[] | undefined) => (declared ?? []).map(({ id }) => id);
  expect(ids(actions)).toEqual(expect.arrayContaining([...requestDataFor.actions]));
  expect(ids(resources)).toEqual(expect.arrayContaining([...requestDataFor.resources]));
  expect(ids(serviceLaunchEnvironments)).toEqual(requestDataFor.serviceLaunchEnvironments);
});
