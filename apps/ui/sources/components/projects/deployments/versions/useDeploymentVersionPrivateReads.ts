import * as React from 'react';
import { z } from 'zod';
import { DeploymentActionFailureV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import {
    DEPLOYMENT_VERSION_AUDIENCE_CHOICES_HTTP_PATH_V1, DEPLOYMENT_VERSION_EXPLANATION_HTTP_PATH_V1,
    DEPLOYMENT_VERSION_HISTORY_HTTP_PATH_V1, DEPLOYMENT_VERSION_NOTICE_PREFERENCES_HTTP_PATH_V1, DeploymentVersionAudienceChoicesV1Schema,
    DeploymentVersionExplanationV1Schema, DeploymentVersionHistoryResultV1Schema, DeploymentVersionNoticePreferencesResultV1Schema,
    type DeploymentVersionNoticeChoicesV1Schema,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { requestHomeDomain } from '@/sync/api/home/homeServerActionTransport';
import { homeDomainActionFailureFromDomainFailure, homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { settleDeploymentVersionActionResult } from './deploymentVersionActionResult';
import type { DeploymentVersionEffectResult, DeploymentVersionHistoryView } from './deploymentVersionViews';

type ReadState<T> = Readonly<{
    status: 'loading' | 'ready' | 'denied' | 'unavailable';
    data: T | null;
    code: string | null;
}>;
const loading: ReadState<never> = { status: 'loading', data: null, code: null };
const unavailable: ReadState<never> = { status: 'unavailable', data: null, code: 'action_account_scope_changed' };
const NO_GROUPS: readonly { id: string; name: string }[] = [];
const NO_HISTORY: DeploymentVersionHistoryView[] = [];

function requestPrivateVersion<T>(lifetime: ServerAccountScopeLifetime, path: string, input: Readonly<Record<string, unknown>>, schema: z.ZodType<T>, effect: 'read' | 'write', signal?: AbortSignal) {
    const serverId = getServerProfileById(lifetime.scope.serverId)?.serverIdentityId ?? lifetime.scope.serverId;
    return requestHomeDomain<T, string>({
        scope: lifetime.scope, path, input: { ...input, serverId }, schema, effect, signal,
        errorSchema: { safeParse: error => {
            const parsed = DeploymentActionFailureV1Schema.safeParse({ ok: false, error });
            return parsed.success ? { success: true, data: parsed.data.error } : { success: false };
        } },
    });
}

function usePrivateVersionRead<T>(
    lifetime: ServerAccountScopeLifetime | null,
    environmentId: string | null,
    route: string,
    serializedInput: string,
    schema: z.ZodType<T>,
    revision?: number,
    /** What to ask instead of a Home that doesn't know the newer options, newest first. */
    olderInputs?: string,
): ReadState<T> & { retry(): void } {
    const [attempt, retry] = React.useReducer((previous: number) => previous + 1, 0);
    type Result = {
        lifetime: ServerAccountScopeLifetime;
        path: string;
        serializedInput: string;
        revision: number | undefined;
        attempt: number;
        state: ReadState<T>;
    };
    const [result, setResult] = React.useState<Result>();
    const path = environmentId && route.replace(':environmentId', encodeURIComponent(environmentId));
    React.useEffect(() => {
        if (!lifetime?.isCurrent() || !path) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const settle = (state: ReadState<T>) => {
            if (controller.signal.aborted || !lifetime.isCurrent()) return;
            setResult(previous => ({
                lifetime, path, serializedInput, revision, attempt,
                state: state.status !== 'ready' && revision !== undefined && previous?.lifetime === lifetime
                    && previous.path === path && previous.serializedInput === serializedInput
                    ? { ...state, data: previous.state.data } : state,
            }));
        };
        const read = async () => {
            let response = await requestPrivateVersion(lifetime, path, JSON.parse(serializedInput), schema, 'read', controller.signal);
            for (const input of olderInputs === undefined ? [] : JSON.parse(olderInputs)) {
                if (response.ok || controller.signal.aborted || homeDomainFailureCode(response.failure) !== 'deployment_invalid') break;
                response = await requestPrivateVersion(lifetime, path, input, schema, 'read', controller.signal);
            }
            return response;
        };
        void read().then(response => {
            if (response.ok) return settle({ status: 'ready', data: response.value, code: null });
            const code = homeDomainFailureCode(response.failure);
            settle({ status: code === 'deployment_access_denied' ? 'denied' : 'unavailable', data: null, code });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [lifetime, path, serializedInput, schema, revision, attempt, olderInputs]);
    const previous = result?.lifetime === lifetime && result.path === path && result.serializedInput === serializedInput ? result : undefined;
    const state = !lifetime?.isCurrent() || !path ? unavailable
        : previous && previous.revision === revision && previous.attempt === attempt ? previous.state
            : revision !== undefined && previous ? { ...loading, data: previous.state.data } : loading;
    return { ...state, retry };
}

export function useDeploymentAudienceChoices(
    lifetime: ServerAccountScopeLifetime | null,
    { environmentId, revision }: Readonly<{ environmentId: string | null; revision: number }>,
) {
    const state = usePrivateVersionRead(lifetime, environmentId, DEPLOYMENT_VERSION_AUDIENCE_CHOICES_HTTP_PATH_V1, '{}',
        DeploymentVersionAudienceChoicesV1Schema, revision);
    return { status: state.status, code: state.code, groups: state.data?.groups ?? NO_GROUPS, retry: state.retry };
}

export function useDeploymentVersionExplanation(
    lifetime: ServerAccountScopeLifetime | null,
    { environmentId, key, path, team, personId, visitorId, groupIds }: Readonly<{
        environmentId: string | null; key: string; path: string; team?: boolean; personId?: string; visitorId?: string; groupIds?: readonly string[];
    }>,
) {
    return usePrivateVersionRead(lifetime, environmentId, DEPLOYMENT_VERSION_EXPLANATION_HTTP_PATH_V1,
        JSON.stringify({ key, path, team, personId, visitorId, groupIds }), DeploymentVersionExplanationV1Schema);
}

export function useDeploymentVersionHistory(
    lifetime: ServerAccountScopeLifetime | null,
    { environmentId, key, revision }: Readonly<{ environmentId: string | null; key: string; revision: number }>,
): { status: ReadState<never>['status']; code: string | null; items: DeploymentVersionHistoryView[]; retry(): void } {
    const state = usePrivateVersionRead(lifetime, environmentId, DEPLOYMENT_VERSION_HISTORY_HTTP_PATH_V1,
        JSON.stringify({ key, includeSteps: true, includeStepGuards: true }), DeploymentVersionHistoryResultV1Schema, revision,
        JSON.stringify([{ key, includeSteps: true }, { key }]));
    return { status: state.status, code: state.code, items: state.data?.items ?? NO_HISTORY, retry: state.retry };
}

type NoticeChoices = z.infer<typeof DeploymentVersionNoticeChoicesV1Schema>;

/** What this person wants to hear about one running test. A null address reads nothing. */
export function useDeploymentVersionNoticePreferences(
    lifetime: ServerAccountScopeLifetime | null,
    address: Readonly<{ environmentId: string; key: string; testId: string }> | null,
) {
    const environmentId = address?.environmentId ?? null, key = address?.key, testId = address?.testId;
    const { status, code, data, retry } = usePrivateVersionRead(lifetime, environmentId, DEPLOYMENT_VERSION_NOTICE_PREFERENCES_HTTP_PATH_V1,
        JSON.stringify({ environmentId, key, testId }), DeploymentVersionNoticePreferencesResultV1Schema);
    const save = React.useCallback(async (choices: NoticeChoices): Promise<DeploymentVersionEffectResult> => {
        const refuse = (errorCode: string) => settleDeploymentVersionActionResult({ ok: false, error: errorCode, errorCode }, async () => {});
        if (!lifetime?.isCurrent() || !environmentId) return refuse('deployment_unavailable');
        const response = await requestPrivateVersion(lifetime, DEPLOYMENT_VERSION_NOTICE_PREFERENCES_HTTP_PATH_V1.replace(':environmentId', encodeURIComponent(environmentId)),
            { environmentId, key, testId, choices }, DeploymentVersionNoticePreferencesResultV1Schema, 'write');
        retry();
        return response.ok ? { status: 'done' } : settleDeploymentVersionActionResult(homeDomainActionFailureFromDomainFailure('deployment.version.notices', response.failure), async () => {});
    }, [environmentId, key, lifetime, retry, testId]);
    return { status, code, choices: data?.choices ?? null, save };
}
