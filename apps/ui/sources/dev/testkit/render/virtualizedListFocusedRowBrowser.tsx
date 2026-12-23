import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { HappierColumnScrollHeadContext, useHappierColumnOfferClaims, type HappierColumnOffer, type HappierColumnScrollHeadParts } from '@happier-dev/plugin-ui/presentation';

import { VirtualizedList } from '@/components/ui/lists/virtualized/VirtualizedList';

/**
 * A navigation column whose list draws the column's head, search field included, as its pinned first row: the Session
 * list's shape (J28). The pinned row takes a container after the pooled ones, so it stands last in the DOM until the
 * rows below it change; every letter changes them, and the list then re-sorts its row containers (Legend's DOM order
 * pass) while the field holds focus.
 */
const names = ['abacus', 'abbey', 'abcess', 'abcissa', 'able', 'amber', 'bravo', 'charlie'];
const rowHeight = () => 48;
const readKey = (item: string) => item;
const renderRow = ({ item }: { item: string }) => <div data-row={item} style={{ height: 48 }}><button>{item}</button></div>;

function FocusedRowColumn() {
    const [query, setQuery] = React.useState('');
    const [reversed, setReversed] = React.useState(false);
    const rows = React.useMemo(() => {
        const matches = names.filter(name => name.startsWith(query));
        return reversed ? matches.reverse() : matches;
    }, [query, reversed]);
    const [, claim] = useHappierColumnOfferClaims();
    const head = React.useMemo<HappierColumnOffer<HappierColumnScrollHeadParts>>(() => ({ claim, value: {
        lead: null,
        renderHead: () => <div data-row="field" style={{ height: 48 }}><input aria-label="Search rows" value={query} onChange={(event) => setQuery(event.target.value)} /></div>,
        below: null,
    } }), [claim, query]);
    return <>
        <button onClick={() => setReversed(current => !current)}>Reverse the rows</button>
        <aside style={{ display: 'flex', flexDirection: 'column', width: 344, height: 600 }}>
            <HappierColumnScrollHeadContext.Provider value={head}>
                <VirtualizedList testID="focused-row-list" data={rows} keyExtractor={readKey} renderItem={renderRow} getFixedItemSize={rowHeight} recycleItems={false} />
            </HappierColumnScrollHeadContext.Provider>
        </aside>
        <button>After the list</button>
    </>;
}

createRoot(document.getElementById('root')!).render(<FocusedRowColumn />);
