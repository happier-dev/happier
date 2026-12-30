import {
    DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1,
    DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1,
    DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, type DeploymentVersionWriteActionIdV1,
} from '../../deployments/deploymentActionIdsV1.js';
import {
    DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, DeploymentVersionListInputV1Schema, DeploymentVersionListResultV1Schema,
    DeploymentVersionSaveInputV1Schema, DeploymentVersionStartInputV1Schema, DeploymentVersionStopInputV1Schema,
    DeploymentVersionKeepInputV1Schema, DeploymentVersionTurnOffInputV1Schema, DeploymentVersionSetAudienceInputV1Schema,
    DeploymentVersionWriteResultV1Schema,
} from '../../deployments/deploymentVersionsV1.js';
import { homeDomainActionRow } from './homeDomainRow.js';

const writeRows = {
    [DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1]: ['save', 'Save deployment version', DeploymentVersionSaveInputV1Schema],
    [DEPLOYMENT_VERSION_START_ACTION_ID_V1]: ['start', 'Start test with visitors', DeploymentVersionStartInputV1Schema],
    [DEPLOYMENT_VERSION_STOP_ACTION_ID_V1]: ['stop', 'Stop test with visitors', DeploymentVersionStopInputV1Schema],
    [DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1]: ['keep', 'Keep tested version', DeploymentVersionKeepInputV1Schema],
    [DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1]: ['turn-off', 'Turn off deployment version', DeploymentVersionTurnOffInputV1Schema],
    [DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1]: ['set-audience', 'Change deployment version audience', DeploymentVersionSetAudienceInputV1Schema],
} as const;

export function deploymentVersionWriteHttpPathV1(id: DeploymentVersionWriteActionIdV1): string {
    return `/v1/deployments/environments/:environmentId/versions/${writeRows[id][0]}`;
}

function versionWrite<Id extends DeploymentVersionWriteActionIdV1>(id: Id) {
    const [leaf, title, inputSchema] = writeRows[id];
    return {
        ...homeDomainActionRow({
            id, title, description: title, safety: 'danger', sideEffectClass: 'write', changesAccount: true,
            approval: { result: 'required' }, approvalPolicy: { uiConfirmation: 'policy' },
            inputSchema, outputSchema: DeploymentVersionWriteResultV1Schema,
            path: deploymentVersionWriteHttpPathV1(id), preservePathFieldsInBody: true,
            cliPath: ['deployments', 'versions', leaf],
        }),
        approvalScope: 'environment' as const,
    };
}

export function deploymentVersionActionSpecsV1() {
    return [
        versionWrite(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1),
        versionWrite(DEPLOYMENT_VERSION_START_ACTION_ID_V1),
        versionWrite(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1),
        versionWrite(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1),
        versionWrite(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1),
        versionWrite(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1),
        homeDomainActionRow({
            id: DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, title: 'List deployment versions',
            description: 'Read saved versions in the selected Project’s deployment Environments.',
            safety: 'safe', sideEffectClass: 'read', approval: { result: 'required' },
            path: DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, cliPath: ['deployments', 'versions', 'list'],
            inputSchema: DeploymentVersionListInputV1Schema, outputSchema: DeploymentVersionListResultV1Schema,
        }),
    ] as const;
}
