import * as React from 'react';
import { ArtifactActionOutputSchemasV1, projectAnalyticsViewOptionsV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 } from '@happier-dev/protocol/artifacts/artifactListSelectionV1';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { z } from 'zod/mini';

import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { WorkflowReadingBindingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type HostedDataViewSelection = Readonly<{ artifactId: string; title: string }>;
/** A View whose number can be read again for any period. */
export type SavedReading = Readonly<{ title: string; binding: Extract<WorkflowReadingBindingV1, { rangeInput: string }> }>;
/** Where a saved number is counted: a whole Environment, or one page of it. */
export type SavedReadingPlace = Readonly<{ environmentId: string; page: string | null }>;
const DEFINITIONS_AT_ONCE = 10;
const placedInputsSchema = z.object({ selection: z.object({ source: z.object({ query: z.object({ input: z.object({
    environmentId: z.string(), filters: z.optional(z.array(z.object({ kind: z.string(), operator: z.optional(z.string()), value: z.optional(z.unknown()) }))),
}) }) }) }) });

/** Read from what the number is read with, so a saved number still says its place when nothing else of it was kept. */
export function readSavedReadingPlace(binding: WorkflowReadingBindingV1): SavedReadingPlace | null {
    const { data } = placedInputsSchema.safeParse(binding.inputs);
    if (!data) return null;
    const { environmentId, filters } = data.selection.source.query.input;
    return { environmentId, page: filters?.flatMap(({ kind, operator, value }) => kind === 'path' && operator === 'is' && typeof value === 'string' ? [value] : [])[0] ?? null };
}

/** The Account's saved Data Views, a page at a time; nothing is read before `loadPage`. */
export function useSavedDataViews(input: Readonly<{
    accountLifetime?: ServerAccountScopeLifetime | null;
    access?: 'readable' | 'owner';
    /** Only Views whose number can be read for any period: a list names no source, so each definition is opened. */
    readings?: boolean;
}>) {
    const { access, accountLifetime, readings } = input;
    const [page, setPage] = React.useState<Readonly<{
        items: readonly (HostedDataViewSelection & Partial<SavedReading & { place: SavedReadingPlace }>)[];
        nextCursor?: string;
    }> | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [loading, setLoading] = React.useState(false);
    const activeRead = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => activeRead.current?.abort(), [accountLifetime]);

    const loadPage = React.useCallback((nextCursor?: string) => {
        if (activeRead.current) return;
        const lifetime = accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : accountLifetime;
        if (!lifetime?.isCurrent()) { setFailed(true); return; }
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        activeRead.current = controller;
        setFailed(false);
        setLoading(true);
        void callWorkflowAction({
            actionId: 'artifact.list',
            input: { kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ...(nextCursor ? { cursor: nextCursor } : {}) },
            parseResult: ArtifactActionOutputSchemasV1['artifact.list'].parse,
            accountLifetime: lifetime,
            signal: controller.signal,
        }).then(async result => {
            const listed = projectAnalyticsViewOptionsV1(result, access ?? 'owner').map(({ value, label }) => ({ artifactId: value, title: label }));
            const items = readings ? await openReadings(listed, { accountLifetime: lifetime, signal: controller.signal }) : listed;
            if (controller.signal.aborted) return;
            setPage(previous => ({ items: nextCursor && previous ? [...previous.items, ...items] : items, nextCursor: result.nextCursor }));
        }, () => {
            if (!controller.signal.aborted) setFailed(true);
        }).finally(() => {
            retirement.dispose();
            activeRead.current = null;
            if (!controller.signal.aborted) setLoading(false);
        });
    }, [access, accountLifetime, readings]);

    return { views: page?.items ?? null, nextCursor: page?.nextCursor, failed, loading, loadPage };
}

async function openReadings(views: readonly HostedDataViewSelection[], operation: Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal: AbortSignal }>) {
    const { readDataViewReading } = await import('@/sync/domains/workflows/hostedDataViewAutomation');
    const found: (HostedDataViewSelection & SavedReading & { place?: SavedReadingPlace })[] = [];
    for (let start = 0; start < views.length; start += DEFINITIONS_AT_ONCE) {
        const opened = await Promise.all(views.slice(start, start + DEFINITIONS_AT_ONCE)
            .map(async view => ({ ...view, reading: await readDataViewReading(view.artifactId, operation) })));
        found.push(...opened.flatMap(({ reading, ...view }) => {
            if (!reading) return [];
            return [{ ...view, binding: reading, place: readSavedReadingPlace(reading) ?? undefined }];
        }));
    }
    return found;
}
