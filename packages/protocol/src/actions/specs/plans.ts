import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { AccountPlanResponseV1Schema, AlwaysOnAddOnSetInputV1Schema, AlwaysOnAddOnSetResultV1Schema,
  AlwaysOnServerEnrollmentSetInputV1Schema, AlwaysOnServerEnrollmentSetResultV1Schema,
  PlanResetRedeemByGrantInputV1Schema, PlanResetRedeemResultV1Schema } from '../../plans/accountPlanV1.js';
import { ACCOUNT_PLAN_GET_ACTION_ID, ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1, ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1, BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
  HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1, MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
  MACHINE_MAINTENANCE_SET_ACTION_ID_V1, PLANS_RESET_REDEEM_ACTION_ID } from '../actionIds.js';
import {
  MachineMaintenanceGetInputV1Schema,
  MachineMaintenanceGetResultV1Schema,
  MachineMaintenanceSetInputV1Schema,
  MachineMaintenanceSetResultV1Schema,
} from '../../machines/maintenanceWindowV1.js';
import { HomeMonitorPlacementSetInputV1Schema, HomeMonitorPlacementSetResultV1Schema } from '../../automations/automationApiV3.js';
import { homeDomainActionRow } from './homeDomainRow.js';
import { SupporterCodeV1Schema } from '../../plans/supporterV1.js';
import { TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1, TEAM_BILLING_PORTAL_OPEN_ACTION_ID_V1 } from '../../teams/actionIdsV1.js';
import { TeamRefInputV1Schema } from '../../teams/team.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';

const EmptyObjectSchema = z.strictObject({});
const OpenedSchema = z.strictObject({ opened: z.literal(true) });
const nonEmpty = z.string().check(z.minLength(1));
const trimmed = z.string().check(z.trim(), z.minLength(1));
const natural = z.int().check(z.minimum(0));
const BillingCheckoutOpenInputSchema = z.strictObject({
  offerId: trimmed,
  interval: z.enum(['month', 'year', 'once']),
  amountMinor: z.optional(z.int().check(z.positive())),
  storeProductId: z.optional(trimmed),
});
const BillingManageOpenInputSchema = z.strictObject({ target: z.optional(trimmed) });
const SupporterCodeApplyInputSchema = lazyZodSchema(() => z.strictObject({ code: SupporterCodeV1Schema }));
const SupporterProfileUpdateInputSchema = z.strictObject({
  publicName: z.optional(z.nullable(trimmed)),
  publicLink: z.optional(z.nullable(z.url().check(z.startsWith('https://')))),
  label: z.optional(z.boolean()),
});
const SupporterRingSetInputSchema = z.strictObject({ visible: z.boolean() });
const SupporterAskCloseInputSchema = z.strictObject({ ask: z.enum(['star', 'supporter_prompt']) });
const AppIconSetInputSchema = z.strictObject({ iconId: trimmed });
const SessionRetentionLeavingDismissInputSchema = z.strictObject({ through: natural });
const SessionExportInputSchema = z.strictObject({
  sessionId: z.optional(nonEmpty),
  all: z.optional(z.literal(true)),
  seqs: z.optional(z.array(natural).check(z.minLength(1))),
  format: z.enum(['markdown', 'json']),
}).check(z.superRefine((value, ctx) => {
  if ((value.sessionId === undefined) === (value.all === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'provide exactly one of sessionId or all', path: ['sessionId'] });
  }
  if (value.seqs !== undefined && value.sessionId === undefined) {
    ctx.addIssue({ code: 'custom', message: 'seqs requires sessionId', path: ['seqs'] });
  }
}));
export type SessionExportInput = z.infer<typeof SessionExportInputSchema>;
const NoticedRetentionRuleSchema = z.object({ retentionDays: natural, noticeDays: natural, floorAt: natural });
const RetentionTickSchema = z.object({ atMs: natural, messages: natural, pinned: z.boolean(), leaving: z.boolean() });
const UI_SURFACES = { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false, api: false } as const;

export const PLANS_ACTION_SPECS = lazyActionSpecArray(() => [
  homeDomainActionRow({
    id: ALWAYS_ON_SERVER_ENROLLMENT_SET_ACTION_ID_V1,
    title: 'Set Always-On for a Machine',
    description: 'Enable or disable Home-managed operations for this Machine. A plan lapse stops bundled monitoring and leaves Machine power unchanged.',
    approval: { result: 'required' },
    approvalPolicy: { agentDefault: 'authority' },
    safety: 'safe',
    sideEffectClass: 'write',
    cliPath: ['machines', 'always-on', 'enrollment', 'set'],
    path: '/v1/machines/always-on/enrollment/set',
    inputSchema: AlwaysOnServerEnrollmentSetInputV1Schema,
    outputSchema: AlwaysOnServerEnrollmentSetResultV1Schema,
    inputHints: { fields: [
      { path: 'machineId', title: 'Machine', widget: 'text', required: true },
      { path: 'enabled', title: 'Enable Always-On', widget: 'boolean', required: true },
    ] },
  }),
  homeDomainActionRow({
    id: MACHINE_MAINTENANCE_GET_ACTION_ID_V1,
    title: 'Get Machine maintenance policy',
    description: 'Read the configured maintenance window and standing update/reboot grants for a Machine.',
    approval: { result: 'required' },
    safety: 'safe',
    sideEffectClass: 'read',
    mcp: true,
    cliPath: ['machines', 'maintenance', 'get'],
    path: '/v1/machines/maintenance/get',
    inputSchema: MachineMaintenanceGetInputV1Schema,
    outputSchema: MachineMaintenanceGetResultV1Schema,
    inputHints: { fields: [
      { path: 'machineId', title: 'Machine', widget: 'text', required: true },
    ] },
  }),
  homeDomainActionRow({
    id: MACHINE_MAINTENANCE_SET_ACTION_ID_V1,
    title: 'Set Machine maintenance policy',
    description: 'Set the maintenance window and standing reboot, OS update, and Happier update grants for a Machine.',
    approval: { result: 'required' },
    approvalPolicy: { agentDefault: 'authority' },
    safety: 'safe',
    sideEffectClass: 'write',
    cliPath: ['machines', 'maintenance', 'set'],
    path: '/v1/machines/maintenance/set',
    inputSchema: MachineMaintenanceSetInputV1Schema,
    outputSchema: MachineMaintenanceSetResultV1Schema,
    inputHints: { fields: [
      { path: 'machineId', title: 'Machine', widget: 'text', required: true },
      { path: 'window', title: 'Maintenance window', widget: 'text' },
      { path: 'grants', title: 'Standing maintenance grants', widget: 'text', required: true },
    ] },
  }),
  homeDomainActionRow({
    id: HOME_MONITOR_PLACEMENT_SET_ACTION_ID_V1,
    title: 'Configure a Home health monitor',
    description: 'Place a built-in health monitor on the current Home, move it back to a Machine, or disable Home placement.',
    approval: { result: 'required' },
    approvalPolicy: { agentDefault: 'authority' },
    safety: 'safe',
    sideEffectClass: 'write',
    cliPath: ['deployments', 'health', 'monitor-placement', 'set'],
    path: '/v1/automations/home-monitor/placement',
    inputSchema: HomeMonitorPlacementSetInputV1Schema,
    outputSchema: HomeMonitorPlacementSetResultV1Schema,
    inputHints: { fields: [
      { path: 'automationId', title: 'Automation', widget: 'text', required: true },
      { path: 'placement', title: 'Placement', widget: 'text', required: true },
    ] },
  }),
  homeDomainActionRow({
    id: ALWAYS_ON_ADD_ON_SET_ACTION_ID_V1,
    title: 'Set monthly Always-On add-on units',
    description: 'Change the monthly quantity of Managed Servers or Monitor Packs on the current Home.',
    approval: { result: 'required' },
    approvalPolicy: { agentDefault: 'authority' },
    safety: 'safe',
    sideEffectClass: 'external',
    cliPath: ['billing', 'always-on', 'add-ons', 'set'],
    path: '/v1/billing/always-on/add-ons/set',
    inputSchema: AlwaysOnAddOnSetInputV1Schema,
    outputSchema: AlwaysOnAddOnSetResultV1Schema,
    inputHints: { fields: [
      { path: 'addOn', title: 'Add-on', widget: 'text', required: true },
      { path: 'units', title: 'Monthly units', widget: 'number', required: true },
    ] },
  }),
  {
    id: TEAM_BILLING_PORTAL_OPEN_ACTION_ID_V1,
    title: 'Open Team billing portal',
    description: 'Open a Team owner’s billing session in their browser.',
    safety: 'safe',
    sideEffectClass: 'external',
    approval: { result: 'required' },
    placements: [],
    executionPlacement: 'client',
    requiredAuthority: 'present_user',
    surfaces: UI_SURFACES,
    inputSchema: TeamRefInputV1Schema,
    outputSchema: OpenedSchema,
    inputHints: { fields: [{ path: 'teamId', title: 'Team', widget: 'text', required: true }] },
  },
  {
    id: TEAM_BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
    title: 'Open Team checkout',
    description: 'Open the Team owner’s paid seats checkout in a connected browser or desktop app.',
    safety: 'safe',
    sideEffectClass: 'external',
    approval: { result: 'required' },
    approvalPolicy: { agentDefault: 'authority', requiredSurfaces: ['agent', 'mcp', 'cli'] },
    placements: [],
    executionPlacement: 'client',
    requiredAuthority: 'account_automation',
    surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
    cli: { acceptsServerId: true, commands: [{ path: ['teams', 'billing', 'checkout'], visibility: 'canonical' }] },
    inputSchema: TeamRefInputV1Schema,
    outputSchema: OpenedSchema,
    inputHints: { fields: [{ path: 'teamId', title: 'Team', widget: 'text', required: true }] },
  },
  // A read of the requester's own Account: the Home answers for the
  // authenticated requester, so every surface shares the one Home transport.
  homeDomainActionRow({
    id: ACCOUNT_PLAN_GET_ACTION_ID,
    title: 'Get account plan',
    description: 'Read the account plan, its limits and the offers available on this server.',
    safety: 'safe',
    sideEffectClass: 'read',
    approval: { result: 'required' },
    mcp: true,
    cliPath: ['plans', 'get'],
    method: 'GET',
    path: '/v1/account/plan',
    outputSchema: AccountPlanResponseV1Schema,
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'Get account plan', fields: [] },
  }),

  homeDomainActionRow({
    id: PLANS_RESET_REDEEM_ACTION_ID,
    title: 'Use a plan reset',
    description: 'Apply one available personal reset to the current UTC month.',
    safety: 'safe', sideEffectClass: 'write',
    approval: { result: 'required' },
    approvalPolicy: { agentDefault: 'authority' },
    mcp: true,
    cliPath: ['plans', 'reset', 'redeem'],
    path: '/v1/account/plan/resets/redeem',
    inputSchema: PlanResetRedeemByGrantInputV1Schema,
    outputSchema: PlanResetRedeemResultV1Schema,
    inputHints: { fields: [{ path: 'grantId', title: 'Reset', widget: 'text', required: true }] },
  }),
  {
    id: BILLING_CHECKOUT_OPEN_ACTION_ID_V1,
    title: 'Open checkout',
    description: 'Open checkout for an offer in a connected Happier app.',
    safety: 'safe',
    sideEffectClass: 'external',
    approval: { result: 'required' },
    approvalPolicy: { agentDefault: 'authority', requiredSurfaces: ['agent', 'mcp', 'cli'], uiConfirmation: 'direct' },
    placements: [],
    executionPlacement: 'client',
    requiredAuthority: 'account_automation',
    surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
    bindings: { mcpToolName: 'billing_checkout_open' },
    cli: { acceptsServerId: true, commands: [{ path: ['billing', 'checkout', 'open'], visibility: 'canonical' }] },
    outputSchema: OpenedSchema,
    inputSchema: BillingCheckoutOpenInputSchema,
    inputHints: {
      title: 'Open checkout',
      fields: [
        { path: 'offerId', title: 'Offer', widget: 'text', required: true },
        {
          path: 'interval',
          title: 'Interval',
          widget: 'select',
          required: true,
          options: [
            { value: 'month', label: 'Monthly' },
            { value: 'year', label: 'Yearly' },
            { value: 'once', label: 'Once' },
          ],
        },
        { path: 'amountMinor', title: 'Amount (minor units)', widget: 'text' },
        { path: 'storeProductId', title: 'Store product', widget: 'text' },
      ],
    },
  },
  {
    id: 'billing.manage.open',
    title: 'Manage billing',
    description: 'Open the billing provider’s email-code portal on this device. The result never carries the portal URL.',
    safety: 'safe',
    sideEffectClass: 'external',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    requiredAuthority: 'account_automation',
    surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
    bindings: { mcpToolName: 'billing_manage_open' },
    cli: { acceptsServerId: true, commands: [{ path: ['billing', 'manage', 'open'], visibility: 'canonical' }] },
    outputSchema: OpenedSchema,
    inputSchema: BillingManageOpenInputSchema,
    inputHints: {
      title: 'Manage billing',
      fields: [{ path: 'target', title: 'Target', widget: 'text' }],
    },
  },
  {
    id: 'billing.restore',
    title: 'Restore purchases',
    description: 'Re-read store purchases on this device. Unsupported on web.',
    safety: 'safe',
    sideEffectClass: 'write',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    requiredAuthority: 'account_automation',
    surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
    bindings: { mcpToolName: 'billing_restore' },
    cli: { acceptsServerId: true, commands: [{ path: ['billing', 'restore'], visibility: 'canonical' }] },
    outputSchema: z.strictObject({ restored: z.literal(true) }),
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'Restore purchases', fields: [] },
  },
  {
    id: 'billing.refresh',
    title: 'Refresh billing',
    description: 'Re-check purchases for this account with the billing provider.',
    safety: 'safe',
    sideEffectClass: 'write',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'Refresh billing', fields: [] },
  },
  {
    id: 'supporter.code.apply',
    title: 'Apply supporter code',
    description: 'Apply a supporter code on this device. Agents never take the code.',
    safety: 'safe',
    sideEffectClass: 'write',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    inputSchema: SupporterCodeApplyInputSchema,
    inputHints: {
      title: 'Apply supporter code',
      fields: [{ path: 'code', title: 'Supporter code', widget: 'text', required: true }],
    },
  },
  {
    id: 'supporter.profile.get',
    title: 'Get supporter profile',
    description: 'Read the supporter profile: public name, public link and issue label.',
    safety: 'safe',
    sideEffectClass: 'read',
    approval: { result: 'required' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    outputSchema: SupporterProfileUpdateInputSchema,
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'Get supporter profile', fields: [] },
  },
  {
    id: 'supporter.profile.update',
    title: 'Update supporter profile',
    description: 'Change what the public supporter wall and credits show. Null turns a field off. Public, so agents ask first by default.',
    safety: 'safe',
    sideEffectClass: 'write',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    inputSchema: SupporterProfileUpdateInputSchema,
    inputHints: {
      title: 'Update supporter profile',
      fields: [
        { path: 'publicName', title: 'Public name', widget: 'text' },
        { path: 'publicLink', title: 'Public link', widget: 'text' },
        { path: 'label', title: 'Supporter issue label', widget: 'boolean' },
      ],
    },
  },
  {
    id: 'supporter.credits.list',
    title: 'List supporter credits',
    description: 'List the public supporter credits.',
    safety: 'safe',
    sideEffectClass: 'read',
    approval: { result: 'required' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    outputSchema: z.object({ supporters: z.array(z.object({ name: nonEmpty, link: z.optional(z.url()) })) }),
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'List supporter credits', fields: [] },
  },
  {
    id: 'supporter.ring.set',
    title: 'Show supporter ring',
    description: 'Show or hide the supporter ring others see on your avatar. Agents ask first by default.',
    safety: 'safe',
    sideEffectClass: 'write',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    inputSchema: SupporterRingSetInputSchema,
    inputHints: {
      title: 'Show supporter ring',
      fields: [{ path: 'visible', title: 'Visible', widget: 'boolean', required: true }],
    },
  },
  {
    id: 'supporter.github.link',
    title: 'Link GitHub for supporter perks',
    description: 'Link a GitHub account for the supporter issue label and sponsor perks. UI only.',
    safety: 'safe',
    sideEffectClass: 'external',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'Link GitHub', fields: [] },
  },
  {
    id: 'supporter.ask.close',
    title: 'Close supporter ask',
    description: 'Close the star ask or the supporter prompt for this account for good.',
    safety: 'safe',
    sideEffectClass: 'write',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    inputSchema: SupporterAskCloseInputSchema,
    inputHints: {
      title: 'Close supporter ask',
      fields: [
        {
          path: 'ask',
          title: 'Ask',
          widget: 'select',
          required: true,
          options: [
            { value: 'star', label: 'Star ask' },
            { value: 'supporter_prompt', label: 'Supporter prompt' },
          ],
        },
      ],
    },
  },
  {
    id: 'github.star.status',
    title: 'Get GitHub star status',
    description: 'Check whether the machine GitHub CLI account has starred the Happier repository.',
    safety: 'safe',
    sideEffectClass: 'read',
    approval: { result: 'required' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    outputSchema: z.object({ starred: z.boolean() }),
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'Get GitHub star status', fields: [] },
  },
  {
    // UI only, never agent-reachable: GitHub's terms name automated starring, and approval
    // defaults are user-changeable, so an agent path could become automatic.
    id: 'github.star',
    title: 'Star Happier on GitHub',
    description: 'Star the Happier repository through the machine GitHub CLI. UI only.',
    safety: 'safe',
    sideEffectClass: 'external',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'Star Happier on GitHub', fields: [] },
  },
  {
    id: 'app.icon.list',
    title: 'List app icons',
    description: 'List the app icons on this device, with locked icons marked.',
    safety: 'safe',
    sideEffectClass: 'read',
    approval: { result: 'required' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    outputSchema: z.object({ icons: z.array(z.object({ id: nonEmpty, name: nonEmpty })) }),
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'List app icons', fields: [] },
  },
  {
    id: 'app.icon.set',
    title: 'Set app icon',
    description: 'Set the app icon on this device.',
    safety: 'safe',
    sideEffectClass: 'write',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    inputSchema: AppIconSetInputSchema,
    inputHints: {
      title: 'Set app icon',
      fields: [{ path: 'iconId', title: 'Icon', widget: 'text', required: true }],
    },
  },
  {
    id: 'session.retention.leaving.list',
    title: 'List sessions leaving',
    description: 'List sessions due to leave the cloud under the retention policy, with titles decrypted on this device.',
    safety: 'safe',
    sideEffectClass: 'read',
    approval: { result: 'required' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    outputSchema: z.object({ count: natural, sessions: z.array(z.object({ id: nonEmpty, leavesAt: natural, title: z.nullable(z.string()) })) }),
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'List sessions leaving', fields: [] },
  },
  {
    id: 'session.retention.leaving.dismiss',
    title: 'Dismiss leaving notice',
    description: 'Hide the sessions-leaving notice on this device until the given time.',
    safety: 'safe',
    sideEffectClass: 'write',
    approval: { result: 'none' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    inputSchema: SessionRetentionLeavingDismissInputSchema,
    inputHints: {
      title: 'Dismiss leaving notice',
      fields: [{ path: 'through', title: 'Dismiss through (epoch ms)', widget: 'text', required: true }],
    },
  },
  {
    id: 'session.retention.summary.get',
    title: 'Get retention summary',
    description: 'Read the account session retention summary.',
    safety: 'safe',
    sideEffectClass: 'read',
    approval: { result: 'required' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    outputSchema: z.object({ rule: z.nullable(NoticedRetentionRuleSchema), windowDays: natural, sessions: natural, ticks: z.array(RetentionTickSchema), pinnedOlderThanCutoff: natural }),
    inputSchema: EmptyObjectSchema,
    inputHints: { title: 'Get retention summary', fields: [] },
  },
  {
    id: 'session.export',
    title: 'Export sessions',
    description: 'Export one session, selected messages of it, or every session as a Markdown or JSON file on this device.',
    safety: 'safe',
    sideEffectClass: 'read',
    approval: { result: 'required' },
    placements: [],
    executionPlacement: 'client',
    surfaces: UI_SURFACES,
    outputSchema: z.object({ saved: z.boolean(), failedSessionIds: z.optional(z.array(nonEmpty)), skippedExternalCount: z.optional(natural) }),
    inputSchema: SessionExportInputSchema,
    inputHints: {
      title: 'Export sessions',
      fields: [
        { path: 'sessionId', title: 'Session id', widget: 'text' },
        { path: 'all', title: 'Every session', widget: 'boolean' },
        { path: 'seqs', title: 'Message seqs', widget: 'text_list', listSeparator: 'comma' },
        {
          path: 'format',
          title: 'Format',
          widget: 'select',
          required: true,
          options: [
            { value: 'markdown', label: 'Markdown' },
            { value: 'json', label: 'JSON' },
          ],
        },
      ],
    },
  },
] as const satisfies readonly PreNormalizedActionSpec[]);

export type PlanClientActionId = Exclude<
  Extract<(typeof PLANS_ACTION_SPECS)[number], { executionPlacement: 'client' }>['id'],
  'session.export'
>;

let planClientActionIds: ReadonlySet<string> | undefined;

export function isPlanClientActionId(actionId: string): actionId is PlanClientActionId {
  planClientActionIds ??= new Set(PLANS_ACTION_SPECS
    .filter(spec => spec.executionPlacement === 'client' && spec.id !== 'session.export')
    .map(spec => spec.id));
  return planClientActionIds.has(actionId);
}
