import * as React from 'react';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { Button, ErrorState, LoadingState, Metadata, Text, defineUiSurface, useExecutePluginAction, usePluginTranslation, useTabPanelActivity } from '@happier-dev/plugin-ui';
import { TriageDetailInstance, TriageDetailPanel, TriageDetailStory, TriageSourceCommentComposer, projectTriageSourceWriteSettlementV1,
    useTriageDetailRequest, useTriageIssueCommentOffer, type TriageIssueCommentOfferV1 } from '@happier-dev/triage-sources/ui';
import { TriageDetailSurfaceInputV1Schema, TriageSourceConnectedAccountInputsV1, describeTriageSourceFailureV1, type TriageDetailSurfaceInputV1 } from '@happier-dev/triage-protocol/v1';
import { JIRA_ACTIONS, JIRA_PLUGIN_ID } from '../contracts.js';
import { JiraDetailResultSchema, JiraOverviewSchema, type JiraDetailResult } from '../source/detailContract.js';

const action = { pluginId: JIRA_PLUGIN_ID, localId: JIRA_ACTIONS.detail };
const commentAction = { pluginId: JIRA_PLUGIN_ID, localId: JIRA_ACTIONS.comment };
const detailUnavailable = { kind: 'failed', failure: { class: 'transient', code: 'jira/detailUnavailable' } } as const;

function buildJiraComment(request: ReturnType<typeof useTriageDetailRequest>, body: string) {
    const entry = TriageSourceConnectedAccountInputsV1.get.safeParse({ v: 1, ...request });
    return entry.success ? { entry: entry.data, body } : null;
}

function useJiraIssueCommentOffer(request: ReturnType<typeof useTriageDetailRequest>): void {
    const { execute: post } = useExecutePluginAction(commentAction);
    const { execute: read } = useExecutePluginAction(action);
    const offer = React.useMemo<TriageIssueCommentOfferV1>(() => ({
        sourceName: 'Jira',
        prepare(body) {
            const prepared = buildJiraComment(request, body);
            if (prepared === null) return null;
            return {
                async post(signal) {
                    return projectTriageSourceWriteSettlementV1(await post(prepared, { signal }));
                },
                async find(signal) {
                    const execution = await read({ ...prepared.entry, commentLookup: { body } }, { signal });
                    const parsed = execution.status === 'success' ? JiraDetailResultSchema.safeParse(execution.result) : null;
                    return parsed?.success && parsed.data.kind === 'commentLookup' ? parsed.data.found : 'unknown';
                },
            };
        },
    }), [post, read, request]);
    useTriageIssueCommentOffer(offer);
}

function Overview({ input }: { input: TriageDetailSurfaceInputV1 }): React.ReactElement {
    const text = usePluginTranslation();
    const request = useTriageDetailRequest(input);
    useJiraIssueCommentOffer(request);
    const overview = JiraOverviewSchema.safeParse(input.detailData);
    const hasOverview = overview.success;
    const { active, activeSignal } = useTabPanelActivity();
    const { execute } = useExecutePluginAction(action);
    const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
    const [settled, setSettled] = React.useState<{ request: typeof request; result: JiraDetailResult }>();
    const currentSignal = React.useRef<AbortSignal | null>(null);
    const readDetail = React.useCallback(async (signal: AbortSignal): Promise<JiraDetailResult> => {
        try {
            const execution = await execute({ v: 1, ...request }, { signal });
            const parsed = execution.status === 'success' ? JiraDetailResultSchema.safeParse(execution.result) : undefined;
            return parsed?.success && parsed.data.kind !== 'commentLookup' ? parsed.data : detailUnavailable;
        } catch {
            return detailUnavailable;
        }
    }, [execute, request]);

    React.useEffect(() => {
        if (!active || activeSignal.aborted) return;
        const controller = new AbortController();
        const abort = () => controller.abort();
        currentSignal.current = controller.signal;
        activeSignal.addEventListener('abort', abort);
        if (!hasOverview) {
            void readDetail(controller.signal).then(result => {
                if (!controller.signal.aborted) setSettled({ request, result });
            });
        }
        return () => { activeSignal.removeEventListener('abort', abort); controller.abort(); };
    }, [active, activeSignal, attempt, hasOverview, readDetail, request]);

    const refreshFirstPage = async () => {
        const signal = currentSignal.current;
        if (signal === null || signal.aborted) return false;
        const result = await readDetail(signal);
        if (signal.aborted || result.kind !== 'detail') return false;
        if (!hasOverview) setSettled({ request, result });
        return true;
    };
    const result = overview.success ? overview.data : settled?.request === request ? settled.result : undefined;
    if (!result || ('kind' in result && result.kind === 'commentLookup')) return <LoadingState title={text('plugins.jira.detail.loading', 'Reading Jira issue')} />;
    if (!('body' in result)) return <ErrorState title={describeTriageSourceFailureV1(result.failure, text('plugins.jira.detail.unavailable', 'Jira issue unavailable'), text)}
        action={<Button variant="secondary" title={text('plugins.jira.detail.retry', 'Retry')} onPress={retry} />} />;

    const webUrl = input.observation.locator.webUrl;
    return <TriageDetailStory>
        <Text value={result.body || text('plugins.jira.detail.noDescription', 'No description')} />
        <Metadata entries={result.fields} />
        <TriageSourceCommentComposer action={commentAction} sourceName="Jira" refreshFirstPage={refreshFirstPage} {...(webUrl === undefined ? {} : { sourceUrl: webUrl })}
            {...(input.observation.locator.displayPath === undefined ? {} : { destination: input.observation.locator.displayPath })}
            buildInput={body => buildJiraComment(request, body)} internal={{ anchor: input.observation.entryRef }} />
    </TriageDetailStory>;
}
function JiraDetail(context: RenderContext): React.ReactElement {
    const text = usePluginTranslation();
    const parsed = TriageDetailSurfaceInputV1Schema.safeParse(context.launchInput);
    if (!parsed.success) return <ErrorState title={text('plugins.jira.detail.unavailable', 'Jira issue unavailable')} />;
    return <TriageDetailInstance scrollOwner={parsed.data.panelScrollOwner}><TriageDetailPanel scrollOwner={parsed.data.panelScrollOwner} panel={parsed.data.panel ?? 'overview'} ariaLabel="Jira"
        panels={{ overview: <Overview input={parsed.data} /> }} /></TriageDetailInstance>;
}
export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(JiraDetail);
