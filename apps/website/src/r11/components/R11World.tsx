import { useEffect, useRef, type Ref } from 'react';
import { getTheme, useTheme } from '../../islands/themeStore';

export type R11WorldProps = {
    mood?: string;
    pattern?: string;
};

/**
 * Ambient sky + living dot field behind every R11 page.
 * Loaded lazily as an island so it never blocks first paint.
 */
export function R11World({ mood = 'daybreak', pattern = 'horizon' }: R11WorldProps) {
    const { theme } = useTheme();
    const skyRef = useRef<HTMLCanvasElement>(null);
    const fieldRef = useRef<HTMLCanvasElement>(null);
    const handlesRef = useRef<{
        sky?: { set(options: { theme: 'dark' | 'light' }): void; stop?(): void; destroy?(): void };
        field?: { set(options: { theme: 'dark' | 'light' }): void; stop(): void; destroy?(): void };
    }>({});

    useEffect(() => {
        let cancelled = false;
        const skyEl = skyRef.current;
        const fieldEl = fieldRef.current;
        if (!skyEl || !fieldEl) return;

        const reduced =
            typeof window !== 'undefined' &&
            typeof window.matchMedia === 'function' &&
            window.matchMedia('(prefers-reduced-motion: reduce)').matches;

        void Promise.all([
            import('../engines/moods.js'),
            import('../engines/field.js'),
            import('../engines/calm.js'),
        ]).then(([{ createSky }, { createField }, calmMod]) => {
            if (cancelled) return;
            const initialTheme = getTheme();
            const { fieldOptions, skyOptions } = calmMod as unknown as {
                fieldOptions: (earlier?: number) => Record<string, unknown>;
                skyOptions: () => Record<string, unknown>;
            };
            try {
                const sky = createSky(skyEl, { theme: initialTheme, motion: !reduced, ...skyOptions() });
                sky?.setMood?.(mood);
                sky?.start?.();
                handlesRef.current.sky = sky;
            } catch {
                // Canvas fallback is simply --bg
            }
            try {
                const field = createField(fieldEl, { theme: initialTheme, pattern, motion: !reduced, ...fieldOptions() });
                field?.start?.();
                handlesRef.current.field = field;
            } catch {
                // Canvas fallback is simply --bg
            }
        });

        return () => {
            cancelled = true;
            handlesRef.current.sky?.stop?.();
            handlesRef.current.sky?.destroy?.();
            handlesRef.current.field?.stop?.();
            handlesRef.current.field?.destroy?.();
            handlesRef.current = {};
        };
    }, [mood, pattern]);

    useEffect(() => {
        handlesRef.current.sky?.set({ theme });
        handlesRef.current.field?.set({ theme });
    }, [theme]);

    return <R11WorldCanvases skyRef={skyRef} fieldRef={fieldRef} />;
}

export function R11WorldCanvases({
    skyRef,
    fieldRef,
}: {
    skyRef?: Ref<HTMLCanvasElement>;
    fieldRef?: Ref<HTMLCanvasElement>;
}) {
    return (
        <>
            <canvas ref={skyRef} id="sky" data-sky-canvas="" className="sky" aria-hidden="true" />
            <canvas ref={fieldRef} id="field" data-field="" className="living-field" aria-hidden="true" />
        </>
    );
}
