import type { Theme } from '@/theme';
import { tokenThemePaint } from '../../../theme/profiles/themePaint';

/** Both platform bindings consume the same state-specific theme roles. */
export function resolveAppSwitchPaint(theme: Pick<Theme, 'colors'>) {
    return {
        trackOn: tokenThemePaint(theme, 'control.switch.track.active'),
        trackOff: tokenThemePaint(theme, 'control.switch.track.inactive'),
        thumb: tokenThemePaint(theme, 'control.switch.thumb.active'),
        thumbOff: tokenThemePaint(theme, 'control.switch.thumb.off'),
        focusRing: tokenThemePaint(theme, 'border.focus'),
    };
}
