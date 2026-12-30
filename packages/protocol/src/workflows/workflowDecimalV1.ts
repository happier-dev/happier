import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

export const WorkflowDecimalV1Schema = lazyZodSchema(() => z.string().check(z.regex(/^(0|[1-9][0-9]*)$/, 'Expected a canonical nonnegative decimal string')));
export type WorkflowDecimalV1 = z.infer<typeof WorkflowDecimalV1Schema>;

/** Measurement operands permit signed fractions. Workflow sequence numbers remain nonnegative integers. */
export const WorkflowMeasurementDecimalV1Schema = lazyZodSchema(() =>
  z.string().check(z.regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/u)));
export type WorkflowExactDecimal = Readonly<{ units: bigint; scale: number }>;

/** From a validated measurement operand or a finite Number's canonical decimal text. */
export function parseWorkflowMeasurementDecimal(text: string): WorkflowExactDecimal {
  const [coefficient, exponent] = text.split('e');
  const decimalAt = coefficient!.indexOf('.');
  const fraction = decimalAt === -1 ? 0 : coefficient!.length - decimalAt - 1;
  const units = BigInt(coefficient!.replace('.', ''));
  const scale = fraction - Number(exponent ?? 0);
  return scale < 0 ? { units: units * 10n ** BigInt(-scale), scale: 0 } : { units, scale };
}

export function atWorkflowDecimalPrecision(value: WorkflowExactDecimal, precision: number): WorkflowExactDecimal {
  if (value.scale <= precision) return value;
  const divisor = 10n ** BigInt(value.scale - precision);
  const quotient = value.units / divisor;
  const remainder = value.units % divisor;
  const sign = remainder < 0n ? -1n : 1n;
  const adjustment = 2n * remainder * sign >= divisor ? sign : 0n;
  return { units: quotient + adjustment, scale: precision };
}

export function subtractWorkflowDecimals(left: WorkflowExactDecimal, right: WorkflowExactDecimal): WorkflowExactDecimal {
  const scale = Math.max(left.scale, right.scale);
  const leftUnits = left.units * 10n ** BigInt(scale - left.scale);
  const rightUnits = right.units * 10n ** BigInt(scale - right.scale);
  return { units: leftUnits - rightUnits, scale };
}

export function compareWorkflowDecimal(left: WorkflowExactDecimal, right: WorkflowExactDecimal): number {
  const { units } = subtractWorkflowDecimals(left, right);
  return units < 0n ? -1 : units > 0n ? 1 : 0;
}

export function formatWorkflowDecimal({ units, scale }: WorkflowExactDecimal): string {
  if (units === 0n) return '0';
  if (scale === 0) return String(units);
  const digits = String(units < 0n ? -units : units).padStart(scale + 1, '0');
  const fraction = digits.slice(-scale).replace(/0+$/u, '');
  return `${units < 0n ? '-' : ''}${digits.slice(0, -scale)}${fraction ? `.${fraction}` : ''}`;
}
