import { useSyncExternalStore } from 'react';

const paths = {
    'arrow-left': 'M19 12H5M11 6l-6 6 6 6',
    'arrow-right': 'M5 12h14M13 6l6 6-6 6',
    'caret-up': 'M6 15l6-6 6 6',
    close: 'M6 6l12 12M18 6L6 18',
    copy: 'M8 8h12v12H8zM16 8V4H4v12h4',
    device: 'M5 5h14v10H5zM3 19h18',
    folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
    sheet: 'M4 5h16v14H4zM4 10h16M10 5v14',
    slides: 'M4 5h16v11H4zM12 16v4M8 20h8',
    words: 'M4 6h16M4 10h10M4 14h16M4 18h10',
    picture: 'M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15 9h.01',
    pencil: 'M4 20h4L19 9l-4-4L4 16zM13 7l4 4',
    lock: 'M6 11h12v9H6zM8.5 11V7.5a3.5 3.5 0 0 1 7 0V11M12 15v1',
    'arrows-down-up': 'M8 4v16M4.5 16.500L8 20l3.5-3.500M16 20V4M12.500 7.500L16 4l3.500 3.500',
    info: 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18M12 11v5M12 8h.01',
    message: 'M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5Z',
    people: 'M12 5.5a3 3 0 1 0 0 6a3 3 0 0 0 0-6M6 20v-1.5a6 6 0 0 1 12 0V20M17 5.2a2.8 2.8 0 0 1 1.6 5.1M19.4 14.2A5 5 0 0 1 22 18.5V19M7 5.2a2.8 2.8 0 0 0-1.6 5.1M4.6 14.2A5 5 0 0 0 2 18.5V19',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
} as const;

/** The hosted page has no host glyphs; these are the ones it needs, in the App's line weight. */
export function OfficeGlyph({ name, size, color = 'currentColor' }: Readonly<{ name: keyof typeof paths; size: number; color?: string }>) {
    // Positioned, because a shared button paints its own background as a layer under its content.
    return <svg aria-hidden style={{ position: 'relative', flex: 'none' }} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={name === 'more' ? 2.6 : 1.8}
        strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

const narrowPage = '(max-width: 480px)';
function subscribe(listener: () => void) {
    const query = window.matchMedia(narrowPage);
    query.addEventListener('change', listener);
    return () => query.removeEventListener('change', listener);
}

/** The page's own width: a phone. A pane beside the conversation is wider. */
export function useNarrowOfficePage(): boolean {
    return useSyncExternalStore(subscribe, () => window.matchMedia(narrowPage).matches);
}
