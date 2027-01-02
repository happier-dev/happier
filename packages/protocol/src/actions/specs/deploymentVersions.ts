import {
    DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1,
    DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1,
    DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1, DEPLOYMENT_VERSION_ASK_ACTION_ID_V1, type DeploymentVersionWriteActionIdV1,
} from '../../deployments/deploymentActionIdsV1.js';
import {
    DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, DeploymentVersionListInputV1Schema, DeploymentVersionListResultV1Schema,
    DeploymentVersionSaveActionInputV1Schema, DeploymentVersionStartInputV1Schema, DeploymentVersionPauseInputV1Schema, DeploymentVersionStopInputV1Schema,
    DeploymentVersionKeepInputV1Schema, DeploymentVersionTurnOffInputV1Schema, DeploymentVersionSetAudienceInputV1Schema,
    DeploymentVersionMoveStepInputV1Schema, DeploymentVersionWriteResultV1Schema, DeploymentVersionStartResultV1Schema,
    DEPLOYMENT_VERSION_ASK_HTTP_PATH_V1, DeploymentVersionAskInputV1Schema, DeploymentVersionAskResultV1Schema,
} from '../../deployments/deploymentVersionsV1.js';
import { homeDomainActionRow } from './homeDomainRow.js';

const writePaths = {
    [DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1]: 'save',
    [DEPLOYMENT_VERSION_START_ACTION_ID_V1]: 'start',
    [DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1]: 'pause',
    [DEPLOYMENT_VERSION_STOP_ACTION_ID_V1]: 'stop',
    [DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1]: 'keep',
    [DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1]: 'turn-off',
    [DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1]: 'set-audience',
    [DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1]: 'move-step',
} as const satisfies Record<DeploymentVersionWriteActionIdV1, string>;

export function deploymentVersionWriteHttpPathV1(id: DeploymentVersionWriteActionIdV1): string {
    return `/v1/deployments/environments/:environmentId/versions/${writePaths[id]}`;
}

const versionWrite = {
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, approval: { result: 'required' },
    approvalPolicy: { uiConfirmation: 'policy' }, preservePathFieldsInBody: true,
} as const;

// Each row names its own schemas: the SDK's Action types are generated from these rows as written.
export function deploymentVersionActionSpecsV1() {
    return [
        { ...homeDomainActionRow({
            ...versionWrite, id: DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, title: 'Save deployment version', description: 'Save deployment version',
            path: deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1), cliPath: ['deployments', 'versions', 'save'],
            inputSchema: DeploymentVersionSaveActionInputV1Schema, outputSchema: DeploymentVersionWriteResultV1Schema,
        }), approvalScope: 'environment' as const },
        { ...homeDomainActionRow({
            ...versionWrite, id: DEPLOYMENT_VERSION_START_ACTION_ID_V1, title: 'Start test with visitors', description: 'Start a test for everybody, an app-known group, or visitors selected by device, referral source or campaign. Use either groupIds or visitors.',
            path: deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_START_ACTION_ID_V1), cliPath: ['deployments', 'versions', 'start'],
            inputSchema: DeploymentVersionStartInputV1Schema, outputSchema: DeploymentVersionStartResultV1Schema,
        }), approvalScope: 'environment' as const },
        { ...homeDomainActionRow({
            ...versionWrite, id: DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1,
            title: 'Pause a test with visitors', description: 'Stop letting new visitors into a running test, or let them in again',
            path: deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1), cliPath: ['deployments', 'versions', 'pause'],
            inputSchema: DeploymentVersionPauseInputV1Schema, outputSchema: DeploymentVersionWriteResultV1Schema,
        }), approvalScope: 'environment' as const },
        { ...homeDomainActionRow({
            ...versionWrite, id: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, title: 'Stop test with visitors', description: 'Stop test with visitors',
            path: deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1), cliPath: ['deployments', 'versions', 'stop'],
            inputSchema: DeploymentVersionStopInputV1Schema, outputSchema: DeploymentVersionWriteResultV1Schema,
        }), approvalScope: 'environment' as const },
        { ...homeDomainActionRow({
            ...versionWrite, id: DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, title: 'Keep tested version', description: 'Keep the chosen version for the tested audience, including any device, referral source or campaign selection.',
            path: deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1), cliPath: ['deployments', 'versions', 'keep'],
            inputSchema: DeploymentVersionKeepInputV1Schema, outputSchema: DeploymentVersionWriteResultV1Schema,
        }), approvalScope: 'environment' as const },
        { ...homeDomainActionRow({
            ...versionWrite, id: DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, title: 'Turn off deployment version', description: 'Turn off deployment version',
            path: deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1), cliPath: ['deployments', 'versions', 'turn-off'],
            inputSchema: DeploymentVersionTurnOffInputV1Schema, outputSchema: DeploymentVersionWriteResultV1Schema,
        }), approvalScope: 'environment' as const },
        { ...homeDomainActionRow({
            ...versionWrite, id: DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, title: 'Change deployment version audience', description: 'Set who gets a version using audience rules, including app groups or a visitor selection by device, referral source or campaign.',
            path: deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1), cliPath: ['deployments', 'versions', 'set-audience'],
            inputSchema: DeploymentVersionSetAudienceInputV1Schema, outputSchema: DeploymentVersionWriteResultV1Schema,
        }), approvalScope: 'environment' as const },
        { ...homeDomainActionRow({
            ...versionWrite, id: DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1, title: 'Move a feature flag step',
            description: 'Go back to the previous audience or on to the next saved step of a feature flag.',
            path: deploymentVersionWriteHttpPathV1(DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1), cliPath: ['deployments', 'versions', 'move-step'],
            inputSchema: DeploymentVersionMoveStepInputV1Schema, outputSchema: DeploymentVersionWriteResultV1Schema,
        }), approvalScope: 'environment' as const },
        homeDomainActionRow({
            id: DEPLOYMENT_VERSION_ASK_ACTION_ID_V1, title: 'Ask who can change a flag or test',
            description: 'Ask about a feature flag or test in an Environment where you may not deploy. Everybody who may deploy there gets one line in the Inbox. You can ask again after one day.',
            safety: 'safe', sideEffectClass: 'write', changesAccount: true, returnsContent: 'none',
            approval: { result: 'none' }, preservePathFieldsInBody: true,
            path: DEPLOYMENT_VERSION_ASK_HTTP_PATH_V1, cliPath: ['deployments', 'versions', 'ask'],
            inputSchema: DeploymentVersionAskInputV1Schema, outputSchema: DeploymentVersionAskResultV1Schema,
        }),
        homeDomainActionRow({
            id: DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, title: 'List deployment versions',
            description: 'Read saved versions in the selected Project’s deployment Environments.',
            safety: 'safe', sideEffectClass: 'read', returnsContent: 'none', approval: { result: 'required' },
            path: DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, cliPath: ['deployments', 'versions', 'list'],
            inputSchema: DeploymentVersionListInputV1Schema, outputSchema: DeploymentVersionListResultV1Schema,
        }),
    ] as const;
}
