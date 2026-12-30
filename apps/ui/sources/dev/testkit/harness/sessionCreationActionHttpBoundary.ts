import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionExecuteFailureSchema } from '@happier-dev/protocol/actions';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { createAccountRoleActionExecutorV1 } from '@happier-dev/protocol/prompts/roles/accountRoleActions';
import type { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiActionAutomationPortV1 } from '@/sync/ops/actions/actionAutomations';
import { createUiProfileActionExecuteV1 } from '@/sync/ops/actions/profileActionDeps';
import { createUiSessionSpawnNewDirectoryApprovalPreflight } from '@/sync/ops/actions/sessionSpawnNewAction';
import { createUiAccountRoleSourceReader, readUiAccountRoleOverrides } from '@/sync/ops/roles/roleSources';
import { createActionExecutorBoundaryFixture } from '../fixtures/actionExecutorBoundary';
import { createExternalActionAccountHttpBoundary } from './externalActionAccountHttpBoundary';

type HttpBoundaryInput = Parameters<typeof createExternalActionAccountHttpBoundary>[0];
type OptionalInvocationInput = Extract<HttpBoundaryInput, { requesterInvocation: 'optional' }>;
type ReceivedRequest = Readonly<{
    input: unknown;
    remote: Parameters<OptionalInvocationInput['execute']>[1];
}>;

/** The installed HTTP carrier and receiving admission stay real; only the native creation effect is supplied by the test. */
export async function createSessionCreationActionHttpBoundary(params: Readonly<{
    account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
    machineId: string;
    machine?: HttpBoundaryInput['machine'];
    tokenEpoch: number;
    custodian?: HttpBoundaryInput['custodian'];
    /** The Machine rows a Project-file copy reads its source from. */
    readWorkspaceSyncSource?: HttpBoundaryInput['readWorkspaceSyncSource'];
    /** The parent Session's own list, as the Machine reads it before it starts one of its rows. */
    readPersonSessionCrewStart?: ActionExecutorDeps['readPersonSessionCrewStart'];
    prepareSessionSpawnNewInput: ActionExecutorDeps['prepareSessionSpawnNewInput'];
    sessionSpawnNew: ActionExecutorDeps['sessionSpawnNew'];
}>) {
    const { account } = params;
    const serverIdentityId = account.serverIdentityId;
    if (!serverIdentityId) throw new Error('Session creation fixture requires the published Home identity');
    const { encryption } = await account.resolveAccountEncryption();
    const receiver = createActionExecutor(createActionExecutorBoundaryFixture({
        prepareSessionSpawnNewInput: params.prepareSessionSpawnNewInput,
        ...(params.readPersonSessionCrewStart ? { readPersonSessionCrewStart: params.readPersonSessionCrewStart } : {}),
        actionAutomations: createUiActionAutomationPortV1(account),
        profileActionExecute: createUiProfileActionExecuteV1(account),
        roleActionExecute: createAccountRoleActionExecutorV1({
            readRoleSources: createUiAccountRoleSourceReader(account),
            readSettingsOverrides: signal => readUiAccountRoleOverrides(account, signal),
            generateId: () => crypto.randomUUID(),
        }),
        sessionSpawnNewDirectoryApprovalPreflight: createUiSessionSpawnNewDirectoryApprovalPreflight(account),
        sessionSpawnNew: params.sessionSpawnNew,
    }));
    const requests: ReceivedRequest[] = [];
    const boundary = await createExternalActionAccountHttpBoundary({
        serverUrl: account.endpointUrl, serverIdentityId, accountId: account.accountId,
        ...(encryption ? { encryption } : {}), machineId: params.machineId, machine: params.machine,
        actionId: 'session.spawn_new', tokenEpoch: params.tokenEpoch,
        ...(params.custodian ? { custodian: params.custodian, accessClass: 'full' } : {}),
        ...(params.readWorkspaceSyncSource ? { readWorkspaceSyncSource: params.readWorkspaceSyncSource } : {}),
        requesterInvocation: 'optional',
        execute: async (input, remote) => {
            requests.push({ input, remote });
            const invocation = remote.invocation;
            const result = await receiver.execute('session.spawn_new', input, {
                surface: invocation?.surface ?? 'ui', authority: invocation?.authority ?? 'present_user',
                actionCaller: invocation?.caller ?? { kind: 'host' },
                actionsSettings: (await account.readSettings()).actionsSettingsV1,
                presentUserConfirmation: invocation?.presentUserConfirmation,
                sessionCreationDefaults: invocation?.sessionCreationDefaults,
                serverId: serverIdentityId, serverIdentityId, runtimeAccountId: account.accountId,
                actionRequestId: remote.requestId, externalActionTarget: remote.target,
                externalActionExecutionAuthorization: remote.authorization,
                interactivePresentation: 'unavailable', ...(remote.signal ? { signal: remote.signal } : {}),
            });
            return result.ok ? result.result : result;
        },
        failure: result => {
            const parsed = ActionExecuteFailureSchema.safeParse(result);
            return parsed.success ? parsed.data : null;
        },
    });
    return { ...boundary, requests };
}
