// Systemic's 2026-12-07 19:57 UTC ruling budgets 14 GB of measured non-gate
// disk swings plus 4 GB for session writers to grow before operators can respond.
const controllerHostReserveBytes = 18_000_000_000;
// The controller sampler observed this allocated scratch peak on 2026-12-07.
// Apply the cold-memory sizing rule (1.5×) to the measured retained peak for
// each of the two speculative slots and one repair slot (17:07–17:08 UTC).
const peakRetainedPreparationBytes = 804_335_616;
const measuredPreparationSlots = 3;

export const CONTROLLER_DISK_FLOOR_BYTES = controllerHostReserveBytes
  + Math.ceil(peakRetainedPreparationBytes * 1.5) * measuredPreparationSlots;
