import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserCommandDispatchResultV1AnswerSchema } from '@happier-dev/protocol/browser/control/v1';
import { bindBrowserSurfaceSessionIdToAccountV1 } from '@happier-dev/protocol/browser/session/surfaceId';
import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import type { BrowserPlatformV1 } from '@happier-dev/protocol/browser/view/v1';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { createBrowserSurfaceSessionId } from '../surfaces/browserSurfaceDetailsTabModel';
import { browserViewDispatchFailure, browserViewUnavailable, settleBrowserViewOpen } from '../surfaces/settleBrowserViewOpen';
import { presentBrowserLoginImportSheet, type BrowserLoginImportDestination } from './BrowserLoginImportSheet';

export type SuiteSignInImportResult = Readonly<(
    | { kind: 'selected'; profileId: string }
    | { kind: 'closed' }
    | { kind: 'unavailable'; failure: ActionExecuteFailure }
) & { cleanupFailure?: ActionExecuteFailure }>;

type SheetOutcome = 'imported' | 'closed' | 'notShown';

const execute = createFrontDoorActionExecute();

/** Own just the ordinary Browser view lent to the shared login-import sheet. */
export async function importSuiteSignIns(input: Readonly<{
    scope: ServerAccountScope;
    machineId: string;
    platform: BrowserPlatformV1;
    target: BrowserViewTargetV1;
    profile: Pick<BrowserLoginImportDestination, 'profileId' | 'profileName'>;
}>): Promise<SuiteSignInImportResult> {
    const { scope, machineId, profile } = input;
    const browserSessionId = bindBrowserSurfaceSessionIdToAccountV1(
        createBrowserSurfaceSessionId(['login-import', randomUUID()]), scope.accountId,
    );
    const viewId = randomUUID();
    const context = {
        surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
        externalActionTarget: { kind: 'machine', machineId },
    } as const;
    const open = await execute('browser.view.open', {
        kind: 'openView', commandId: randomUUID(), browserSessionId, viewId, target: input.target,
        platform: input.platform, engineOverride: 'managed', profileId: profile.profileId, focus: false,
    }, context);
    if (!open.ok) return { kind: 'unavailable', failure: open };

    const opened = await settleBrowserViewOpen(open.result, { scope, machineId });
    const failure = ActionExecuteFailureSchema.safeParse(opened);
    if (failure.success) return { kind: 'unavailable', failure: failure.data };
    const dispatch = BrowserCommandDispatchResultV1AnswerSchema.safeParse(opened);
    if (!dispatch.success) return { kind: 'unavailable', failure: browserViewUnavailable() };
    if (dispatch.data.status === 'failed') {
        return { kind: 'unavailable', failure: browserViewDispatchFailure(dispatch.data.error) };
    }

    let cleanupFailure: ActionExecuteFailure | undefined;
    let outcome: SheetOutcome = 'notShown';
    try {
        outcome = await new Promise<SheetOutcome>(resolve => {
            const id = presentBrowserLoginImportSheet({ ...scope, machineId, browserSessionId, viewId, ...profile,
                ...(input.target.kind === 'externalUrl' ? { site: new URL(input.target.url).origin } : {}) },
                imported => resolve(imported ? 'imported' : 'closed'));
            if (!id) resolve('notShown');
        });
    } finally {
        const closed = await execute('browser.view.close', {
            kind: 'closeView', commandId: randomUUID(), browserSessionId, viewId,
        }, context);
        if (!closed.ok) cleanupFailure = closed;
        else {
            const result = BrowserCommandDispatchResultV1AnswerSchema.safeParse(closed.result);
            if (!result.success) cleanupFailure = browserViewUnavailable();
            else if (result.data.status === 'failed') cleanupFailure = browserViewDispatchFailure(result.data.error);
            else if (result.data.cleanupFailure) cleanupFailure = browserViewDispatchFailure(result.data.cleanupFailure.error);
        }
    }
    const cleanup = cleanupFailure ? { cleanupFailure } : {};
    if (outcome === 'closed') return { kind: 'closed', ...cleanup };
    return outcome === 'imported'
        ? { kind: 'selected', profileId: profile.profileId, ...cleanup }
        : { kind: 'unavailable', failure: browserViewUnavailable(), ...cleanup };
}
