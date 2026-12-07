// Systemic's controller operating reserve (2026-12-05 08:05 and 12-06 09:16 UTC)
// plus the measured retained peak with 1.5× headroom, as used for cold memory sizing.
// Budget the measured controller window of two speculative slots and one repair slot
// (2026-12-07 17:07–17:08 UTC). Use the mac3-linux exact replay while controller
// admission is blocked. The armed controller sampler will refine the peak.
const controllerHostReserveBytes = 28_000_000_000;
const peakRetainedPreparationBytes = 644_001_792;
const measuredPreparationSlots = 3;

export const CONTROLLER_DISK_FLOOR_BYTES = controllerHostReserveBytes
  + Math.ceil(peakRetainedPreparationBytes * 1.5) * measuredPreparationSlots;
