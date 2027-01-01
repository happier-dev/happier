import type { ActionExecutorDeps, ActionExecuteResult } from '@happier-dev/protocol/actions';
import { ActionExecuteFailureSchema, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionDeleteResultSchema } from '@happier-dev/protocol/sessions/control/contract';
import type { ApiMachineClient } from '@/api/apiMachine';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { createManagedSessionDirectories } from '@/session/creation/managedSessionDirectories';
import { prepareManagedSessionDirectoryRemovalAsMember } from '@/session/creation/memberSessionDirectoryRemoval';
import { requireProjectCheckoutRemovalOperation } from '@/workspaces/projectSetup/projectCheckoutRemoval';
import { logger } from '@/ui/logger';
import type { ProjectFiniteActionRuntime } from '@/workspaces/projectSetup/projectFiniteAction';

type SessionDelete = NonNullable<ActionExecutorDeps['sessionDelete']>;
export type NativeSessionDeleteRequest = Parameters<SessionDelete>[0] & Readonly<{
    sessionMetadata?: Readonly<Record<string, unknown>> | null;
}>;
const failure = (errorCode: string): ActionExecuteResult => ({ ok: false, errorCode, error: errorCode });

/** Consumes the original admitted deletion; Account authority is never reconstructed after DELETE. */
export function createNativeSessionDeleteAction(input: Readonly<{
    machineId: string;
    ingress: RpcHandlerContext;
    resolveRuntime(ingress: RpcHandlerContext): Promise<ProjectFiniteActionRuntime | null>;
    isSessionActive(sessionId: string): Promise<boolean>;
    waitForSessionStop?(sessionId: string): Promise<void>;
    retireRequesterCustody(sessionId: string): Promise<boolean>;
    stopLinksOfFolder?(directory: string): Promise<void>;
    nativeOperationRuntime: Pick<ApiMachineClient, 'prepareNativeOperation' | 'readMemberFolderOwner'>;
}>): (request: NativeSessionDeleteRequest) => Promise<ActionExecuteResult> {
    return async request => {
        const operation = requireProjectCheckoutRemovalOperation({ ...request.context,
            actionRequestId: request.context.actionRequestId ?? undefined,
            resumeActionRequest: request.context.resumeActionRequest === true ? true : undefined });
        let runtime: Promise<ProjectFiniteActionRuntime | null> | undefined;
        let memberRuntime: Pick<ProjectFiniteActionRuntime, 'requesterIdentity' | 'agentIsolation'> | undefined;
        const directories = createManagedSessionDirectories({
            resolveProjectRuntime: async ingress => {
                const installed = await (runtime ??= input.resolveRuntime(ingress));
                return installed && memberRuntime ? { ...installed, ...memberRuntime } : installed;
            },
        });
        let prepared: Awaited<ReturnType<typeof directories.prepareForSessionDeletion>> | undefined;
        try {
            const result = await request.deleteFromHome(async () => {
                // Cleanup can still own the checkout after the failed runner exits.
                await input.waitForSessionStop?.(request.input.sessionId);
                // A tracked successor must enter the original reviewed Stop child too.
                if (await input.isSessionActive(request.input.sessionId)) return failure('session_active');
                if (prepared) return undefined;
                prepared = await directories.prepareForSessionDeletion({ sessionId: request.input.sessionId,
                    sessionMetadata: request.sessionMetadata,
                    removalContext: { ingress: input.ingress, context: request.context, operation, skipCleanup: request.input.skipCleanup },
                    async prepareMemberDirectory(directory, prepareRemoval) {
                        return prepareManagedSessionDirectoryRemovalAsMember({ nativeOperationRuntime: input.nativeOperationRuntime,
                            ingress: input.ingress, operation, directory, async prepareRemoval(reads, member) {
                                memberRuntime = member;
                                try { await prepareRemoval(reads); } finally { memberRuntime = undefined; }
                            } });
                    },
                });
                // Home can report active once more; never replay prepared teardown.
                return undefined;
            }, request.sessionMetadata);
            if (!result.ok) return result;
            const deleted = SessionDeleteResultSchema.safeParse(result.result);
            if (!deleted.success) return result; // A Stop approval can still be pending.

            if (prepared) {
                for (const directory of prepared.directories) {
                    // A link that couldn't be ended here stays visible in its Project; the folder still goes in one step.
                    await input.stopLinksOfFolder?.(directory).catch(error => {
                        logger.warn('[SESSION DELETE] Could not end the sync of the deleted Session folder', { sessionId: request.input.sessionId, error });
                    });
                }
                let removals;
                try { removals = await prepared.remove(); }
                catch (error) {
                    logger.warn('[SESSION DELETE] Could not remove the deleted Session folder', { sessionId: request.input.sessionId, error });
                    return { ...result, result: { ...deleted.data, filesNotRemoved: { machineId: input.machineId } } };
                }
                for (const removal of removals) {
                    try { removal.settle('deleted'); }
                    catch (error) {
                        logger.warn('[SESSION DELETE] Could not settle the removed Session folder', { sessionId: request.input.sessionId, error });
                    }
                }
            }
            try {
                if (!await input.retireRequesterCustody(request.input.sessionId)) {
                    logger.warn('[SESSION DELETE] Could not retire requester custody', { sessionId: request.input.sessionId });
                }
            } catch (error) {
                logger.warn('[SESSION DELETE] Could not retire requester custody', { sessionId: request.input.sessionId, error });
            }
            return result;
        } catch (error) {
            const errorCode = readActionErrorCodeV1(error) ?? 'session_directory_unavailable';
            const details = error && typeof error === 'object' && 'details' in error ? error.details : undefined;
            const parsed = ActionExecuteFailureSchema.safeParse({ ok: false, errorCode, error: errorCode,
                ...(details === undefined ? {} : { details }) });
            return parsed.success ? parsed.data : failure(errorCode);
        } finally {
            await prepared?.dispose().catch(error => {
                logger.warn('[SESSION DELETE] Could not dispose of prepared Session directory removal', { sessionId: request.input.sessionId, error });
            });
        }
    };
}
