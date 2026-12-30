import {
  databaseActionLocalIdV1, DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, DATABASE_CAPTURE_STATUS_ACTION_ID_V1,
} from '@happier-dev/database-protocol';
import { DATABASE_CAPTURE_RESOURCE_REF_V1, DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { defineProtocolArray, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';

import { CAPTURE_LAUNCH_ENVIRONMENT_ID, capturePreferenceKey } from './configuration.js';
import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from './exceptions/issueRecord.js';
import { TELEMETRY_ACCOUNT_EXECUTION, TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS } from './exceptions/sourceActions.js';

const drop = { policy: 'additive-open/drop' } as const;
const id = defineProtocolString({ minLength: 1 });
const project = defineProtocolObject({ serverId: id, machineId: id, projectId: id }, drop);
// An Environment's source has no Project, and only a Project has a Capture choice.
const source = defineProtocolObject({ serverId: id, machineId: id.optional(), projectId: id.optional() }, drop);
const input = defineProtocolObject({ actionId: id.optional(), resourceId: id.optional(), input: defineProtocolObject({
  view: id.optional(),
  project: project.optional(),
  projects: defineProtocolArray(project).optional(),
  source: source.optional(),
  input: defineProtocolObject({ source: source.optional() }, drop).optional(),
}, drop) }, drop);

/** Names the saved Capture choice for a computer that can't open the person's Account itself. */
export const telemetryCaptureRequestDataActions = {
  'capture/request-data': {
    title: 'Name the Capture choice a request needs',
    description: 'The App runs this itself before a request to another computer.',
    surfaces: ['plugin'],
    scopes: ['global'],
    dangerLevel: 'safe',
    readOnly: true,
    returnsContent: 'none',
    execution: { ...TELEMETRY_ACCOUNT_EXECUTION, invokingUi: true, requestDataFor: {
      actions: [databaseActionLocalIdV1(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1), databaseActionLocalIdV1(DATABASE_CAPTURE_STATUS_ACTION_ID_V1),
        TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.scan],
      resources: [DATABASE_CAPTURE_RESOURCE_REF_V1.contributionId, DATABASE_CAPTURE_WORKTREE_QUERIES_RESOURCE_ID_V1],
      serviceLaunchEnvironments: [CAPTURE_LAUNCH_ENVIRONMENT_ID],
    } },
    inputSchema: input,
    resultSchema: defineProtocolObject({ kv: defineProtocolArray(id).optional(), queries: defineProtocolArray(id).optional() }, { policy: 'closed' }),
    async run({ actionId, resourceId, input: { view, project, projects = [], source, input: resource } }: ReturnType<typeof input.parse>) {
      if (actionId === TELEMETRY_EXCEPTION_SOURCE_ACTION_IDS.scan) return { queries: [TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1.id] };
      // Only its status says whether recording is on; the lists are read often and don't.
      if (resourceId === DATABASE_CAPTURE_RESOURCE_REF_V1.contributionId && view !== 'status') return { kv: [] };
      const named = [project, ...projects, source, resource?.source].flatMap(scope => scope?.machineId && scope.projectId
        ? [capturePreferenceKey({ serverId: scope.serverId, machineId: scope.machineId, projectId: scope.projectId })] : []);
      return { kv: [...new Set(named)] };
    },
  },
} as const;
