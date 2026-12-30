import * as React from 'react';

export type BrowserViewerViewport = Readonly<{ width: number; height: number; deviceScaleFactor: number }>;

/** Layout is the producer. Frame arrivals and unrelated renders never publish geometry. */
export function useBrowserViewerViewport(input: Readonly<{
    controlling: boolean;
    /** Works on this page from the start, so it takes the page once instead of waiting for a first press. */
    takesPage?: boolean;
    viewport: BrowserViewerViewport | null;
    sendViewport(viewport: BrowserViewerViewport): void;
}>): void {
    const send = React.useRef(input.sendViewport);
    send.current = input.sendViewport;
    const width = input.viewport?.width;
    const height = input.viewport?.height;
    const deviceScaleFactor = input.viewport?.deviceScaleFactor;
    React.useEffect(() => {
        if (input.controlling && width !== undefined && height !== undefined && deviceScaleFactor !== undefined) {
            send.current({ width, height, deviceScaleFactor });
        }
    }, [input.controlling, width, height, deviceScaleFactor]);
    const measured = width !== undefined && height !== undefined && deviceScaleFactor !== undefined;
    React.useEffect(() => {
        if (input.takesPage && !input.controlling && measured) send.current({ width, height, deviceScaleFactor });
        // Once per opening: a page somebody else takes later stays theirs.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [input.takesPage, measured]);
}
