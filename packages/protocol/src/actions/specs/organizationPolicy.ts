import { z } from 'zod';
import { OrganizationPolicyProjectionSchema } from '../../organizationPolicy/organizationPolicyProjection.js';
import { OrganizationPolicyTemplateFormatSchema, OrganizationPolicyTemplatesResultSchema } from '../../organizationPolicy/organizationPolicyTemplates.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import {
  ORGANIZATION_POLICY_CHECK_ACTION_ID,
  ORGANIZATION_POLICY_CLI_ROOT,
  ORGANIZATION_POLICY_SHOW_ACTION_ID,
  ORGANIZATION_POLICY_TEMPLATES_ACTION_ID,
} from './organizationPolicyActionIdsV1.js';

export const OrganizationPolicyShowInputSchema = z.object({ machineId: z.string().trim().min(1).optional() }).strict();
export const OrganizationPolicyCheckInputSchema = OrganizationPolicyShowInputSchema.extend({ draftJson: z.string().optional() });
export const OrganizationPolicyTemplatesInputSchema = OrganizationPolicyCheckInputSchema.extend({ format: OrganizationPolicyTemplateFormatSchema.optional() });
export type OrganizationPolicyActionInput = z.infer<typeof OrganizationPolicyTemplatesInputSchema>;

const machineHint = { path: 'machineId', title: 'Machine id', widget: 'text' } as const;
const draftHint = { path: 'draftJson', title: 'Draft JSON', widget: 'text', description: 'Policy JSON to validate. For a local file, use --file.' } as const;
const base = {
  approval: { result: 'none' },
  safety: 'safe',
  sideEffectClass: 'read',
  executionPlacement: 'machine',
  originalExecution: { daemonIngressSurfaces: ['cli', 'ui'] },
  placements: [],
  surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
} as const;

export const ORGANIZATION_POLICY_ACTION_SPECS = [
  {
    ...base,
    id: ORGANIZATION_POLICY_SHOW_ACTION_ID,
    title: 'Show organization policy',
    description: 'Inspect the effective organization policy and its source on the selected Machine.',
    bindings: { mcpToolName: 'policy_show' },
    cli: { commands: [{ path: [ORGANIZATION_POLICY_CLI_ROOT, 'show'], visibility: 'canonical' }] },
    inputHints: { description: 'Inspect the effective organization policy and its source on the selected Machine.', fields: [machineHint] },
    inputSchema: OrganizationPolicyShowInputSchema,
    outputSchema: OrganizationPolicyProjectionSchema,
  },
  {
    ...base,
    id: ORGANIZATION_POLICY_CHECK_ACTION_ID,
    title: 'Check organization policy',
    description: 'Validate draft policy JSON or check the effective policy on the selected Machine.',
    bindings: { mcpToolName: 'policy_check' },
    cli: { commands: [{ path: [ORGANIZATION_POLICY_CLI_ROOT, 'check'], visibility: 'canonical' }] },
    inputHints: { description: 'Validate draft policy JSON or check the effective policy on the selected Machine.', fields: [machineHint, draftHint] },
    inputSchema: OrganizationPolicyCheckInputSchema,
    outputSchema: OrganizationPolicyProjectionSchema,
  },
  {
    ...base,
    id: ORGANIZATION_POLICY_TEMPLATES_ACTION_ID,
    title: 'Generate organization policy templates',
    description: 'Serialize validated draft JSON or a starter policy as managed deployment templates.',
    bindings: { mcpToolName: 'policy_templates' },
    cli: { commands: [{ path: [ORGANIZATION_POLICY_CLI_ROOT, 'templates'], visibility: 'canonical' }] },
    inputHints: { description: 'Create a managed deployment template from a validated draft policy or starter.', fields: [machineHint, draftHint, { path: 'format', title: 'Template format', widget: 'select', options: OrganizationPolicyTemplateFormatSchema.options.map(value => ({ value, label: value })) }] },
    inputSchema: OrganizationPolicyTemplatesInputSchema,
    outputSchema: OrganizationPolicyTemplatesResultSchema,
  },
] as const satisfies readonly PreNormalizedActionSpec[];
