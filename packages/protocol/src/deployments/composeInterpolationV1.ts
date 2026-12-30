/**
 * The variables a Compose text names. Compose's escaped $$ is literal. A braced expression may hold others
 * (`${OVERRIDE:-${INNER}}`), so its match ends after its operator and the scan goes on inside.
 */
const reference = /\$\$|\$(?:\{([_a-zA-Z][_a-zA-Z0-9]*)(?:(:?[-+?])|\})?|([_a-zA-Z][_a-zA-Z0-9]*))/gu;

export type ComposeInterpolationReferenceV1 = Readonly<{
  name: string;
  /** `-`, `+` or `?`, with or without the colon. */
  operator?: string;
  /** Written as `$NAME`. */
  bare: boolean;
}>;

/** Rewrites each named reference: `text` is `$NAME`, `${NAME}`, or the start `${NAME:-` of a longer one. */
export function replaceComposeInterpolationV1(value: string,
  replace: (reference: ComposeInterpolationReferenceV1, text: string) => string): string {
  return value.replace(reference, (text: string, braced: string | undefined, operator: string | undefined, bare: string | undefined) => {
    const name = braced ?? bare;
    return name ? replace({ name, ...(operator ? { operator } : {}), bare: bare !== undefined }, text) : text;
  });
}

/** Default and required expressions still name an input; a default or an alternative says what happens without a value. */
export function composeInterpolationReferences(value: string): readonly Readonly<{ name: string; optional: boolean }>[] {
  const references: { name: string; optional: boolean }[] = [];
  replaceComposeInterpolationV1(value, ({ name, operator }, text) => {
    references.push({ name, optional: operator !== undefined && !operator.endsWith('?') });
    return text;
  });
  return references;
}
