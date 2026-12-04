let capture: boolean | undefined;

/**
 * Capture metadata (`?capture`) selects the still, complete story at boot (the runtime reads the same
 * query). A still capture shows the real screens only, so the demo's own chrome and checklist stay out.
 */
export function isDemoCaptureStill(): boolean {
  capture ??=
    typeof window !== 'undefined' &&
    new URL(window.location.href).searchParams.has('capture');
  return capture;
}
