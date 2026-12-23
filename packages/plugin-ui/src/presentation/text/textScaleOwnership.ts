export type HappierTextScaleOwnership = Readonly<{
  /** The scale the text is drawn at: what layout reserves for its lines. */
  metricScale: number;
  /** The scale this text applies to its own style metrics: 1 when the host's stylesheet already applies it. */
  styleScale: number;
  allowHostFontScaling: boolean;
}>;

function normalizeScale(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 1;
}

/**
 * Select exactly one owner for the text scale.
 *
 * A mounted plugin environment already projects the host's resolved font scale,
 * so shared metrics apply that value and native Text/TextInput must not apply it
 * again. An explicit scale is Happier core's separate in-app multiplier; native
 * Dynamic Type remains additive in that path, as the app setting promises. A host
 * whose stylesheet scales text itself (the web app) draws at that scale while the
 * text's own styles stay unscaled, so the scale is never applied twice.
 */
export function resolveHappierTextScaleOwnership(input: Readonly<{
  explicitTextScale?: number;
  environmentTextScale?: number;
  stylesScaledByHost?: boolean;
}>): HappierTextScaleOwnership {
  const environmentOwnsScale = input.explicitTextScale === undefined
    && input.environmentTextScale !== undefined;
  const metricScale = normalizeScale(input.explicitTextScale ?? input.environmentTextScale);
  return Object.freeze({
    metricScale,
    styleScale: input.stylesScaledByHost === true ? 1 : metricScale,
    allowHostFontScaling: !environmentOwnsScale,
  });
}
