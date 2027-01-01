import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { Image } from 'react-native';
import { HARD_OPENABLE_CONTENT_MAX_BYTES_V1, OpenableContentRefV1Schema, type RenderContext } from '@happier-dev/plugin-sdk/ui';
import {
    Button, EmptyState, ErrorState, LoadingState, PassiveDocument, ScrollArea, Stack, Tabs, Text, defineUiSurface, formatHappierDataBytes,
    usePluginTranslation, useSurfaceContext, type PassiveDocumentProps,
} from '@happier-dev/plugin-ui';
import {
    readDocumentPreview, type DocumentFormat, type PreparePreview, type Preview,
    type PreviewPage, type PreviewPart, type PreviewResult,
} from '../preview.js';
import { readOfficeOpening } from '../office/address.js';
import { watchWorkspaceDocument } from '../watchWorkspaceDocument.js';
import { previewPartLabel, useDocumentPreviewCopy } from './copy.js';

type OpenState = PreviewResult | { status: 'loading' };
const failure = {
    cancelled: { title: 'cancelled', description: 'reloadFile' },
    changed: { title: 'changed', description: 'reloadLatest' },
    unavailable: { title: 'unavailable', description: 'retryOrMenu' },
    unsupported: { title: 'unsupported', description: 'handoff' },
    tooLarge: { title: 'tooLarge', description: 'handoff' },
} as const;

function SelectedPage({ preview, part, signal, DocumentPage }: Readonly<{
    preview: Preview;
    part: PreviewPart;
    signal: AbortSignal;
    DocumentPage: ComponentType<PassiveDocumentProps>;
}>) {
    const copy = useDocumentPreviewCopy();
    const [page, setPage] = useState<PreviewPage>();
    useEffect(() => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        if (signal.aborted) return;
        signal.addEventListener('abort', abort, { once: true });
        void preview.select(part.id, controller.signal).then(result => {
            if (!controller.signal.aborted) setPage(result);
        });
        return () => {
            signal.removeEventListener('abort', abort);
            abort();
        };
    }, [part.id, preview, signal]);
    if (page === undefined) return <LoadingState title={copy('opening')} />;
    const label = previewPartLabel(copy, part.label);
    if (page.kind === 'document') {
        const document = <DocumentPage testID="document-preview-page" title={label} bundle={page.bundle} />;
        return page.resultsMissing ? <>
            <Text tone="secondary" value={copy('resultsMissing')} testID="document-preview-results-missing" />
            {document}
        </> : document;
    }
    if (page.kind === 'image') {
        return <Image source={{ uri: page.uri }} resizeMode="contain" accessibilityLabel={label}
            style={{ width: '100%', aspectRatio: 1 }} testID="document-preview-image" />;
    }
    if (page.kind === 'unsupported') {
        return <ErrorState testID="document-preview-part-unsupported" kind="unavailable"
            title={copy(page.truncated ? 'limit' : 'partUnsupported')}
            description={copy('handoff')} />;
    }
    return <Stack gap="small">
        {page.truncated ? <Text tone="secondary" value={copy('truncated', { megabytes: HARD_OPENABLE_CONTENT_MAX_BYTES_V1 / 1_000_000 })} /> : null}
        <Text selectable variant="code" value={page.text} testID="document-preview-text" />
    </Stack>;
}

type ArchiveContents = ComponentType<Readonly<{
    parts: readonly PreviewPart[];
    selected: string | null;
    onSelect(id: string): void;
}>>;

export function DocumentPreviewContents({ preview, format, ArchiveContents, DocumentPage = PassiveDocument, signal }: Readonly<{
    preview: Preview;
    format: DocumentFormat;
    ArchiveContents?: ArchiveContents;
    DocumentPage?: ComponentType<PassiveDocumentProps>;
    signal: AbortSignal;
}>) {
    const copy = useDocumentPreviewCopy();
    const [selected, setSelected] = useState<string | null>(format === 'zip' ? null : preview.parts[0]?.id ?? null);
    if (preview.parts.length === 0) {
        const title = copy(format === 'zip' ? 'emptyArchive' : format === 'epub' ? 'noChapters' : 'emptyDocument');
        return <EmptyState title={title} />;
    }
    const part = preview.parts.find(candidate => candidate.id === selected);
    const page = part ? <SelectedPage key={part.id} preview={preview} part={part} signal={signal} DocumentPage={DocumentPage} /> : null;
    if (ArchiveContents) return <Stack gap="small">
        <ArchiveContents parts={preview.parts} selected={selected} onSelect={setSelected} />
        {page}
    </Stack>;
    if (format === 'docx' || selected === null) return page;
    const label = copy(format === 'xlsx' ? 'sheets' : format === 'pptx' ? 'slides' : 'chapters');
    return <Tabs value={selected} onValueChange={setSelected} ariaLabel={label} sharedPanel={page}
        layout={DocumentPage === PassiveDocument ? undefined : "fill"} testID="document-preview-parts">
        {preview.parts.map(item => <Tabs.Item key={item.id} value={item.id} title={previewPartLabel(copy, item.label)} />)}
    </Tabs>;
}

function DocumentPreview({
    context, format, prepare, ArchiveContents,
}: Readonly<{ context: RenderContext; format: DocumentFormat; prepare: PreparePreview; ArchiveContents?: ArchiveContents }>) {
    const copy = useDocumentPreviewCopy();
    const translate = usePluginTranslation();
    const { locale } = useSurfaceContext();
    const { ref, readOnlySnapshot } = useMemo(() => {
        const launch = context.launchInput;
        const wrapped = launch && typeof launch === 'object' && 'ref' in launch ? launch : undefined;
        return {
            ref: OpenableContentRefV1Schema.safeParse(wrapped ? wrapped.ref : launch).data,
            readOnlySnapshot: wrapped && 'readOnlySnapshot' in wrapped && wrapped.readOnlySnapshot === true,
        };
    }, [context.launchInput]);
    const { hostApi, signal } = context;
    const [attempt, setAttempt] = useState(0);
    const [state, setState] = useState<OpenState>({ status: 'loading' });
    const running = useRef<AbortController | null>(null);
    const [changedSince, setChangedSince] = useState(false);
    useEffect(() => {
        if (ref === undefined || signal.aborted) return;
        const file = ref;
        const controller = new AbortController();
        const cancel = () => controller.abort();
        running.current = controller;
        setState({ status: 'loading' });
        signal.addEventListener('abort', cancel, { once: true });
        let revision: string | undefined;
        // Asked once, of the version that opens.
        let meant = readOfficeOpening(context.launchInput)?.sha256;
        let dirty = false;
        let opening = false;
        async function refresh() {
            dirty = true;
            if (opening) return;
            opening = true;
            try {
                while (dirty && !controller.signal.aborted) {
                    dirty = false;
                    const result = await readDocumentPreview(hostApi, file, prepare, controller.signal, observed => {
                        if (controller.signal.aborted || observed === revision) return true;
                        if (revision !== undefined) {
                            // This edition is no longer current, even if the read is superseded.
                            revision = undefined;
                            setState({ status: 'loading' });
                        }
                        return false;
                    }, meant);
                    if (controller.signal.aborted || result.status === 'unchanged' || dirty) continue;
                    revision = result.status === 'ready' ? result.revision : undefined;
                    if (result.status === 'ready' && meant !== undefined) {
                        meant = undefined;
                        setChangedSince(result.changedSince === true);
                    }
                    setState(result);
                }
            } finally {
                opening = false;
            }
        }
        if (file.kind === 'workspaceFile' && !readOnlySnapshot) {
            watchWorkspaceDocument({ hostApi, signal: controller.signal }, file, () => { void refresh(); });
        }
        void refresh();
        return () => {
            running.current = null;
            signal.removeEventListener('abort', cancel);
            cancel();
        };
    }, [attempt, context.launchInput, ref, readOnlySnapshot, hostApi, prepare, signal]);
    if (ref === undefined) return <EmptyState title={copy('chooseFile')} />;
    if (state.status === 'ready') {
        return <ScrollArea testID="document-preview">
            {changedSince ? <Text tone="secondary" value={copy('officePage.changedSinceEdit')} testID="document-preview-changed-since-edit" /> : null}
            <DocumentPreviewContents key={state.revision} preview={state.preview} format={format} ArchiveContents={ArchiveContents} signal={signal} />
        </ScrollArea>;
    }
    if (state.status === 'loading') {
        return <LoadingState title={copy('reading')} testID="document-preview-loading" action={
            <Button title={translate('happier.plugin-ui.form.cancel', 'Cancel')} variant="plain" onPress={() => {
                running.current?.abort();
                setState({ status: 'cancelled' });
            }} />
        } />;
    }
    const copyKeys = failure[state.status];
    // Too large says how large against the preview limit, then where the original is (the file menu owns Download).
    const description = state.status === 'tooLarge' ? copy('tooLargeDescription', {
        size: formatHappierDataBytes(state.sizeBytes, { kind: 'storage', locale }),
        limit: formatHappierDataBytes(HARD_OPENABLE_CONTENT_MAX_BYTES_V1, { kind: 'storage', locale }),
    }) : copy(copyKeys.description);
    return <ErrorState title={copy(copyKeys.title)} description={description} kind="unavailable" accessibilitySemantics="status"
        testID={`document-preview-${state.status}`}
        onRetry={state.status === 'tooLarge' || state.status === 'unsupported' ? undefined : () => setAttempt(value => value + 1)}
    />;
}

export function defineDocumentPreviewSurface(format: DocumentFormat, prepare: PreparePreview, ArchiveContents?: ArchiveContents) {
    return defineUiSurface(context => <DocumentPreview key={JSON.stringify(context.launchInput)}
        context={context} format={format} prepare={prepare} ArchiveContents={ArchiveContents} />);
}
