import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, HOSTED_DATA_VIEW_PUBLISH_ACTION_ID_V1,
  HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 } from '../../dataViews/hostedDataViewActionIdsV1.js';
import {
  HOSTED_DATA_VIEW_INVALIDATE_PATH_V1, HOSTED_DATA_VIEW_PUBLISH_PATH_V1,
  HostedDataViewInvalidateInputV1Schema, HostedDataViewInvalidateResultV1Schema,
  HostedDataViewPublishInputV1Schema, HostedDataViewPublishResultV1Schema,
  HOSTED_DATA_VIEW_RESULT_PATH_V1, HostedDataViewReadResultInputV1Schema, HostedDataViewReadResultV1Schema,
} from '../../dataViews/hostedDataViewActionsV1.js';
import { homeDomainActionRow } from './homeDomainRow.js';
import { redactObservationInputPaths } from './observationRedaction.js';

const publishReview = redactObservationInputPaths('sourceJson');
const pluginOnlySurfaces = { ui: false, voice: false, agent: false, mcp: false,
  cli: false, rpc: false } as const;

export const HOSTED_DATA_VIEW_ACTION_SPECS = lazyActionSpecArray(() => Object.freeze([
  { ...homeDomainActionRow({
    id: HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1,
    title: 'Read hosted Data View result',
    description: 'Read the retained result of a hosted Data View Run.',
    safety: 'safe', sideEffectClass: 'read',
    approval: { result: 'none' },
    cliPath: ['data-views', 'hosted', 'result', 'read'],
    method: 'GET', path: HOSTED_DATA_VIEW_RESULT_PATH_V1,
    inputSchema: HostedDataViewReadResultInputV1Schema,
    outputSchema: HostedDataViewReadResultV1Schema,
    mcp: true,
    projectObservationOutput: () => ({ redacted: true }),
  }), bindings: { mcpToolName: 'data_views_hosted_result_read' } },
  { ...homeDomainActionRow({
    id: HOSTED_DATA_VIEW_PUBLISH_ACTION_ID_V1,
    title: 'Publish hosted Data View',
    description: 'Consent to a hosted copy of the exact view revision and source for scheduled reads.',
    safety: 'danger', sideEffectClass: 'write',
    approval: { result: 'required', flow: 'blocking' },
    cliPath: ['data-views', 'hosted', 'publish'],
    method: 'POST', path: HOSTED_DATA_VIEW_PUBLISH_PATH_V1,
    inputSchema: HostedDataViewPublishInputV1Schema,
    outputSchema: HostedDataViewPublishResultV1Schema,
    approvalInputCustody: 'live_only',
    projectObservationInput: publishReview,
    approvalPresentation: { summary: () => null, projectInput: publishReview,
      inputHints: { fields: [] } },
  }), surfaces: pluginOnlySurfaces },
  { ...homeDomainActionRow({
    id: HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1,
    title: 'Stop hosted Data View',
    description: 'Invalidate the hosted copy before changing the view source.',
    safety: 'danger', sideEffectClass: 'write',
    approval: { result: 'required', flow: 'blocking' },
    cliPath: ['data-views', 'hosted', 'invalidate'],
    method: 'POST', path: HOSTED_DATA_VIEW_INVALIDATE_PATH_V1,
    inputSchema: HostedDataViewInvalidateInputV1Schema,
    outputSchema: HostedDataViewInvalidateResultV1Schema,
    approvalPresentation: { summary: () => null, inputHints: { fields: [] } },
  }), surfaces: pluginOnlySurfaces },
] as const satisfies readonly PreNormalizedActionSpec[]));
