/** Default surface ink shared by the app themes and standalone public presentations. */
export const HAPPIER_DEFAULT_SURFACE_COLORS: Readonly<Record<'light' | 'dark', Readonly<{
  background: string;
  foreground: string;
  secondary: string;
  link: string;
  border: string;
  /** Accent for Supporter identity marks. Text keeps the normal foreground. */
  supporter: string;
  /** The raised step a control or chip fills with, one step off the background. */
  elevated: string;
}>>> = Object.freeze({
  // Secondary is its own step between the foreground and the theme's tertiary meta ink (owner 2026-12-01).
  // Neutral surfaces carry a faint Codex-like warmth in both themes: the blue channel one step below red and green,
  // never red-leaning (owner 2026-12-10, superseding the morning's cool tint). Text and ink stay neutral (R=G=B).
  // Light's page is white with the off-white navigation plane (#F8F8F7) beside it. Dark layers the same way round: the
  // navigation plane #171716, the page #212120, cards #2A2A29, the composer #2D2D2C, and floating surfaces and raised
  // controls one step above the cards (derived in the app's `raisedEdge.ts`); owner 2026-12-12. Dark's border is never lighter than its divider.
  light: Object.freeze({ background: '#ffffff', foreground: '#1E1E1E', secondary: '#5C5C5C', link: '#1D748B', border: 'rgba(0, 0, 0, 0.08)', elevated: '#EEEEED', supporter: '#B07C1C' }),
  dark: Object.freeze({ background: '#212120', foreground: '#ECECEC', secondary: '#A6A6A6', link: '#9EB9FF', border: 'rgba(255,255,255,0.080)', elevated: '#2A2A29', supporter: '#E3B95E' }),
});
