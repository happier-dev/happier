import { PLUGIN_SESSION_HOOK_INSTALL_ACTION_ID_V1 } from '../actions/actionIds.js';
import type { ActionSpec } from '../actions/actionSpecs.js';
import { PluginSessionHookInstallPreparedInputV1Schema } from '../sessions/external/hookManagementV1.js';

/** Projects the operands for placement and execution without changing the retained review. */
export function parseRetainedApprovalActionInput(
  spec: Pick<ActionSpec, 'id' | 'inputSchema'>,
  input: unknown,
): ReturnType<ActionSpec['inputSchema']['safeParse']> {
  if (spec.id === PLUGIN_SESSION_HOOK_INSTALL_ACTION_ID_V1) {
    const prepared = PluginSessionHookInstallPreparedInputV1Schema.safeParse(input);
    if (prepared.success) {
      const { agent, expectedPreviewId } = prepared.data;
      return { success: true, data: { agent, expectedPreviewId } };
    }
  }
  return spec.inputSchema.safeParse(input);
}
