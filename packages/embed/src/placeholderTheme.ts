// Generated from the app's theme and composer by apps/ui/scripts/generateEmbedPlaceholderTheme.mjs.
// Run pnpm --filter @happier-dev/embed generate:placeholder-theme after changing them.
export const EMBED_PLACEHOLDER_THEME = {
  "light": {
    "canvas": "#F8F8F7",
    "skeleton": "#F5F5F4"
  },
  "dark": {
    "canvas": "#171716",
    "skeleton": "#1A1A19"
  },
  "radiusScales": {
    "sharp": {
      "sm": 3,
      "md": 4,
      "lg": 5,
      "xl": 7,
      "xxl": 9,
      "modalCard": 9
    },
    "soft": {
      "sm": 6,
      "md": 8,
      "lg": 10,
      "xl": 14,
      "xxl": 18,
      "modalCard": 18
    },
    "round": {
      "sm": 8,
      "md": 11,
      "lg": 14,
      "xl": 20,
      "xxl": 25,
      "modalCard": 25
    }
  },
  "composerRadius": {
    "sharp": 7,
    "soft": 14,
    "round": 20
  },
  "horizontalInset": 16,
  "bottom": 8,
  "maxWidth": 850,
  "height": 83,
  "fadeMs": 140,
  "easingCss": "cubic-bezier(0.2, 0, 0, 1)"
} as const;
