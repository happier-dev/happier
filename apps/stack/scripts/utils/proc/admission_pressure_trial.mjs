import { DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import { isTypeScriptCompilationClass } from '../dev_targets/command_resources.mjs';

export const NL3_ADMISSION_HOST = 'nldw3-5-36-33';
// nl3 pre-trial max 10 s headroom loss: 3.56 GiB. Compiler continuation
// after minute one: 3.25 GiB (Part 3), 4.01 GiB (Reviews). Round up.
const headroomMarginKiB = Math.ceil(4.02 * 1024 * 1024);
const psiWindowMs = 10_000;
// The observed Part 3 compiler reached 90% of growth at 57.302 s.
const compilerLaunchIntervalMs = 58_000;

export function createAdmissionPressureTrial(startedAt) {
  let anchor;
  let latest;
  let windowStartedAt = -Infinity;
  let lastStartAt = -Infinity;

  return {
    observe({ availableMemoryKiB, memoryFullPressureAvg10 }, at) {
      if (at - windowStartedAt >= DEFAULT_FILE_CHANGE_CATCH_UP_MS) {
        anchor = latest;
        windowStartedAt = at;
      }
      latest = { at, availableMemoryKiB, psi: memoryFullPressureAvg10 };
    },
    headroom(sample) {
      let projectedLossKiB = 0;
      if (anchor) {
        const elapsedMs = Math.max(DEFAULT_FILE_CHANGE_CATCH_UP_MS, latest.at - anchor.at);
        const fallKiBPerMs = Math.max(0, anchor.availableMemoryKiB - latest.availableMemoryKiB) / elapsedMs;
        const lookAheadMs = latest.psi > anchor.psi ? psiWindowMs : DEFAULT_FILE_CHANGE_CATCH_UP_MS;
        projectedLossKiB = fallKiBPerMs * lookAheadMs;
      }
      return Math.max(0, Math.floor(sample.availableMemoryKiB - headroomMarginKiB - projectedLossKiB));
    },
    window(slots, now, incomingSlot) {
      let compilerReady = true;
      for (const slot of slots) {
        if (slot === incomingSlot) continue;
        const resourceClass = slot.resourceClass ?? slot.className;
        const unknownRecoveredClass = slot.recovered && !resourceClass;
        if (!unknownRecoveredClass && !isTypeScriptCompilationClass(resourceClass)) continue;
        // A negotiated launch report stays pending across recovery. Legacy
        // retained slots use the initial observation interval instead.
        const launchAt = slot.payloadStartedAt ?? (slot.reportsCompilerLaunch ? Infinity
          : slot.recovered ? startedAt : slot.admittedAt ?? Infinity);
        if (now - launchAt < compilerLaunchIntervalMs) {
          compilerReady = false;
          break;
        }
      }
      return { startReady: now - lastStartAt >= DEFAULT_FILE_CHANGE_CATCH_UP_MS, compilerReady };
    },
    started(at) { lastStartAt = at; },
  };
}
