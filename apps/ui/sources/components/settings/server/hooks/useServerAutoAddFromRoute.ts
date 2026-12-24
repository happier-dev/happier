import * as React from 'react';

import { t } from '@/text';
import type { ConnectHomeAtAddressResult } from '@/sync/ops/home/connectHomeAtAddress';
import {
    homeAddressQuestions,
    homeConnectFailureMessage,
} from '@/components/homes/add/homeConnectPresentation';
import { useHomeAddressConnection } from '@/components/homes/add/useHomeAddressConnection';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { isAbortError } from '@/sync/http/abortError';

type RouteHomeConnectionState = Readonly<{
    isConnecting: boolean;
    result: ConnectHomeAtAddressResult | null;
    error: string | null;
}>;

export function useServerAutoAddFromRoute(params: Readonly<{
    enabled: boolean;
    address: string | null | undefined;
    source: 'url' | 'manual' | 'notification';
    confirmInsecureHttp?: () => Promise<boolean>;
    confirmCanonicalUrl?: () => Promise<boolean>;
}>): RouteHomeConnectionState {
    const { connect, ready } = useHomeAddressConnection();
    const handledRef = React.useRef(false);
    const controllerRef = React.useRef<AbortController | null>(null);
    const mountedRef = React.useRef(true);
    const [state, setState] = React.useState<RouteHomeConnectionState>({
        isConnecting: false,
        result: null,
        error: null,
    });

    React.useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            controllerRef.current?.abort();
        };
    }, []);

    React.useEffect(() => {
        if (!ready || !params.enabled || !params.address || handledRef.current) return;
        handledRef.current = true;
        const address = params.address;
        const controller = new AbortController();
        controllerRef.current = controller;
        setState({ isConnecting: true, result: null, error: null });

        fireAndForget((async () => {
            const questions = homeAddressQuestions(controller.signal);
            let result: ConnectHomeAtAddressResult;
            try {
                result = await connect({
                    serverUrl: address,
                    source: params.source,
                    signal: controller.signal,
                    ...questions,
                    confirmInsecureHttp: params.confirmInsecureHttp ?? questions.confirmInsecureHttp,
                    confirmCanonicalUrl: params.confirmCanonicalUrl ?? questions.confirmCanonicalUrl,
                });
            } catch (error) {
                if (controller.signal.aborted || isAbortError(error)) {
                    if (mountedRef.current) setState({ isConnecting: false, result: null, error: null });
                    return;
                }
                throw error;
            }
            if (!mountedRef.current) return;
            const error = homeConnectFailureMessage(result);
            setState({ isConnecting: false, result, error });
        })(), {
            tag: 'useServerAutoAddFromRoute.autoAdd',
            onError: (error) => {
                if (!mountedRef.current) return;
                // The Action's typed refusal reaches the person as the same message the Add a Home sheet shows.
                const message = resolveActionExecutionErrorMessage(error, t('errors.operationFailed'));
                setState({ isConnecting: false, result: null, error: message });
            },
        });
    }, [connect, params, ready]);

    return state;
}
