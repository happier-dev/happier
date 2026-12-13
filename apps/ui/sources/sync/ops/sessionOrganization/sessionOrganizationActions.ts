import type { SetSessionPinRequest } from '@happier-dev/protocol/sessions/organization/mutations';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { getStorage } from '@/sync/domains/state/storageStore';
import { normalizeSessionAddress } from '@/sync/domains/session/sessionAddress';
import { resolveSessionAddressFromLocalState } from '@/sync/domains/session/resolveSessionAddressFromLocalState';
import { projectSingleSessionActionResult } from './sessionOrganizationBatch';

let execute: ReturnType<typeof createFrontDoorActionExecute> | null = null;

const sessionNotSelected = { ok: false as const, errorCode: 'session_not_selected', error: 'Session Home is unavailable or ambiguous' };

/** Personal organization intent crosses shared Action admission and the captured Account writer. */
export const sessionOrganizationActions = {
    /** One section batch for Sessions of one Home; each Session reports its own result. */
    setSections(sessionIds: readonly string[], sectionId: string | null, options: Readonly<{
        serverId: string;
        expectedAccountId: string;
    }>) {
        execute ??= createFrontDoorActionExecute();
        return execute('session.folder.set', { sessionIds: [...sessionIds], folderId: sectionId }, {
            surface: 'ui', serverId: options.serverId, expectedAccountId: options.expectedAccountId,
        });
    },
    async setSection(sessionId: string, sectionId: string | null, options: Readonly<{
        serverId: string;
        expectedAccountId: string;
    }>) {
        const address = normalizeSessionAddress(options.serverId, sessionId);
        if (!address) return sessionNotSelected;
        return projectSingleSessionActionResult(await sessionOrganizationActions.setSections([address.sessionId], sectionId,
            { serverId: address.serverId, expectedAccountId: options.expectedAccountId }));
    },
    /** Section definitions (create, rename/icon, remove) through the same Action admission as agents. */
    editSection(actionId: 'session.folders.create' | 'session.folders.update' | 'session.folders.delete',
        input: Readonly<Record<string, unknown>>, options: Readonly<{ serverId: string; expectedAccountId: string }>) {
        execute ??= createFrontDoorActionExecute();
        return execute(actionId, input, { surface: 'ui', serverId: options.serverId, expectedAccountId: options.expectedAccountId });
    },
    /** Archives a section's exact membership; each member keeps its own archive policy. */
    archiveSection(sectionId: string, options: Readonly<{ serverId: string; expectedAccountId: string }>) {
        execute ??= createFrontDoorActionExecute();
        return execute('session.folders.archive', { folderId: sectionId }, { surface: 'ui', serverId: options.serverId, expectedAccountId: options.expectedAccountId });
    },
    /** One pin batch for Sessions of one Home; each Session reports its own result. */
    setPins(sessionIds: readonly string[], pinned: boolean, options: Readonly<{
        serverId: string;
        surface?: SetSessionPinRequest['surface'];
        sortKey?: string | null;
    }>) {
        execute ??= createFrontDoorActionExecute();
        return execute('session.organization.pin.set', {
            sessionIds: [...sessionIds], pinned,
            ...(options.surface === undefined ? {} : { surface: options.surface }),
            ...(options.sortKey === undefined ? {} : { sortKey: options.sortKey }),
        }, { surface: 'ui', serverId: options.serverId });
    },
    async setPin(sessionId: string, pinned: boolean, options?: Readonly<{
        serverId?: string | null;
        surface?: SetSessionPinRequest['surface'];
        sortKey?: string | null;
    }>) {
        const address = options?.serverId === undefined
            ? resolveSessionAddressFromLocalState(getStorage().getState(), sessionId)
            : normalizeSessionAddress(options.serverId, sessionId);
        if (!address) return sessionNotSelected;
        return projectSingleSessionActionResult(await sessionOrganizationActions.setPins([address.sessionId], pinned, {
            serverId: address.serverId,
            ...(options?.surface === undefined ? {} : { surface: options.surface }),
            ...(options?.sortKey === undefined ? {} : { sortKey: options.sortKey }),
        }));
    },
};
