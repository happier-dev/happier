import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

export const McpToolVisibilityV1Schema = lazyZodSchema(() => z.array(z.enum(['model', 'app'])));
export type McpToolVisibilityV1 = readonly z.infer<typeof McpToolVisibilityV1Schema>[number][];

const defaultVisibility: McpToolVisibilityV1 = Object.freeze(['model', 'app']);

/** MCP Apps 2026-01-26 defaults only omitted visibility to both consumers. */
export function readMcpToolVisibilityV1(metadata: Readonly<Record<string, unknown>> | undefined): McpToolVisibilityV1 {
  const ui = metadata?.ui;
  if (!ui || typeof ui !== 'object' || !Object.hasOwn(ui, 'visibility')) return defaultVisibility;
  const visibility = McpToolVisibilityV1Schema.safeParse((ui as { visibility: unknown }).visibility);
  return visibility.success ? [...new Set(visibility.data)] : [];
}
