import { formatHappierDataBytes } from '@happier-dev/plugin-ui/components';

export { approxRowsLabel, countLabel, formatCount } from './counts.js';

/** Storage bytes (D27 #1) from the producer's decimal counter; a missing figure is null, never 0. */
export function bytesLabel(bytes: string | undefined): string | null {
  if (bytes === undefined) return null;
  const value = Number(bytes);
  return Number.isFinite(value)
    ? formatHappierDataBytes(value, { kind: 'storage' })
    : null;
}
