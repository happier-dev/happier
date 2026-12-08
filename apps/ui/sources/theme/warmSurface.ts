import Color from 'color';

// The warm stone material: a whisper of the "needs you" amber laid over the elevated surface (lab
// session-orchestration R6 `--stone`, 4% light and 6% dark). It sits behind the template's worked example;
// it says "warm, about the person", never "warning".
export function deriveWarmSurface(
  amber: string,
  elevated: string,
  dark: boolean,
): string {
  return Color(elevated)
    .mix(Color(amber), dark ? 0.06 : 0.04)
    .rgb()
    .string();
}

// The composer's attention tray: one calm neutral step of the theme's own ink off the composer body, no tint
// (owner review of the composer tray: white → #F8F8F8, dark one step
// lighter). Only the request's lock glyph carries the amber.
export function deriveTraySurface(
  composer: string,
  ink: string,
): string {
  return Color(composer)
    .mix(Color(ink), 0.03)
    .rgb()
    .string();
}
