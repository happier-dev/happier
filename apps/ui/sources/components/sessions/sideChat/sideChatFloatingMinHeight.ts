import { resolveEmbeddedSessionArrangedMinimum } from '@/components/sessions/shell/embedded/EmbeddedSessionParts';

/**
 * The smallest a floating Side Chat window may be: its header, the context chip row, the composer band the body
 * measured (any notice above the composer included) and the foot padding the composer stands on. Derived from the
 * parts so no number is chosen for them (a started Session's body keeps the arrangement's own minimum for its
 * composer, see {@link resolveEmbeddedSessionArrangedMinimum}); a band not reported yet counts as nothing.
 */
export function resolveSideChatFloatingMinHeight(parts: Readonly<{
    headerHeight: number;
    chipHeight: number;
    chipRowGap: number;
    composerBandHeight: number;
    footPadding: number;
    /** A started Session's body (transcript above the composer) rather than a draft. */
    sessionBody: boolean;
}>): number {
    const band = Number.isFinite(parts.composerBandHeight) ? Math.max(0, parts.composerBandHeight) : 0;
    const body = parts.sessionBody && band > 0 ? resolveEmbeddedSessionArrangedMinimum(band) : band;
    return parts.headerHeight + parts.chipHeight + parts.chipRowGap + body + parts.footPadding;
}
