import type { ServiceDatabaseFindingSealedReportV1 } from '@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1';
import type { CapturedDatabaseFindingV1, OpenServiceDatabaseFindingPublication,
    ServiceDatabaseFindingPublicationRequest, ServiceDatabaseFindingPublicationResult } from '@happier-dev/database-protocol';

export type ServiceDatabaseFindingPublicationCommand = ServiceDatabaseFindingPublicationRequest
    | (ServiceDatabaseFindingSealedReportV1 & Readonly<{ id: string }>);

type PublicationReply = ServiceDatabaseFindingPublicationResult | Readonly<{ kind: 'opened'; id: string }>;

export interface ServiceDatabaseFindingReporter {
    (finding: CapturedDatabaseFindingV1 | ServiceDatabaseFindingSealedReportV1): Promise<ServiceDatabaseFindingPublicationResult>;
    signal: AbortSignal;
}

export async function bindServiceDatabaseFindingPublication({
    request, send, serviceSignal, isConnected, subscribe,
}: Readonly<{
    request: OpenServiceDatabaseFindingPublication;
    send(request: OpenServiceDatabaseFindingPublication | ServiceDatabaseFindingPublicationCommand): Promise<PublicationReply | undefined>;
    serviceSignal: AbortSignal;
    isConnected(): boolean;
    subscribe(connect: () => void, disconnect: () => void): () => void;
}>): Promise<ServiceDatabaseFindingReporter | undefined> {
    if (serviceSignal.aborted) return;
    let proof: OpenServiceDatabaseFindingPublication | undefined = request;
    let id: string | undefined;
    let connection = 0;
    const lifetime = new AbortController();
    let reopening: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    function finishReopening() {
        const pending = reopening;
        reopening = undefined;
        pending?.resolve();
    }
    function end() {
        proof = undefined;
        id = undefined;
        unsubscribe();
        serviceSignal.removeEventListener('abort', stop);
        lifetime.abort();
        finishReopening();
    }
    function stop() {
        const closing = id;
        end();
        if (closing && isConnected()) void send({ kind: 'close', id: closing });
    }
    async function open() {
        if (!proof || !isConnected()) return;
        const openingConnection = connection;
        const result = await send(proof);
        if (connection !== openingConnection) return;
        if (!result) {
            finishReopening();
            return;
        }
        if (result.kind !== 'opened') {
            end();
            return;
        }
        if (proof) {
            id = result.id;
            finishReopening();
        } else if (isConnected()) void send({ kind: 'close', id: result.id });
    }
    const unsubscribe = subscribe(() => { void open(); }, () => {
        connection++;
        id = undefined;
        reopening ??= Promise.withResolvers<void>();
    });
    serviceSignal.addEventListener('abort', stop, { once: true });
    await open();
    if (!proof) return;
    return Object.assign(async (finding: CapturedDatabaseFindingV1 | ServiceDatabaseFindingSealedReportV1): Promise<ServiceDatabaseFindingPublicationResult> => {
        while (proof) {
            if (!id) {
                if (!reopening) return { kind: 'rejected' };
                await reopening.promise;
                continue;
            }
            const reportingConnection = connection;
            const result = await send('kind' in finding ? { ...finding, id } : { kind: 'report', id, finding });
            // The same evidence keeps its occurrence identity if Home admitted it before the socket dropped.
            if (!result && connection !== reportingConnection) continue;
            if (result?.kind === 'closed' && connection === reportingConnection) end();
            return !result || result.kind === 'opened' ? { kind: 'rejected' } : result;
        }
        return { kind: 'closed' };
    }, { signal: lifetime.signal });
}
