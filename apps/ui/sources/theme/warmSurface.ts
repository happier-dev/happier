import Color from 'color';

// The warm stone material: a whisper of the "needs you" amber laid over the elevated surface (lab
// session-orchestration R6 `--stone`, 4% light and 6% dark). It sits behind the composer's attention tray
// and the template's worked example; it says "warm, about the person", never "warning".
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
