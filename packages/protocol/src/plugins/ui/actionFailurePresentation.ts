import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { PluginActionFailureResponseV1Schema } from '../actions/failureResponse.js';
import { ActionExecuteFailureSchema, type ActionExecuteFailure } from '../../actions/actionExecutionResult.js';

import type { ActionFailureCauseV1 } from '../../actions/actionFailureCauseV1.js';

const PluginUiOpenSurfaceRefusalReasonV1Schema = lazyZodSchema(() => z.enum([
  'plugin_surface_open_destination_unknown',
  'plugin_surface_open_destination_ambiguous',
  'plugin_surface_open_destination_platform_unavailable',
  'plugin_surface_open_destination_owner_unavailable',
  'plugin_surface_open_instance_key_unsupported',
  'plugin_surface_open_launch_input_unsupported',
  'plugin_surface_open_origin_unavailable',
  'plugin_surface_open_payload_invalid',
  'plugin_surface_open_sub_path_invalid',
  'plugin_surface_open_sub_path_unsupported',
  'plugin_surface_open_window_unsupported',
  'plugin_surface_open_temporary_unsupported',
  'plugin_surface_open_unavailable',
]));

type PluginUiOpenSurfaceRefusalReasonV1 = z.infer<typeof PluginUiOpenSurfaceRefusalReasonV1Schema>;

const openSurfacePhase = 'plugin.open_surface';

/** A typed specialization of the existing V1 code-only cause wire shape. */
export function projectPluginUiOpenSurfaceFailureCauseV1(reason: string) {
  const parsed = PluginUiOpenSurfaceRefusalReasonV1Schema.safeParse(reason);
  if (!parsed.success) return undefined;
  return {
    phase: openSurfacePhase,
    errorClass: 'Error',
    errorCode: null,
    httpStatus: null,
    nativeErrorReason: parsed.data,
  } satisfies ActionFailureCauseV1;
}

export function readPluginUiOpenSurfaceFailureReasonV1(
  cause: ActionFailureCauseV1 | undefined,
): PluginUiOpenSurfaceRefusalReasonV1 | undefined {
  if (cause?.phase !== openSurfacePhase || !('nativeErrorReason' in cause)) return undefined;
  return PluginUiOpenSurfaceRefusalReasonV1Schema.safeParse(cause.nativeErrorReason).data;
}

/** Presentation only: the Action's existing closed failure envelope owns the input. */
export const PluginUiPresentActionFailureRequestV1Schema = lazyZodSchema(() => z.strictObject({
  ...ActionExecuteFailureSchema.shape,
  // Reuse the author vocabulary already admitted by the Action failure owner.
  message: PluginActionFailureResponseV1Schema.shape.message,
  remediation: PluginActionFailureResponseV1Schema.shape.remediation,
  // Code-only failures can still use the presenter's generic fallback.
  error: z.optional(ActionExecuteFailureSchema.shape.error),
}));
export type PluginUiActionFailureV1 = Omit<z.infer<typeof PluginUiPresentActionFailureRequestV1Schema>, 'automationNotices'>
  & Pick<ActionExecuteFailure, 'automationNotices'>;
export const PluginUiActionFailurePresentationV1Schema = lazyZodSchema(() => z.strictObject({
  reason: z.string(),
  nextStep: z.nullable(z.string()),
  technicalDetails: z.array(z.strictObject({ key: z.string(), label: z.string(), value: z.string() })),
}));
export type PluginUiActionFailurePresentationV1 = z.infer<typeof PluginUiActionFailurePresentationV1Schema>;
