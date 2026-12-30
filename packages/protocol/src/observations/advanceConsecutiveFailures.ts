export function advanceConsecutiveFailures(previous: number, failed: boolean): number {
  return failed ? previous + 1 : 0;
}
