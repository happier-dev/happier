import * as React from 'react';
import type { PromptLinkOffer } from '@/components/appShell/workspace/promptLinkParams';
import { useFocusEffect } from 'expo-router/build/react-navigation/native/index';

import {
    mergeNewSessionHostParams,
    type NewSessionEmbeddedHost,
    type NewSessionHostDraftEntry,
    type NewSessionHostParams,
} from './newSessionHost';
import { useResolveNewSessionOrdinaryEntryRoute } from './newSessionOrdinaryEntryRoute';
import { resolveNewSessionDraftRouteIdentity } from './newSessionDraftRouteIdentity';
import {
    clearOrdinaryNewSessionPickerOrigin,
    readOrdinaryNewSessionPickerOrigin,
    subscribeNewSessionPickerReturns,
    takeNewSessionPickerReturn,
} from './newSessionPickerReturns';

function paramsForDraft(entry: NewSessionHostDraftEntry): NewSessionHostParams {
    return entry.draftOrigin ? { draftId: entry.draftId, draftOrigin: entry.draftOrigin } : { draftId: entry.draftId };
}

/**
 * The state an embedding page keeps for its New Session surface: the params the route
 * would otherwise hold, starting on a contextual draft or Home's ordinary-entry draft, and
 * the intent signal that lets closed chips stay RPC-free until the person reaches for them.
 *
 * After the surface hands its draft to a created session, the next time the page is focused it
 * starts a fresh draft with the same context, so returning never shows the draft already launched.
 */
export function useNewSessionEmbeddedHostState(initialParams?: NewSessionHostParams, options?: Readonly<{
    renewOnHandOff?: boolean;
    receivePickerReturns?: boolean;
}>): Readonly<{
    host: NewSessionEmbeddedHost;
    markDemanded: () => void;
    replaceParams: (params: NewSessionHostParams, promptLink?: PromptLinkOffer | null) => void;
}> {
    const resolveOrdinaryEntry = useResolveNewSessionOrdinaryEntryRoute();
    // Contextual embeds start a separate draft; ordinary Home keeps its remembered entry.
    // These are local navigation params, not a persisted draft write or machine demand.
    const freshParams = React.useCallback((): NewSessionHostParams => initialParams
        ? { ...initialParams, draftId: resolveNewSessionDraftRouteIdentity({ routeDraftId: undefined }).draftId }
        : paramsForDraft(resolveOrdinaryEntry({ forceFresh: true })), [initialParams, resolveOrdinaryEntry]);
    // The page's ordinary composer (not the shell's renewing dock) comes back to the draft that opened a picker.
    const ordinaryPage = !initialParams && options?.renewOnHandOff !== true;
    const [{ params, promptLink }, setEntry] = React.useState<Readonly<{
        params: NewSessionHostParams;
        promptLink: PromptLinkOffer | null;
    }>>(() => ({
        params: startingParams(),
        promptLink: null,
    }));
    function startingParams(): NewSessionHostParams {
        if (initialParams) return initialParams.draftId ? initialParams : freshParams();
        const pickerOrigin = ordinaryPage ? readOrdinaryNewSessionPickerOrigin() : null;
        return pickerOrigin ? { draftId: pickerOrigin, draftOrigin: 'ordinary' } : paramsForDraft(resolveOrdinaryEntry());
    }
    const replaceParams = React.useCallback((params: NewSessionHostParams, promptLink: PromptLinkOffer | null = null) => {
        setEntry({ params, promptLink });
    }, []);
    const [demanded, setDemanded] = React.useState(() => (
        ordinaryPage && readOrdinaryNewSessionPickerOrigin() === params.draftId
    ));
    const handedOffRef = React.useRef(false);
    const targetServerId = typeof initialParams?.spawnServerId === 'string' ? initialParams.spawnServerId : undefined;

    const setParams = React.useCallback((patch: Readonly<Record<string, unknown>>) => {
        setEntry((current) => {
            const params = mergeNewSessionHostParams(current.params, patch);
            return params === current.params ? current : { ...current, params };
        });
    }, []);
    const openDraft = React.useCallback((entry: NewSessionHostDraftEntry) => {
        replaceParams(initialParams
            ? { ...initialParams, draftId: entry.draftId }
            : paramsForDraft(entry));
    }, [initialParams, replaceParams]);
    const renewOnHandOff = options?.renewOnHandOff === true;
    const onHandedOff = React.useCallback(() => {
        if (renewOnHandOff) {
            handedOffRef.current = false;
            replaceParams(freshParams());
        } else {
            handedOffRef.current = true;
        }
    }, [freshParams, renewOnHandOff, replaceParams]);
    const markDemanded = React.useCallback(() => {
        setDemanded(true);
    }, []);

    // A picker result comes back to the composer whose draft opened the picker: while it is mounted, or when its pane
    // steps back to it (UI refinements ruling 2026-11-13 15:07Z).
    const draftId = typeof params.draftId === 'string' ? params.draftId : null;
    const receivePickerReturns = options?.receivePickerReturns !== false;
    React.useEffect(() => {
        if (!draftId || !receivePickerReturns) return;
        clearOrdinaryNewSessionPickerOrigin(draftId);
        const take = () => {
            const returned = takeNewSessionPickerReturn(draftId);
            if (returned) setEntry((current) => {
                if (current.params.draftId !== draftId) return current;
                const params = mergeNewSessionHostParams(current.params, returned);
                return params === current.params ? current : { ...current, params };
            });
        };
        take();
        return subscribeNewSessionPickerReturns(take);
    }, [draftId, receivePickerReturns]);

    useFocusEffect(React.useCallback(() => {
        if (!handedOffRef.current) return;
        handedOffRef.current = false;
        replaceParams(freshParams());
        if (ordinaryPage) setDemanded(false);
    }, [freshParams, ordinaryPage, replaceParams]));

    const host = React.useMemo<NewSessionEmbeddedHost>(() => ({
        params,
        promptLink,
        targetServerId,
        setParams,
        openDraft,
        onHandedOff,
        demanded,
    }), [demanded, onHandedOff, openDraft, params, promptLink, setParams, targetServerId]);

    return { host, markDemanded, replaceParams };
}
