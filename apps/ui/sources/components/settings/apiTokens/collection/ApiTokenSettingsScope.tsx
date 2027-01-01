import * as React from 'react';
import { useGlobalSearchParams, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { ACCOUNT_API_TOKENS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';

import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { useHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';

import {
    API_TOKEN_CREATE_RESUME_CLEARED_PARAMS,
    isApiTokenCreateResumeForActiveAccount,
    readApiTokenCreateResume,
} from '../apiTokenCreateResume';
import { createApiTokenSettingsController, type ApiTokenSettingsController } from '../apiTokenSettingsController';
import { showApiTokenCreateModal } from '../showApiTokenCreateModal';
import { useApiTokenExpiryRefresh } from '../useApiTokenExpiryRefresh';
import { useHasPrivateSavedCredentials } from '../usePrivateSavedCredentials';

const ApiTokenSettingsControllerContext = React.createContext<ApiTokenSettingsController | null>(null);
const ApiTokenSettingsNowContext = React.createContext<number | null>(null);

/**
 * One API token controller for the whole collection: the rail, the list page and every token detail
 * read the same list and share one create, edit and revoke lifecycle. It refreshes when the active
 * Account or Home changes, or the Home says its keys did, and retires with the collection.
 */
export const ApiTokenSettingsScope = React.memo(function ApiTokenSettingsScope(props: Readonly<{
    controller?: ApiTokenSettingsController;
    readOnMount?: boolean;
    /** The token list itself: opening it also tries again to remove what revoked tokens could still use. */
    retriesAccessRemoval?: boolean;
    children: React.ReactNode;
}>) {
    const ownedRef = React.useRef<ApiTokenSettingsController | null>(null);
    if (!props.controller && !ownedRef.current) ownedRef.current = createApiTokenSettingsController();
    const controller = props.controller ?? ownedRef.current!;
    const readTokens = React.useCallback(() => controller.getState().tokens, [controller]);
    const tokens = React.useSyncExternalStore(controller.subscribe, readTokens, readTokens);
    const nowMs = useApiTokenExpiryRefresh(tokens, useHostActivelyViewed(), controller);
    const activeServerAccountScope = useActiveServerAccountScope();
    // Only an Account with a privately kept credential has anything to ask for.
    const hasPrivateCredentials = useHasPrivateSavedCredentials();
    const retriesAccessRemoval = props.retriesAccessRemoval === true && hasPrivateCredentials;

    React.useEffect(() => {
        if (props.readOnMount !== false) void controller.refresh(retriesAccessRemoval ? { retryPrivateCredentialWithdrawals: true } : undefined);
    }, [activeServerAccountScope?.accountId, activeServerAccountScope?.serverId, controller, props.readOnMount, retriesAccessRemoval]);

    // A key stopped, changed, added or revoked elsewhere reaches every open list.
    const serverId = activeServerAccountScope?.serverId;
    React.useEffect(() => serverId ? subscribeHomeAccountChange((event) => {
        // The focused Home's consumed page carries the committed change after its socket wake.
        if (event.source === 'socket' && event.changesCatchUp) return;
        if (event.entityIds && !event.entityIds.includes(ACCOUNT_API_TOKENS_ACCOUNT_CHANGE_ENTITY_ID_V1)) return;
        void controller.refreshAfterChange();
    }, { serverIds: [serverId], reconnect: { readNotCurrent: () => controller.getState().listError !== null } }) : undefined, [controller, serverId]);

    React.useInsertionEffect(() => {
        if (props.controller) return undefined;
        return () => controller.retire();
    }, [controller, props.controller]);

    useResumeCreateFromRestore(controller);

    return (
        <ApiTokenSettingsControllerContext.Provider value={controller}>
            <ApiTokenSettingsNowContext.Provider value={nowMs}>
                {props.children}
            </ApiTokenSettingsNowContext.Provider>
        </ApiTokenSettingsControllerContext.Provider>
    );
});

/** The collection's controller. Only screens mounted inside `ApiTokenSettingsScope` call this. */
export function useApiTokenSettingsScopeController(): ApiTokenSettingsController {
    const controller = React.useContext(ApiTokenSettingsControllerContext);
    if (!controller) throw new Error('useApiTokenSettingsScopeController requires ApiTokenSettingsScope');
    return controller;
}

export function useApiTokenSettingsNow(): number {
    const nowMs = React.useContext(ApiTokenSettingsNowContext);
    if (nowMs === null) throw new Error('useApiTokenSettingsNow requires ApiTokenSettingsScope');
    return nowMs;
}

/** The enclosing collection's controller, or null for a page mounted on its own. */
export function useOptionalApiTokenSettingsScopeController(): ApiTokenSettingsController | null {
    return React.useContext(ApiTokenSettingsControllerContext);
}

const subscribeNothing = () => () => {};

/** What the enclosing collection's controller knows, or null for a page mounted on its own. */
export function useOptionalApiTokenSettingsState() {
    const controller = useOptionalApiTokenSettingsScopeController();
    const read = () => controller?.getState() ?? null;
    return React.useSyncExternalStore(controller?.subscribe ?? subscribeNothing, read, read);
}

type RouteParam = string | string[] | undefined;

/**
 * Restoring encryption access returns here with the complete create draft in the URL
 * (`apiTokenCreateResume`). The draft reopens only for the exact Account and Home it was started on;
 * any other arrival, or a draft that does not parse, drops the parameters. An embed's draft is
 * resumed by the embed create page itself.
 */
function useResumeCreateFromRestore(controller: ApiTokenSettingsController): void {
    const router = useRouter();
    const params = useGlobalSearchParams<Record<string, RouteParam>>();
    const activeServerAccountScope = useActiveServerAccountScope();
    const resumedRef = React.useRef(false);
    React.useEffect(() => {
        if (resumedRef.current || params.resumeCreate === undefined) return;
        resumedRef.current = true;
        const resume = readApiTokenCreateResume(params);
        if (resume && isApiTokenCreateResumeForActiveAccount(resume, {
            scope: activeServerAccountScope ?? null,
            server: getActiveServerSnapshot(),
        })) {
            controller.setCreateDraft(resume.draft);
            if (!resume.draft.embedConfig) showApiTokenCreateModal(controller);
        }
        router.setParams(API_TOKEN_CREATE_RESUME_CLEARED_PARAMS);
    }, [activeServerAccountScope, controller, params, router]);
}
