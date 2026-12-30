import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ManagedAcquireInputV1Schema, readReviewedManagedEnrollmentIdentityV1, resolveManagedAcquireReviewV1 } from '../../machines/managed/actionsV1.js';
import { ManagedMachineEnrollmentIdentityV1Schema, type ManagedMachineEnrollmentIdentityV1 } from '../../machines/managed/enrollmentIdentityV1.js';
import { ManagedCreationScopeRetentionChoiceV1Schema } from '../../machines/managed/managedMachineV1.js';
import { ManagedAcquireStartV1Schema } from '../../machines/managed/agentStartV1.js';
import { MachineSetupV1Schema } from '../../machines/managed/machineSetupV1.js';
import { ProviderNativeOptionFactsV1Schema } from '../../machines/managed/providerFactsV1.js';
import type { ProviderNativeOptionFactsV1 } from '../../machines/managed/providerFactsV1.js';
import { describeManagedSize, describeRetention, formatProviderAmount, formatPriceUnit, formatRetentionDuration,
  presentManagedCost, resolveManagedConfigurationCost } from '../../machines/managed/configurationPresentation.js';
import { resolveMachineRetentionNativeIntentV1 } from '../../machines/managed/resolveMachineRetentionPolicyV1.js';
import { resolvePluginLocalizedStringV2Text } from '../../plugins/contributions/publicTypes.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import type { ActionInputOption } from '../actionInputHintsRuntime.js';
import { MANAGED_RETENTION_SCOPE_APPROVAL_FIELD } from './machineInputHints.js';
import { ADMIN_ACCESS_OPTIONS } from './machine/adminAccess.js';
import { selectTeamCredentialSourcesForApproval } from './teamCredentialApproval.js';
import { readRecord } from '../../inputs/inputRecords.js';

const reviewSchema = lazyZodSchema(() => z.strictObject({
  homeId: z.string(), provider: z.string(), name: z.optional(z.string()), size: z.string(),
  price: z.string(), lifetime: z.string(),
  creationScopeRetention: z.optional(ManagedCreationScopeRetentionChoiceV1Schema.def.shape.effect),
  wakeOnAcceptedMessage: z.optional(z.boolean()), workspaceAttachment: z.optional(z.string()),
  // RELOAD 78 retained raw native facts. Read those through the same presenter as new reviews.
  nativeFacts: z.optional(z.pipe(z.union([z.string(), ProviderNativeOptionFactsV1Schema]),
    z.transform(value => typeof value === 'string' ? value : describeNativeChoices(value)))),
  enrollmentIdentity: z.optional(ManagedMachineEnrollmentIdentityV1Schema),
  presetAdminAccess: z.optional(z.enum(ADMIN_ACCESS_OPTIONS.map(option => option.value))),
  setup: z.optional(MachineSetupV1Schema), agentStart: z.optional(ManagedAcquireStartV1Schema),
}));

function describeNativeChoices(facts: ProviderNativeOptionFactsV1): string {
  // Keep the recorded size title and dimensions together, as on the configuration receipt.
  return [facts.size ? describeManagedSize(resolvePluginLocalizedStringV2Text(facts.size.title), facts.size) : null,
    ...[facts.image, facts.location, facts.network, facts.duration].flatMap(fact => fact ? [resolvePluginLocalizedStringV2Text(fact.title)] : []),
    facts.monthlyCapStatus === undefined ? null : facts.monthlyCapStatus === 'none' ? 'No monthly cap' : 'Monthly cap unavailable']
    .filter((part): part is string => part !== null).join(' · ');
}

const SIZE_UNKNOWN = 'Size unavailable';
const PRICE_UNKNOWN = presentManagedCost({ kind: 'unpriced', provider: null }).value;

/**
 * The acquire's one fact line: who makes it, its size and price when known, and how long it is kept. An unknown
 * size or price is left out rather than printed. A host that can name the kind ("Lima VM on Studio Mac") passes it
 * as `providerLabel`; `null` leaves the provider out when only a raw id is known.
 */
export function formatManagedAcquireReviewLine(review: Readonly<{ provider: string; size: string; price: string; lifetime: string }>,
  providerLabel?: string | null): string {
  return [providerLabel === undefined ? review.provider : providerLabel, review.size === SIZE_UNKNOWN ? null : review.size,
    review.price === PRICE_UNKNOWN ? null : review.price, review.lifetime].filter((part): part is string => Boolean(part)).join(' · ');
}

/** Only declared receipt facts enter review; provider input and credential bindings stay private. */
function projectReview(value: unknown) {
  const input = ManagedAcquireInputV1Schema.parse(value);
  const effect = resolveManagedAcquireReviewV1(input);
  const oneOffInput = 'enrollmentIdentity' in input ? input : undefined;
  const attachment = oneOffInput?.selection.attachWorkspace === true;
  // The rest of a preset's override stays private; the access it gives is what the person approves.
  const presetIdentity = oneOffInput ? undefined : readReviewedManagedEnrollmentIdentityV1(input);
  const facts = oneOffInput?.reviewedFacts;
  const launch = facts?.launch ?? oneOffInput?.selection.launch;
  const provider = facts?.provisioner
    ? resolvePluginLocalizedStringV2Text(facts.provisioner.title) : launch?.provider.pluginId ?? 'the selected provider';
  const size = facts?.nativeFacts?.size;
  const retention = effect.retention;
  const parking = facts && resolveMachineRetentionNativeIntentV1('stop', facts.retentionCapabilities.supportedIntents) === 'suspend'
    ? 'suspend' : 'stop';
  const keep = retention === undefined ? 'Default lifetime pending native admission'
    : describeRetention(retention, { parking })
      + (retention.kind === 'deadline' ? '; running work may be interrupted' : '');
  const expiry = facts?.retentionCapabilities.nativeExpiry;
  const nativeLifetime = expiry?.kind === 'unused' ? `Native expiry after ${formatRetentionDuration(expiry.afterMs)} without provider activity`
    : expiry?.kind === 'deadline' ? `Native expiry at ${new Date(expiry.at).toLocaleString()}; running work may be interrupted`
      : facts?.retentionCapabilities.finiteOnly ? 'Finite provider lifetime; exact expiry unavailable' : undefined;
  const lifetime = nativeLifetime ? `${keep} · ${nativeLifetime}` : keep;
  const cost = resolveManagedConfigurationCost({ prices: facts?.prices, billing: facts?.billing, provider });
  return {
    homeId: effect.homeId, provider, ...(launch ? { name: launch.name } : {}),
    size: size ? resolvePluginLocalizedStringV2Text(size.title) : SIZE_UNKNOWN,
    price: cost.kind === 'price' ? cost.prices.map(price => [
      price.label === undefined ? null : resolvePluginLocalizedStringV2Text(price.label),
      `${formatProviderAmount(price)} ${formatPriceUnit(price.unit)}`, price.source,
    ].filter(Boolean).join(' · ')).join('; ') : presentManagedCost(cost).value,
    lifetime, ...(input.creationScopeRetention ? { creationScopeRetention: input.creationScopeRetention.effect } : {}),
    ...(facts?.nativeFacts ? { nativeFacts: describeNativeChoices(facts.nativeFacts) } : {}),
    ...(effect.wakeOnAcceptedMessage === undefined ? {} : { wakeOnAcceptedMessage: effect.wakeOnAcceptedMessage }),
    ...(attachment ? { workspaceAttachment: 'Uses your existing workspace. Happier copies a small helper into ~/.happier.' }
      : oneOffInput ? { enrollmentIdentity: oneOffInput.enrollmentIdentity }
        : presetIdentity?.kind === 'dedicatedDaemonUser' ? { presetAdminAccess: presetIdentity.adminAccessAtCreation } : {}),
    ...(facts?.setup ? { setup: facts.setup } : {}), ...(input.agentStart ? { agentStart: input.agentStart } : {}),
  };
}

export const managedAcquireApprovalPresentation = {
  teamCredentialSources: (input: unknown) => {
    const request = readRecord(input);
    const serverId = readRecord(request.selection).homeId;
    return { ...selectTeamCredentialSourcesForApproval(request.agentStart),
      ...(typeof serverId === 'string' ? { serverId } : {}) };
  },
  projectInput: projectReview,
  inputSchema: reviewSchema,
  inputHints: { fields: [
    { path: 'homeId', title: 'Home', widget: 'text', required: true },
    { path: 'provider', title: 'Provider', widget: 'text', required: true },
    { path: 'name', title: 'Machine name', widget: 'text' },
    { path: 'size', title: 'Selected size', widget: 'text', required: true },
    { path: 'price', title: 'Provider price', widget: 'text', required: true },
    { path: 'lifetime', title: 'Keep and lifetime', widget: 'text', required: true },
    MANAGED_RETENTION_SCOPE_APPROVAL_FIELD,
    { path: 'wakeOnAcceptedMessage', title: 'Wake on accepted message', widget: 'boolean' },
    { path: 'workspaceAttachment', title: 'Workspace attachment', widget: 'text' },
    { path: 'nativeFacts', title: 'Selected native choices', widget: 'text' },
    { path: 'enrollmentIdentity.role', title: 'Enrollment identity', widget: 'select', options: Object.values({
      server: { value: 'server', label: 'Runs as a dedicated user on the machine.\nSetup asks for a separate Linux user for each person\'s agents.',
        labelKey: 'managedMachines.identity.approvalServer' },
      deployTarget: { value: 'deployTarget', label: 'Runs as a dedicated user on the machine.\nSetup asks for a separate Linux user for each person\'s agents.',
        labelKey: 'managedMachines.identity.approvalDeployTarget' },
      personal: { value: 'personal', label: 'Runs as your existing account on your personal machine. No separate Happier user is set up.',
        labelKey: 'managedMachines.identity.approvalPersonal' },
      adopted: { value: 'adopted', label: 'Runs as the existing account on the adopted machine. No separate Happier user is set up.',
        labelKey: 'managedMachines.identity.approvalAdopted' },
      sandbox: { value: 'sandbox', label: 'Runs as a process inside the sandbox. No separate user is set up.',
        labelKey: 'managedMachines.identity.approvalSandbox' },
    } satisfies Record<ManagedMachineEnrollmentIdentityV1['role'], ActionInputOption>) },
    { path: 'enrollmentIdentity.username', title: 'Happier user', widget: 'text' },
    { path: 'enrollmentIdentity.serviceMode', title: 'Service', widget: 'select', options: [
      { value: 'user', label: 'User service', labelKey: 'managedMachines.identity.approvalUserService' },
    ] },
    { path: 'enrollmentIdentity.adminAccessAtCreation', title: 'Administrator access', widget: 'select', options: ADMIN_ACCESS_OPTIONS },
    { path: 'presetAdminAccess', title: 'Administrator access', widget: 'select', options: ADMIN_ACCESS_OPTIONS },
    { path: 'enrollmentIdentity.administrator.username', title: 'Administrator account', widget: 'text' },
    { path: 'setup', title: 'Machine setup', widget: 'json' },
    { path: 'agentStart', title: 'Agent startup', widget: 'json' },
  ] },
  // The fact line names who makes the machine in words and the title names the machine: both values stay in Details,
  // never a second row.
  technicalInputPaths: ['homeId', 'provider', 'name'],
  summary: (input: unknown) => formatManagedAcquireReviewLine(projectReview(input)),
} satisfies NonNullable<PreNormalizedActionSpec['approvalPresentation']>;
