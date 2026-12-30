import { useEffect, useState } from 'react';
import { useSurfaceContext } from '@happier-dev/plugin-ui';
import { HappierFindBar, type FindOptions, type FindStatus } from '@happier-dev/plugin-ui/presentation';

import type { OfficeWorkbookFind } from '../../office/viewer/adapter.js';
import { useDocumentPreviewCopy } from '../copy.js';

export function OfficeWorkbookFindBar({ find, onClose }: Readonly<{ find: OfficeWorkbookFind; onClose: () => void }>) {
    const copy = useDocumentPreviewCopy();
    const { theme, reducedMotion } = useSurfaceContext();
    const [query, setQuery] = useState('');
    const [options, setOptions] = useState<FindOptions>({ matchCase: false, regex: false });
    const [result, setResult] = useState<Awaited<ReturnType<OfficeWorkbookFind['search']>>>(null);
    const [searching, setSearching] = useState(false);
    const [current, setCurrent] = useState(0);
    useEffect(() => {
        if (!query) return;
        let closed = false;
        void find.search(query, options.matchCase).then(found => {
            if (closed) return;
            setResult(found);
            setSearching(false);
        }, () => { if (!closed) setSearching(false); });
        return () => { closed = true; };
    }, [find, options.matchCase, query]);
    const match = result?.places[current];
    useEffect(() => {
        if (match) void find.reveal(match).catch(() => undefined);
        return find.clear;
    }, [find, match]);

    const count = result?.places.length ?? 0;
    const status: FindStatus = !query ? { kind: 'idle' }
        : searching ? { kind: 'searching', total: 0 }
        : result ? { kind: 'results', current: count === 0 ? null : current + 1, total: count,
            coverage: result.truncated ? 'limited' : 'complete' }
        : { kind: 'unavailable', reason: 'unsupportedEngine' };
    const colors = theme.colors;
    return <div style={{ alignSelf: 'flex-end', maxWidth: '100%', position: 'relative', zIndex: 12 }}>
        <HappierFindBar testID="office-workbook-find" presentation="inline" reducedMotion={reducedMotion}
            query={query} options={options} status={status} capabilities={{ regex: false, stop: false }}
            onQueryChange={next => {
                if (next === query) return;
                setQuery(next);
                setCurrent(0);
                setResult(null);
                setSearching(next !== '');
            }}
            onOptionsChange={next => {
                if (next.matchCase === options.matchCase) return;
                setOptions(next);
                setCurrent(0);
                setResult(null);
                setSearching(query !== '');
            }}
            onStep={direction => { if (count) setCurrent(index => (index + direction + count) % count); }}
            onStop={onClose} onClose={onClose}
            colors={{ surface: colors.elevatedSurface, ring: colors.border, field: colors.control, text: colors.text,
                secondaryText: colors.secondaryText, tertiaryText: colors.mutedText, divider: colors.divider,
                accent: colors.accent, accentFill: colors.control, danger: colors.danger,
                hover: colors.control, pressed: colors.controlDisabled, focus: colors.focus }}
            labels={{ field: copy('find.workbook'), previous: copy('find.previous'), next: copy('find.next'),
                matchCase: copy('find.matchCase'), regex: '', regexShort: '', options: copy('find.options'),
                close: copy('find.close'), done: copy('find.close'), stop: '', noMatches: copy('find.noMatches'),
                noneFound: copy('find.noMatches'), invalidPattern: '', offline: copy('find.unavailable'),
                unsupported: copy('find.unavailable'), count: (index, total) => index === null
                    ? copy('find.matches', { total }) : copy('find.count', { index, total }),
                files: () => '', soFar: copy('find.searching'), loaded: '' }}
            note={result?.truncated ? { icon: 'info', text: copy('find.first', { total: count }) } : undefined} />
    </div>;
}
