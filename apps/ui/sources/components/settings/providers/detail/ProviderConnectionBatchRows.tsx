import * as React from 'react';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ProviderBatchRequestV1Schema, type ProviderBatchJobV1, type ProviderBatchResultsV1 } from '@happier-dev/protocol/providers/contributions';
import { PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1 as actionByOperation } from '@happier-dev/protocol/providers/providerActionIdsV1';

import { createActionInputForm, readActionInputSchemaIssue } from '@/components/plugins/actions/actionInputForm';
import { presentActionInputForm } from '@/components/plugins/actions/presentActionInputForm';
import { ProviderErrorItems } from '@/components/settings/providers/ProviderErrorItems';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { Item } from '@/components/ui/lists/Item';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import type { useProviderActionClient } from '@/providers/actions/useProviderActionClient';
import { t } from '@/text';

type RunBatch = ReturnType<typeof useProviderActionClient>['runProviderBatch'];
type BatchInput = Parameters<RunBatch>[0]['input']['batch'];
type Result = Awaited<ReturnType<RunBatch>>;
type VendorRefusal = Extract<Result, { status: 'vendor_refused' }>;

export function ProviderConnectionBatchRows({ connectionId, machineId, serverId, runBatch }: Readonly<{
    connectionId: string;
    machineId: string;
    serverId: string;
    runBatch: RunBatch;
}>) {
    const [batch, setBatch] = React.useState<ProviderBatchJobV1 | null>(null);
    const [results, setResults] = React.useState<ProviderBatchResultsV1 | null>(null);
    const [failure, setFailure] = React.useState<Readonly<{ vendor: VendorRefusal }> | Readonly<{ error: unknown }> | null>(null);
    const [pending, setPending] = React.useState(false);
    const mounted = React.useRef<AbortController | null>(null);
    const inFlight = React.useRef(false);
    React.useEffect(() => {
        const controller = new AbortController();
        mounted.current = controller;
        return () => { controller.abort(); mounted.current = null; };
    }, []);

    const execute = async (input: BatchInput): Promise<Result | null> => {
        const signal = mounted.current?.signal;
        if (!signal || signal.aborted || inFlight.current) return null;
        const invoke = (operation: BatchInput) => runBatch({ serverId, input: { machineId, connectionId, batch: operation } },
            operation.operation === 'status' || operation.operation === 'results' ? { signal } : undefined);
        inFlight.current = true;
        setPending(true);
        setFailure(null);
        try {
            const result = await invoke(input);
            if (signal.aborted) return null;
            if (result.status === 'success') {
                if ('batch' in result) {
                    if (result.batch.id !== batch?.id) setResults(null);
                    setBatch(result.batch);
                } else setResults(result.results);
            } else if (result.status === 'vendor_refused') {
                setFailure({ vendor: result });
                if (input.operation === 'cancel' && (result.httpStatus === 403 || result.httpStatus === 409)) {
                    // The vendor owns cancellation readiness. Keep its refusal beside the refreshed state.
                    const latest = await invoke({ operation: 'status', batchId: input.batchId });
                    if (!signal.aborted && latest.status === 'success' && 'batch' in latest) setBatch(latest.batch);
                }
            } else setFailure({ error: result.error });
            return result;
        } catch (error) {
            if (!signal.aborted) setFailure(previous => previous ?? { error });
            return null;
        } finally {
            inFlight.current = false;
            if (!signal.aborted) setPending(false);
        }
    };

    function openForm(operation: 'submit' | 'status') {
        const signal = mounted.current?.signal;
        if (!signal || signal.aborted || inFlight.current) return;
        const actionId = actionByOperation[operation];
        const spec = getActionSpec(actionId);
        const hints = spec.inputHints;
        if (!hints) return;
        const form = createActionInputForm({
            presentation: { title: spec.title, description: spec.description ?? null, inputHints: {
                ...hints, fields: hints.fields.filter(field => field.path.startsWith('batch.')),
            } },
            initialInput: { connectionId, machineId, batch: { operation, ...(operation === 'status' && batch ? { batchId: batch.id } : {}) } },
            signal,
            submit: async candidate => {
                const input = ProviderBatchRequestV1Schema.parse(candidate);
                const result = await execute(input.batch);
                if (result?.status === 'success') return { ok: true, result };
                if (result?.status === 'vendor_refused') return { ok: false, code: String(result.httpStatus), ...(result.error ? { message: result.error.message } : {}) };
                if (result?.status === 'error') return { ok: false, code: result.error.code };
                return { ok: false };
            },
        });
        presentActionInputForm({ form, signal, actionId, validateInput: candidate =>
            readActionInputSchemaIssue(spec.inputSchema, candidate) });
    }

    const nextCursor = results?.nextCursor;
    return <>
        <Item testID="provider-batch-submit" title={getActionSpec(actionByOperation.submit).title} disabled={pending} onPress={() => openForm('submit')} />
        <Item testID="provider-batch-status" title={getActionSpec(actionByOperation.status).title} disabled={pending} onPress={() => openForm('status')} />
        {batch ? <>
            <Item testID="provider-batch-progress" mode="info" title={batch.id} subtitle={batch.model}
                detail={`${batch.state} · ${batch.requestCounts.completed} / ${batch.requestCounts.total}`} />
            <Item testID="provider-batch-results" title={getActionSpec(actionByOperation.results).title} disabled={pending}
                onPress={() => { void execute({ operation: 'results', batchId: batch.id }); }} />
            {batch.cancelAvailable ? <Item testID="provider-batch-cancel" title={getActionSpec(actionByOperation.cancel).title} disabled={pending}
                onPress={() => { void execute({ operation: 'cancel', batchId: batch.id }); }} /> : null}
        </> : null}
        {results ? <SectionContentRow>
            <CodeBlockView code={JSON.stringify(results.rows, null, 2)} language="json" showCopyButton selectable wrap />
        </SectionContentRow> : null}
        {batch && nextCursor ? <Item testID="provider-batch-more-results" title={t('common.next')} disabled={pending}
            onPress={() => { void execute({ operation: 'results', batchId: batch.id, cursor: nextCursor }); }} /> : null}
        {failure && 'error' in failure ? <ProviderErrorItems error={failure.error} layout="inline" /> : null}
        {failure && 'vendor' in failure ? <Item mode="info" title={`${t('common.error')} (${failure.vendor.httpStatus})`}
            subtitle={failure.vendor.error?.message} subtitleLines={0} /> : null}
    </>;
}
