import * as React from 'react';

import { isHappierTextEntryTarget } from '@happier-dev/plugin-ui/presentation';

import { isEnterPressTarget } from '@/keyboard/runtime';
import { usePluginSurfaceFocusEligibilityStore } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

export type StoryDeckKeyboardShortcutsProps = Readonly<{
    onAdvance: () => void;
    onBack?: () => void;
    onDismiss?: () => void;
    allowNavigationRepeat?: boolean;
}>;

/**
 * Web-only keyboard handler:
 *   - Right / Enter -> advance (Enter on a focused control presses that control instead)
 *   - Left          -> back
 *   - Escape        -> dismiss
 *
 * A deck under another dialog, or on a page that is not in front, leaves the keys alone.
 */
export function StoryDeckKeyboardShortcuts(props: StoryDeckKeyboardShortcutsProps) {
    const surface = usePluginSurfaceFocusEligibilityStore();
    React.useEffect(() => {
        const w = (globalThis as { window?: Window }).window;
        if (!w || typeof w.addEventListener !== 'function') return;

        const handler = (event: KeyboardEvent) => {
            if (event.defaultPrevented) return;
            if (surface.read()?.effective === false) return;
            if (event.isComposing === true) return;
            if (isHappierTextEntryTarget(event.target)) return;
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            if (event.key === 'Enter' && isEnterPressTarget(event.target)) return;
            const shouldNavigate = props.allowNavigationRepeat !== false || !event.repeat;
            switch (event.key) {
                case 'ArrowRight':
                case 'Enter':
                    event.preventDefault();
                    if (shouldNavigate) props.onAdvance();
                    return;
                case 'ArrowLeft':
                    if (props.onBack) {
                        event.preventDefault();
                        if (shouldNavigate) props.onBack();
                    }
                    return;
                case 'Escape':
                    if (props.onDismiss) {
                        event.preventDefault();
                        props.onDismiss();
                    }
                    return;
                default:
                    return;
            }
        };

        w.addEventListener('keydown', handler);
        return () => {
            w.removeEventListener('keydown', handler);
        };
    }, [props.onAdvance, props.onBack, props.onDismiss, props.allowNavigationRepeat, surface]);

    return null;
}
