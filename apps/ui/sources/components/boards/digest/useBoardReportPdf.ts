import * as React from 'react';
import { isPluginDeclarativeDataNodeV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import { REPORT_SNAPSHOT_RENDER_PATH_V1, ReportSnapshotRenderResponseV1Schema, type ShownReportRenderRequestV1 } from '@happier-dev/protocol/reports/reportRenderV1';
import type { BoardReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import type { WidgetInstanceRefV1 } from '@happier-dev/protocol/widgets';
import { projectShownReportWidgetV1 } from '@happier-dev/protocol/widgets/widgetSnapshotV1';

import type { WidgetSnapshotCapture, WidgetSnapshotCaptureSlot } from '@/components/widgets/definitions/widgetSnapshotCapture';
import { decodeBase64 } from '@/encryption/base64';
import { Modal } from '@/modal';
import { createServerFetchForActiveServer } from '@/sync/http/client';
import { saveFileBytes } from '@/sync/runtime/files/saveFileBytes';
import { t } from '@/text';

export type BoardReportPdfWidget = Readonly<{
    ref: WidgetInstanceRefV1;
    title: string;
    /** Undefined for a widget whose kind no report can hold: nothing to wait for. */
    capture: WidgetSnapshotCaptureSlot | undefined;
}>;
export type BoardReportPdfInput = Readonly<{
    /** Heads the report and names the file: the Board, or the one widget. */
    name: string;
    boardId: string;
    revision: BoardReportSnapshotV1['board']['revision'];
    widgets: readonly BoardReportPdfWidget[];
    /** Wait for widgets still loading, naming them (`waitingFor`), until all are there or `download` is pressed again. */
    wait: boolean;
}>;

const NOBODY: readonly string[] = Object.freeze([]);

/** Live reads of a mounted document whose first value has not arrived. */
function hasUnreadData({ document, frozenByPath, documentSourcePending }: WidgetSnapshotCapture): boolean {
    if (documentSourcePending) return true;
    const pending = [{ node: document.root, path: 'root' }];
    while (pending.length > 0) {
        const { node, path } = pending.pop()!;
        const record = node as Readonly<{ kind: string }>;
        const { path: ownPath, children } = node as Readonly<{ path?: unknown; children?: unknown }>;
        if (isPluginDeclarativeDataNodeV1(record) && record.data.kind !== 'value'
            && !frozenByPath.has(typeof ownPath === 'string' ? ownPath : path)) return true;
        if (Array.isArray(children)) {
            for (const [index, child] of children.entries()) {
                pending.push({ node: child, path: `${path}.children[${index}]` });
            }
        }
    }
    return false;
}

const isThere = (shown: WidgetSnapshotCapture | null) => shown !== null && !(shown.readAuthorized && hasUnreadData(shown));

/** Resolves once the card's body is mounted with its numbers; `over` ends the watch when nobody waits any more. */
function untilThere(capture: WidgetSnapshotCaptureSlot, over: AbortSignal): Promise<void> {
    if (isThere(capture.capture())) return Promise.resolve();
    return new Promise(resolve => {
        const stop = capture.watch(() => { if (isThere(capture.capture())) { stop(); resolve(); } });
        over.addEventListener('abort', stop);
    });
}

/** The report a digest would send, from the numbers on screen. */
function readShownReport(input: BoardReportPdfInput): ShownReportRenderRequestV1 | null {
    const asOf = new Date().toISOString();
    const tableParts: NonNullable<ShownReportRenderRequestV1['tableParts']> = [];
    const widgets = input.widgets.map(({ ref, title, capture }, widgetIndex): BoardReportSnapshotV1['widgets'][number] => {
        const shown = capture?.capture();
        const projected = shown?.readAuthorized && !hasUnreadData(shown)
            ? projectShownReportWidgetV1({ document: shown.document, frozenByPath: shown.frozenByPath, asOf, provenance: [] }) : null;
        if (!projected) return { kind: 'failure', ref, title, errorCode: 'widget_definition_unavailable' };
        for (const { tableIndex, documents } of projected.tables) tableParts.push({ widgetIndex, tableIndex, documents: [...documents] });
        return { kind: 'snapshot', ref, title, preview: projected.preview };
    });
    return widgets.some(widget => widget.kind === 'snapshot')
        ? { shownSnapshot: { v: 1, board: { id: input.boardId, name: input.name, revision: input.revision }, asOf, widgets },
            ...(tableParts.length ? { tableParts } : {}) }
        : null;
}

/** Download what a Board or one of its widgets shows as a PDF, drawn by the Home's one report renderer. */
export function useBoardReportPdf(): Readonly<{
    download: (input: BoardReportPdfInput) => Promise<void>;
    waitingFor: readonly string[];
    /** The menu that shows the wait closed: no PDF is made. */
    giveUp: () => void;
}> {
    const [waitingFor, setWaitingFor] = React.useState(NOBODY);
    const endWait = React.useRef<((goOn: boolean) => void) | null>(null);
    const giveUp = React.useCallback(() => endWait.current?.(false), []);
    const download = React.useCallback(async (input: BoardReportPdfInput) => {
        // Pressed again while it waits: the first press goes on without the widgets still missing.
        if (input.wait && endWait.current) return endWait.current(true);
        try {
            const captures = input.widgets.flatMap(({ title, capture }) => capture ? [{ title, capture }] : []);
            const missing = new Set(captures.filter(({ capture }) => !isThere(capture.capture())));
            if (input.wait && missing.size > 0) {
                const over = new AbortController();
                const name = () => { if (!over.signal.aborted) setWaitingFor([...missing].map(({ title }) => title)); };
                name();
                const goOn = await new Promise<boolean>(resolve => {
                    endWait.current = resolve;
                    for (const widget of [...missing]) void untilThere(widget.capture, over.signal).then(() => {
                        missing.delete(widget);
                        name();
                        if (missing.size === 0) resolve(true);
                    });
                });
                over.abort();
                endWait.current = null;
                setWaitingFor(NOBODY);
                if (!goOn) return;
            }
            const request = readShownReport(input);
            if (!request) return void Modal.alert(t('boards.digest.downloadPdf'), t('boards.digest.pdfEmpty'));
            const response = await createServerFetchForActiveServer()(REPORT_SNAPSHOT_RENDER_PATH_V1, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(request),
            });
            if (!response.ok) throw new Error(`report_pdf_${response.status}`);
            const file = ReportSnapshotRenderResponseV1Schema.parse(await response.json()).attachments.find(attachment => attachment.mime === 'application/pdf');
            if (!file) throw new Error('report_pdf_missing');
            await saveFileBytes({ fileName: file.filename, mimeType: file.mime, UTI: 'com.adobe.pdf', bytes: decodeBase64(file.bytesBase64) });
        } catch {
            Modal.alert(t('boards.digest.downloadPdf'), t('boards.digest.pdfFailed'));
        }
    }, []);
    return { download, waitingFor, giveUp };
}
