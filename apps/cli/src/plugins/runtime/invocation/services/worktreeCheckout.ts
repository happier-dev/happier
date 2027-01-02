import type { ActionExecutorContext } from '@happier-dev/protocol';
import { isManagedWorkspaceRefV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readProjectAccountRows, type ProjectAccountRowsInput } from '@/workspaces/projectAccountRows';
import { resolveWorkspaceRefById } from '@/workspaces/workspaceRefsV1';
import type { PluginInvocationServiceBinding, PluginInvocationServicesSeed } from './types';
import type { WorktreeEnvironmentServiceV1 } from '@happier-dev/plugin-sdk';

export type OpenWorktreeCheckout = (input: Readonly<{
    rootPath: string;
    context: ActionExecutorContext;
    signal: AbortSignal;
    retainCleanup?: PluginInvocationServicesSeed['retainCleanup'];
}>) => Promise<NonNullable<Awaited<ReturnType<NonNullable<WorktreeEnvironmentServiceV1['admitCheckout']>>>> | undefined>;

export function bindWorktreeCheckoutAdmission(input: Readonly<{
    machineId: string;
    seed: Pick<PluginInvocationServicesSeed, 'approvalContext' | 'signal' | 'retainCleanup' | 'authorizeWorkspaceWrite'>;
    binding: PluginInvocationServiceBinding;
    readAccount(): Promise<Readonly<{ account: ProjectAccountRowsInput; serverId: string; homeServerId: string; serverHttpBaseUrl: string }> | undefined>;
    readSessionWorkspaceRef?(workspaceId: string): Promise<WorkspaceRefV1>;
    openFilesystem: OpenWorktreeCheckout;
}>): NonNullable<NonNullable<PluginInvocationServicesSeed['worktreeEnvironment']>['admitCheckout']> {
    const readAccountWorkspaceRef = async (workspaceId: string) => {
        const { signal } = input.seed;
        const requester = await input.readAccount();
        if (!requester) return undefined;
        const { account, serverId, homeServerId, serverHttpBaseUrl } = requester;
        const { workspaceRefs } = await runWithServerHttpBaseUrl(serverHttpBaseUrl, () => readProjectAccountRows({
            ...account, serverId, signal, selection: { key: { kind: 'workspace-ref', serverId: homeServerId, id: workspaceId } },
        }));
        return resolveWorkspaceRefById(workspaceRefs, workspaceId, homeServerId);
    };
    return async ({ workspaceId, machineId, access }) => {
        const { approvalContext: context, signal, retainCleanup } = input.seed;
        signal.throwIfAborted();
        if (!context || input.machineId !== machineId) return undefined;
        const target = context.externalActionTarget;
        const targetMachineId = target ? target.kind === 'machine' ? target.machineId : undefined : context.machineAdmission?.machineId;
        if (targetMachineId !== machineId) return undefined;
        const capturedWorkspace = target?.kind === 'machine' ? target.project?.workspaceRefId : undefined;
        if (capturedWorkspace !== undefined && capturedWorkspace !== workspaceId) return undefined;
        const available = input.binding.worktreeCheckoutAccess;
        if (!available?.read || access === 'write' && (!available.write || context.workspaceWrites === 'deny')) {
            throw new PluginError({ code: 'access_denied', message: 'The Action lacks the required checkout access' });
        }
        const ref = await (input.readSessionWorkspaceRef
            ? input.readSessionWorkspaceRef(workspaceId) : readAccountWorkspaceRef(workspaceId));
        if (!ref || isManagedWorkspaceRefV2(ref) || ref.machineId !== machineId) return undefined;
        if (access === 'write' && context.workspaceWrites === 'ask') {
            if (!input.seed.authorizeWorkspaceWrite) {
                throw new PluginError({ code: 'access_denied', message: 'The checkout write needs approval' });
            }
            await input.seed.authorizeWorkspaceWrite();
            signal.throwIfAborted();
        }
        const checkout = await input.openFilesystem({ rootPath: ref.rootPath, context, signal, retainCleanup });
        if (!checkout) return undefined;
        const { readFiles, readFileRange, listDirectory, replaceFile, openReadTransfer } = checkout;
        return Object.freeze({ readFiles, readFileRange, listDirectory, ...(openReadTransfer ? { openReadTransfer } : {}),
            ...(access === 'write' && replaceFile ? { replaceFile } : {}) });
    };
}
