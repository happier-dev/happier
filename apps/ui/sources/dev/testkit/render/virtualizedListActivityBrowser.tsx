import * as React from 'react';
import { createRoot } from 'react-dom/client';

import { VirtualizedList } from '@/components/ui/lists/virtualized/VirtualizedList';

const sessions = Array.from({ length: 48 }, (_, index) => `Session ${index + 1}`);
const sessionRow = ({ item }: { item: string }) => <div data-session-row={item} style={{ height: 48 }}>{item}</div>;
const rowHeight = () => 48;

function DockedSessions() {
    const [expanded, setExpanded] = React.useState(true);
    return <>
        <button onClick={() => setExpanded(!expanded)}>{expanded ? 'Collapse' : 'Expand'}</button>
        <aside style={{ display: expanded ? 'flex' : 'none', flexDirection: 'column', width: 344, height: 500 }}>
            <React.Activity mode={expanded ? 'visible' : 'hidden'}>
                <VirtualizedList
                    testID="docked-sessions"
                    data={sessions}
                    keyExtractor={session => session}
                    renderItem={sessionRow}
                    getFixedItemSize={rowHeight}
                    initialScrollOffset={472}
                    ListHeaderComponent={<div style={{ height: 64 }}>Sessions</div>}
                />
            </React.Activity>
        </aside>
    </>;
}

createRoot(document.getElementById('root')!).render(<DockedSessions />);
