import * as React from 'react';
import { createRoot } from 'react-dom/client';

import { createWebDomScrollObservation } from '@/components/sessions/transcript/viewport/driver/webDomObservation';
import { legendListRenderer } from '@/components/sessions/transcript/viewport/shell/renderer/legendListRenderer';
import { resolveConversationTranscriptListShellFrame, resolveMainTranscriptListShellFrame } from '@/components/sessions/transcript/viewport/shell/transcriptListShellCapabilities';
import type { TranscriptListShellRef } from '@/components/sessions/transcript/viewport/shell/renderer/types';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

type Row = Readonly<{ id: string; image?: boolean; compact?: boolean }>;
const lifetime = {};
const frame = resolveConversationTranscriptListShellFrame({ platformOS: 'web' });
const Renderer = legendListRenderer.Component<Row>;
const extractKey = (row: Row) => row.id;

function renderRow({ item }: Readonly<{ item: Row }>) {
    return <div data-testid={`message-${item.id}`} style={{ padding: '4px 24px', fontSize: 16, lineHeight: '24px' }}>
        {item.id} {'Three herbs share one central clock. Each bed gets morning sun. Rosemary, thyme and mint keep their own labels. '.repeat(item.id === 'note-16' && !item.compact ? 20 : 1)}
        {item.image ? <img src="/delayed-image.svg" style={{ width: '100%', display: 'block' }} /> : null}
    </div>;
}

function App() {
    const [home, setHome] = React.useState(false);
    const [participants, setParticipants] = React.useState(false);
    const [imageRow, setImageRow] = React.useState('note-2');
    const [rows, setRows] = React.useState<readonly Row[]>(() => Array.from({ length: 24 }, (_, i) => ({ id: `note-${i}` })));
    const observation = React.useMemo(createWebDomScrollObservation, []);
    return <div style={{ height: '100vh', display: 'flex', flexDirection: 'column' }}>
        <div>
            <button data-testid="home" onClick={() => setHome(true)}>Home</button>
            <button data-testid="back" onClick={() => setHome(false)}>Back</button>
            <button data-testid="participants" onClick={() => setParticipants(true)}>Participants</button>
            <button data-testid="chat" onClick={() => setParticipants(false)}>Chat</button>
            <button data-testid="notes" onClick={() => setRows(current => [
                ...current, ...Array.from({ length: 6 }, (_, i) => ({ id: `new-note-${i}` })),
            ])}>Arriving notes</button>
            <button data-testid="grow" onClick={() => setRows(current => [
                ...current.map(row => row.id === imageRow ? { ...row, image: true } : row),
                ...Array.from({ length: 6 }, (_, i) => ({ id: `new-note-${i + 6}` })),
            ])}>Notes and image</button>
            {location.search === '?return-regression' ? <>
                <button data-testid="shorten-thread" onClick={() => setRows([
                    { id: 'note-15' }, { id: 'note-16', compact: true },
                ])}>Shorten thread</button>
                <button data-testid="delete-reading-note" onClick={() => setRows(rows.filter(row => row.id !== 'note-16'))}>
                    Delete reading note
                </button>
                {rows.some(row => row.id === 'note-16') ? null : (
                    <button data-testid="restore-reading-note" onClick={() => setRows([
                        ...rows.slice(0, 16), { id: 'note-16' }, ...rows.slice(16),
                    ])}>Restore reading note</button>
                )}
            </> : null}
            <input data-testid="image-row" value={imageRow} onChange={event => setImageRow(event.target.value)} />
        </div>
        {!home ? <div data-testid="thread" style={{ height: 321, display: participants ? 'none' : 'flex' }}>
            <PluginSurfaceFocusEligibilityProvider active={!participants}>
                <Renderer data={rows} dataKey="discussion:browser-retention" viewportRetention={lifetime}
                    frame={frame} keyExtractor={extractKey} renderItem={renderRow} webDomObservation={observation} />
            </PluginSurfaceFocusEligibilityProvider>
        </div> : null}
        <textarea data-testid="draft" defaultValue="Keep this unsent draft" />
    </div>;
}

const resizeFrame = resolveMainTranscriptListShellFrame({ platformOS: 'web' });
const resizeRows: readonly Row[] = [{ id: 'thinking' }, { id: 'tool' }];

function renderResizeRow({ item }: Readonly<{ item: Row }>) {
    return <div data-testid={`resize-${item.id}`} style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {item.id === 'thinking'
            ? 'Thinking — Mapping starter and target to scope the work and check which pieces belong in the first launch.'
            : 'Read — /home/qa/resize/fixture.ts'}
    </div>;
}

function ResizeTranscript() {
    const observation = React.useMemo(createWebDomScrollObservation, []);
    return <div data-testid="thread" style={{ height: 600, display: 'flex' }}>
        <Renderer data={resizeRows} dataKey="session:resize" frame={resizeFrame}
            keyExtractor={extractKey} renderItem={renderResizeRow} webDomObservation={observation} />
    </div>;
}

const viewportRows = Array.from({ length: 80 }, (_, i) => ({ id: `row-${i}` }));
const viewportFrame = resolveMainTranscriptListShellFrame({ platformOS: 'web' });
const estimateViewportRow = () => 52;
function renderViewportRow({ item }: Readonly<{ item: Row }>) {
    const counts = (globalThis as typeof globalThis & { transcriptRowRenderCounts?: Record<string, number> }).transcriptRowRenderCounts ??= {};
    counts[item.id] = (counts[item.id] ?? 0) + 1;
    return <div data-testid={`message-${item.id}`} style={{ height: 52 }}>{item.id}</div>;
}
function ViewportTranscript() {
    const [height, setHeight] = React.useState(321);
    const [ready, setReady] = React.useState(false);
    const list = React.useRef<TranscriptListShellRef<Row>>(null);
    const observation = React.useMemo(createWebDomScrollObservation, []);
    const onLoad = React.useCallback(() => {
        list.current?.observeInitialPresentationSettlement?.({ dataKey: 'session:viewport', revision: 1, onSettled: () => setReady(true) });
    }, []);
    return <>
        <button data-testid="expand-viewport" onClick={() => setHeight(452)}>Remove notice</button>
        <button data-testid="shrink-viewport" onClick={() => setHeight(406)}>Snapshot notice</button>
        <div data-testid={ready ? 'viewport-ready' : 'viewport-loading'} />
        <div data-testid="thread" style={{ height, display: 'flex' }}>
            <Renderer ref={list} data={viewportRows} dataKey="session:viewport" frame={viewportFrame}
                keyExtractor={extractKey} renderItem={renderViewportRow} getEstimatedItemSize={estimateViewportRow}
                onLoad={onLoad} webDomObservation={observation} />
        </div>
    </>;
}

const crossAxisRowHeight = () => 48;
function renderCrossAxisRow({ item }: Readonly<{ item: Row }>) {
    return <div data-testid="cross-axis-row" style={{ height: crossAxisRowHeight(), display: 'flex', justifyContent: 'flex-end' }}>
        <div data-testid="cross-axis-bubble" style={{ maxWidth: '80%', overflow: 'hidden' }}>
            {item.id} A long right-aligned message should stay within the visible transcript.
        </div>
    </div>;
}

function CrossAxisTranscript() {
    const [pane, setPane] = React.useState<'dock' | 'split' | 'hidden'>('dock');
    const [dockWidth, setDockWidth] = React.useState(420);
    const [splitWidth, setSplitWidth] = React.useState(0);
    const observation = React.useMemo(createWebDomScrollObservation, []);
    return <>
        <button data-testid="hide-transcript" onClick={() => setPane('hidden')}>Switch to another tab</button>
        <button data-testid="move-transcript" onClick={() => setPane('split')}>Move to split pane</button>
        <button data-testid="open-split" onClick={() => setSplitWidth(512)}>Finish opening split pane</button>
        <button data-testid="resize-dock" onClick={() => setDockWidth(390)}>Resize docked pane</button>
        <button data-testid="return-transcript" onClick={() => setPane('dock')}>Show transcript in docked pane</button>
        {/* Keep one transcript mounted. The moving pane may report a positive height before its width is available. */}
        <div data-testid="cross-axis-pane" style={{
            height: 360,
            display: pane === 'hidden' ? 'none' : 'flex',
            marginLeft: pane === 'split' ? 600 : 0,
            width: pane === 'split' ? splitWidth : dockWidth,
        }}>
            <PluginSurfaceFocusEligibilityProvider active={pane !== 'hidden'}>
                <Renderer data={viewportRows} dataKey="session:cross-axis" frame={resizeFrame}
                    keyExtractor={extractKey} renderItem={renderCrossAxisRow} getEstimatedItemSize={crossAxisRowHeight}
                    webDomObservation={observation} />
            </PluginSurfaceFocusEligibilityProvider>
        </div>
    </>;
}

const root = document.getElementById('root');
if (!root) throw new Error('Transcript browser fixture root missing');
document.body.style.margin = '0';
createRoot(root).render(location.search === '?resize' ? <ResizeTranscript /> : location.search === '?viewport' ? <ViewportTranscript /> : location.search === '?cross-axis' ? <CrossAxisTranscript /> : <App />);
