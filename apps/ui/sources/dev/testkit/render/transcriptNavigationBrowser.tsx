import '@/unistyles';
import * as React from 'react';
import { createRoot } from 'react-dom/client';

import { TranscriptNavigationEntryList } from '@/components/sessions/transcript/navigation/TranscriptNavigationEntryList';
import type { TranscriptNavigationEntry } from '@/components/sessions/transcript/navigation/transcriptNavigationTypes';

function turn(seq: number): TranscriptNavigationEntry {
    return {
        id: String(seq), sessionId: 'session', seq, routeMessageId: String(seq), transcriptBlockIndex: null,
        kind: 'user-turn', role: 'user', label: `Turn ${seq}`, promptPreview: `Turn ${seq}`, responsePreview: 'Reply',
        // The first new turn adds a day heading as well, so the top row itself changes.
        createdAtMs: Date.UTC(2026, 1, seq < 100 ? 1 : 2, 12) + seq,
        pinned: false, pinnedAtMs: null, loaded: true,
    };
}

function Navigation() {
    const [entries, setEntries] = React.useState(() => Array.from({ length: 100 }, (_, i) => turn(i)));
    return <>
        <button onClick={() => setEntries(previous => [...previous, turn(previous.length)])}>Add turn</button>
        <aside data-turn-count={entries.length} style={{ display: 'flex', flexDirection: 'column', width: 360, height: 400 }}>
            <TranscriptNavigationEntryList
                entries={entries}
                activeEntryId={null}
                newestEntryId={entries.at(-1)!.id}
                testIDPrefix="navigate"
                onEntryPress={() => {}}
            />
        </aside>
    </>;
}

createRoot(document.getElementById('root')!).render(<Navigation />);
