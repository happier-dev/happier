import { expect, it } from 'vitest';
import { DATABASE_CAPTURE_RESOURCE_REF_V1 } from '@happier-dev/plugin-sdk/database';
import { PLUGIN_MANIFEST } from './manifest.js';
import { telemetryCaptureRequestDataActions } from './captureRequestData.js';
import { TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS } from './exceptions/sourceActions.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from './exceptions/issueRecord.js';
import { capturePreferenceKey } from './configuration.js';

const action = telemetryCaptureRequestDataActions['capture/request-data'];
const project = { serverId: 'home', machineId: 'theirs', projectId: 'shop' };
const other = { ...project, projectId: 'blog' };
const names = async (input: unknown, resourceId?: string) => (await action.run(action.inputSchema.parse({ input, ...(resourceId ? { resourceId } : {}) }))).kv;

it('names the Exceptions collection for the installed scanner', async () => {
  const actionId = TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.scan;
  expect(action.execution.requestDataFor.actions).toContain(actionId);
  await expect(action.run(action.inputSchema.parse({ actionId, input: {} })))
    .resolves.toEqual({ queries: [TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1.id] });
});

it('names the Capture choice of the Project each request works in', async () => {
  const worktree = { kind: 'worktree', ...project, workspaceId: 'checkout' };
  await expect(names({ project, enabled: true })).resolves.toEqual([capturePreferenceKey(project)]);
  await expect(names({ source: worktree })).resolves.toEqual([capturePreferenceKey(project)]);
  await expect(names({ view: 'queries', input: { source: worktree, limit: 20 } })).resolves.toEqual([capturePreferenceKey(project)]);
  await expect(names({ view: 'status', input: { source: worktree } }, DATABASE_CAPTURE_RESOURCE_REF_V1.contributionId)).resolves.toEqual([capturePreferenceKey(project)]);
  // The lists of that Resource don't read the choice, and they are read again and again.
  await expect(names({ view: 'traces', input: { source: worktree } }, DATABASE_CAPTURE_RESOURCE_REF_V1.contributionId)).resolves.toEqual([]);
  await expect(names({ projects: [project, other, project] })).resolves.toEqual([project, other].map(capturePreferenceKey));
  await expect(names({ source: { kind: 'environment', serverId: 'home', environmentId: 'production' } })).resolves.toEqual([]);
});

it('is asked for exactly the declared work that reads the choice', () => {
  const { actions, resources, serviceLaunchEnvironments } = PLUGIN_MANIFEST.contributes;
  const { requestDataFor } = action.execution;
  const ids = (declared: readonly Readonly<{ id: string }>[] | undefined) => (declared ?? []).map(({ id }) => id);
  expect(ids(actions)).toEqual(expect.arrayContaining([...requestDataFor.actions]));
  expect(requestDataFor.resources).toContain(DATABASE_CAPTURE_RESOURCE_REF_V1.contributionId);
  expect(ids(resources)).toEqual(expect.arrayContaining([...requestDataFor.resources]));
  expect(ids(serviceLaunchEnvironments)).toEqual(requestDataFor.serviceLaunchEnvironments);
});
