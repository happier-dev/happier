import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import {
  SHARED_SAVED_SECRET_ACTION_IDS_V1,
  SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1,
  SHARED_SAVED_SECRET_ACTION_METHODS_V1,
  SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1,
  SHARED_SAVED_SECRET_ACTION_PATHS_V1,
  SavedSecretRecipientPreparationV1Schema,
  type SavedSecretCatalogMutationsV1,
  type SharedSavedSecretPromoteInputV1,
} from '../../account/settings/savedSecretResourceActionsV1.js';
import { formatSharedSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { isSharedSavedSecretClientReadActionIdV1, SHARED_SAVED_SECRET_HOME_READ_ACTION_IDS_V1 } from '../../account/settings/savedSecretResourceActionIdsV1.js';
import { HostedWorkerSecretConsentV1Schema, SavedSecretResourceStoredContentV1Schema } from '../../account/settings/savedSecretResourceContentSchemaV1.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { homeDomainActionRow } from './homeDomainRow.js';

const READ_ACTIONS: ReadonlySet<string> = new Set(SHARED_SAVED_SECRET_HOME_READ_ACTION_IDS_V1);

const savedSecretAudienceCliInput = lazyZodSchema(() => {
  const shape = SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.shared.grants.set'].shape;
  return z.extend(SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.shared.grants.set'], {
    expectedRevision: z.optional(shape.expectedRevision),
    accountGrants: z.optional(shape.accountGrants),
    teamGrants: z.optional(shape.teamGrants),
    groupGrants: z.optional(shape.groupGrants),
    accountId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    teamId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  });
});

const consentReviewShape = { hostedWorkerConsents: z.optional(z.array(HostedWorkerSecretConsentV1Schema)) };
const createReviewSchema = lazyZodSchema(() => {
  const { storedContent: _content, keyEnvelopes: _envelopes, ...review } = SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.shared.create'].shape;
  return z.strictObject({ ...review, ...consentReviewShape });
});
const updateReviewSchema = lazyZodSchema(() => {
  const { storedContent: _content, keyEnvelopes: _envelopes, brokerWithdrawal: _withdrawal, ...review }
    = SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.shared.update'].shape;
  return z.strictObject({ ...review, ...consentReviewShape });
});
const deleteReviewSchema = lazyZodSchema(() => {
  const { resourceId, expectedRevision, onlyIfUnshared, removeWithoutBrokerWithdrawal }
    = SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.shared.delete'].shape;
  return z.strictObject({ resourceId, expectedRevision, onlyIfUnshared, removeWithoutBrokerWithdrawal });
});

/**
 * The operands a reviewer reads: who gets the secret and which hosted uses it allows, never its value or
 * keys. Absent optional operands have no JSON value in approval previews and public receipts.
 */
function projectReviewOperands(input: object, shape: object): Record<string, unknown> {
  const projection: Record<string, unknown> = Object.fromEntries(Object.entries(input).filter(
    ([key, value]) => value !== undefined && Object.hasOwn(shape, key)));
  if ('storedContent' in input && Object.hasOwn(shape, 'hostedWorkerConsents')) {
    const content = SavedSecretResourceStoredContentV1Schema.parse(input.storedContent);
    if (content.t === 'plain' && 'hostedWorkerConsents' in content.v && content.v.hostedWorkerConsents !== undefined) {
      projection.hostedWorkerConsents = content.v.hostedWorkerConsents;
    }
  }
  return projection;
}

/** What a promotion may change besides its secrets. The review names each one present, never its content. */
const PROMOTION_CHANGES = {
  nextSettings: 'Account Settings', profileMutations: 'Profiles', opaquePresetRewrites: 'Presets',
  remoteHostMutation: 'Remote hosts', notificationChannelMutation: 'Notification channels',
  connectedAccountCredentialMutation: 'Connected account credential',
} as const;
const PROMOTION_CATALOG_CHANGES = {
  mcp: 'MCP servers', acp: 'ACP agents', providerConnections: 'Provider connections',
  connectedConfigurations: 'Connected account configurations', connectedPurposes: 'Connected account purposes',
  registrySources: 'Registry sources',
} as const satisfies Record<keyof SavedSecretCatalogMutationsV1, string>;

function namePromotionChanges(input: SharedSavedSecretPromoteInputV1): string[] {
  const has = (value: unknown) => Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null;
  const named = (labels: Readonly<Record<string, string>>, source: object) =>
    Object.entries(labels).flatMap(([key, label]) => has(Reflect.get(source, key)) ? [label] : []);
  return [...named(PROMOTION_CHANGES, input), ...named(PROMOTION_CATALOG_CHANGES, input.catalogMutations ?? {})];
}

/** Recipients read by name. A Group id carries no Team here, so it stays an id. */
const recipientReference: NonNullable<NonNullable<PreNormalizedActionSpec['approvalPresentation']>['referenceForField']> = (path, value) => {
  const kind = /(?:^|\.)(account|team)Grants(?:\.\[\])?$/.exec(path)?.[1];
  return typeof value === 'string' && value && (kind === 'account' || kind === 'team') ? { kind, id: value } : undefined;
};

/** An Action on one existing shared secret reads by that secret's name. A new one has no name to look up yet. */
const existingSecretPresentation: NonNullable<PreNormalizedActionSpec['approvalPresentation']> = {
  referenceForField: (path, value, ...rest) => (path === 'resourceId' || path === 'ref') && typeof value === 'string' && value
    ? { kind: 'savedSecret', id: path === 'ref' ? value : formatSharedSavedSecretRefV1(value) } : recipientReference(path, value, ...rest),
};

const personDescriptions = {
  'secrets.shared.create': 'Save a new independently managed secret.',
  'secrets.shared.delete': 'Delete the selected Saved Secret.',
  'secrets.shared.disclosures.list': 'See who revealed or copied a Saved Secret you own, when it happened and the outcome. Secret values stay hidden.',
  'secrets.shared.grants.set': 'Replace the complete list of Accounts, Teams and Groups that can access this Saved Secret.',
  'secrets.shared.hostedCredentials.list': 'See which hosted credentials are available for the selected purpose without revealing their values.',
  'secrets.shared.list': 'See Saved Secrets available to your Account without exposing their values.',
  'secrets.shared.promote': 'Move a personal Saved Secret into shared management and update its references in Account Settings.',
  'secrets.shared.recipients.list': 'See who can receive this encrypted Saved Secret and whether they can open it. Keys and values stay hidden.',
  'secrets.shared.update': 'Rename the selected Saved Secret or rotate its value.',
};

export const SHARED_SAVED_SECRET_REVEAL_SURFACE = {
  id: 'secrets.shared.reveal',
  surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: false, voice: false, api: false },
} as const;

export const SHARED_SAVED_SECRET_ACTION_SPECS: readonly PreNormalizedActionSpec[] = lazyActionSpecArray(() => Object.freeze(
  SHARED_SAVED_SECRET_ACTION_IDS_V1.map((id): PreNormalizedActionSpec => {
    if (id === 'secrets.shared.repair') return {
      id, title: 'Finish sharing Saved Secret', description: 'Prepare owed key envelopes for the already-approved audience at the exact Saved Secret revision.',
      sessionAllowedOutcome: false,
      safety: 'danger', sideEffectClass: 'write', executionPlacement: 'client',
      approval: { result: 'required', flow: 'deferred' }, approvalPolicy: { uiConfirmation: 'direct' }, placements: [],
      surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: false, voice: false },
      bindings: { mcpToolName: 'secrets_shared_repair' },
      cli: { acceptsServerId: true, commands: [{ path: ['secrets', 'shared', 'repair'], visibility: 'canonical' }] },
      inputSchema: SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id], outputSchema: SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[id],
      inputHints: { fields: [] }, approvalPresentation: existingSecretPresentation,
    };
    if (id === SHARED_SAVED_SECRET_REVEAL_SURFACE.id) return {
      id, title: 'Reveal shared Saved Secret', description: 'Display an exact managed Saved Secret only to the person in the app.',
      safety: 'danger', sideEffectClass: 'write', executionPlacement: 'client',
      approval: { result: 'optional', flow: 'deferred' }, approvalPolicy: { uiConfirmation: 'direct' }, placements: [],
      // CLI/Agent/MCP callers request it through the ordinary default Ask; the
      // value is shown only in the approving person's app and never returned.
      surfaces: SHARED_SAVED_SECRET_REVEAL_SURFACE.surfaces,
      bindings: { mcpToolName: 'secrets_shared_reveal' },
      cli: { acceptsServerId: true, commands: [{ path: ['secrets', 'shared', 'reveal'], visibility: 'canonical' }] },
      inputSchema: SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id], outputSchema: SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[id],
      inputHints: { fields: [] }, approvalPresentation: existingSecretPresentation,
    };
    if (isSharedSavedSecretClientReadActionIdV1(id)) return {
      id,
      ...(id === 'secrets.shared.disclosures.list'
        ? { title: 'Read Saved Secret disclosure history',
          description: 'Page who revealed or copied an owned shared Saved Secret, when, and with what outcome; never values.' }
        : { title: 'Check Saved Secret recipients',
          description: 'List the recipients of an owned encrypted Saved Secret and whether each can hold, or already holds, its key envelope; never values or keys.' }),
      // The answering app reads its own Home route as the person, the same reader its screen uses.
      safety: 'safe', sideEffectClass: 'read', requiredAuthority: 'account_automation', executionPlacement: 'client',
      approval: { result: 'required', flow: 'blocking' }, placements: [],
      surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: false, voice: false },
      bindings: { mcpToolName: id.replaceAll('.', '_') },
      cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
      inputSchema: SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id], outputSchema: SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[id],
      inputHints: { description: personDescriptions[id], fields: [] }, approvalPresentation: existingSecretPresentation,
    };
    const reviewSchema = id === 'secrets.shared.create'
      ? createReviewSchema
      : id === 'secrets.shared.promote'
        // Promotion's transaction operands can contain Settings and secret material.
        // Review the Create metadata of every promoted secret and the Settings revision.
        ? lazyZodSchema(() => z.extend(createReviewSchema, {
          expectedSettingsVersion: SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id].shape.expectedSettingsVersion,
          additionalSavedSecretResources: z.optional(z.array(createReviewSchema)),
          alsoChanges: z.optional(z.string()),
        }))
        : id === 'secrets.shared.update'
          ? updateReviewSchema
          : id === 'secrets.shared.delete' ? deleteReviewSchema : undefined;
    const observationSchema = reviewSchema ?? (id === 'secrets.shared.grants.set'
      ? lazyZodSchema(() => z.omit(SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id], { keyEnvelopes: true }))
      : undefined);
    const projectInput = observationSchema && ((input: unknown) => {
      const parsed = SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id].safeParse(input);
      if (!parsed.success) return {};
      const projection = projectReviewOperands(parsed.data, observationSchema.shape);
      if (id === 'secrets.shared.promote') {
        // The selected schema parsed this promotion above.
        const promotion = parsed.data as SharedSavedSecretPromoteInputV1;
        if (promotion.additionalSavedSecretResources) projection.additionalSavedSecretResources = promotion.additionalSavedSecretResources
          .map(resource => projectReviewOperands(resource, createReviewSchema.shape));
        const changes = namePromotionChanges(promotion);
        if (changes.length) projection.alsoChanges = changes.join(', ');
      }
      return projection;
    });
    const row = homeDomainActionRow({
      mcp: true,
      inputHints: { description: personDescriptions[id], fields: id === 'secrets.shared.delete'
        // These are also the whole approval reading, so the secret itself comes first.
        ? [{ path: 'resourceId', title: 'Saved Secret', widget: 'text', required: true },
          { path: 'onlyIfUnshared', title: 'Leave it when it is still shared', widget: 'boolean' },
          { path: 'managedResourceDispositions', title: 'What happens to the hosted resources that use it', widget: 'json' }] : [] },
      ...(id === 'secrets.shared.promote' ? { sessionAllowedOutcome: false as const } : {}),
      id, approval: READ_ACTIONS.has(id) ? { result: 'required' } : { result: 'required', flow: 'deferred' },
      ...(id === 'secrets.shared.delete' ? { confirmVerb: { key: 'common.delete', fallback: 'Delete' }, irreversible: true as const } : {}),
      title: {
        'secrets.shared.list': 'List Saved Secrets',
        'secrets.shared.hostedCredentials.list': 'List hosted credentials',
        'secrets.shared.create': 'Create Saved Secret',
        'secrets.shared.promote': 'Promote Saved Secret',
        'secrets.shared.grants.set': 'Update shared Saved Secret access',
        'secrets.shared.update': 'Update Saved Secret',
        'secrets.shared.delete': 'Delete Saved Secret',
      }[id],
      description: {
        'secrets.shared.list': 'List Saved Secret metadata visible to the authenticated Account without revealing values.',
        'secrets.shared.hostedCredentials.list': 'List hosted credential metadata visible to the authenticated Account for one purpose, without revealing values.',
        'secrets.shared.create': 'Create an independently managed Saved Secret resource.',
        'secrets.shared.promote': 'Atomically promote a personal Saved Secret and rewrite its Account Settings references.',
        'secrets.shared.grants.set': 'Set who can use a Saved Secret. At the terminal, pass its name or ID with --account-id or --team-id. This replaces its current audience.',
        'secrets.shared.update': 'Rename or rotate a Saved Secret through its canonical resource owner.',
        'secrets.shared.delete': 'Delete a Saved Secret resource.',
      }[id],
      safety: READ_ACTIONS.has(id) ? 'safe' : 'danger',
      sideEffectClass: READ_ACTIONS.has(id) ? 'read' : 'danger', changesAccount: !READ_ACTIONS.has(id),
      cliPath: id.split('.').map((segment) => segment.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)),
      method: SHARED_SAVED_SECRET_ACTION_METHODS_V1[id],
      path: SHARED_SAVED_SECRET_ACTION_PATHS_V1[id],
      inputSchema: SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id],
      outputSchema: SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[id],
      // Review uses the existing safe resource/audience projection; stored
      // content and recipient key envelopes remain executable operands only.
      ...(reviewSchema && projectInput ? { approvalPresentation: { summary: () => null, inputSchema: reviewSchema, inputHints: { fields: [] },
        projectInput, referenceForField: id === 'secrets.shared.update' || id === 'secrets.shared.delete'
          ? existingSecretPresentation.referenceForField : recipientReference,
      } } : id === 'secrets.shared.grants.set' || id === 'secrets.shared.delete' ? { approvalPresentation: existingSecretPresentation } : {}),
      // Observation redaction only. `create`/`promote`/`update` deliberately do NOT
      // declare `approvalInputCustody: 'live_only'`, and that is settled, not an
      // oversight: their `storedContent` is the explicit
      // `{ t: 'plain', v } | { t: 'encrypted', c }` envelope
      // (`savedSecretResourceContentSchemaV1.ts:81-90`), so an e2ee resource puts
      // only ciphertext into the durable approval args, and a plain resource puts
      // the same bytes the Account-scoped destination stores in cleartext anyway —
      // identical custody class, no new disclosure. These Actions are also
      // deferred-replayable, so a live-only input would break replay for no gain.
      // The exact-digest Broker withdrawal stays with the executable mutation.
      ...(projectInput ? { projectObservationInput: projectInput } : {}),
    });
    if (!row.surfaces.mcp) return row;
    return {
      ...row,
      ...(id === 'secrets.shared.grants.set' ? { outputSchema: lazyZodSchema(() =>
        z.extend(SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1['secrets.shared.grants.set'], {
          preparation: z.optional(SavedSecretRecipientPreparationV1Schema),
        })) } : {}),
      ...(id === 'secrets.shared.grants.set' && row.cli ? { cli: {
        ...row.cli, inputSchema: savedSecretAudienceCliInput,
        commands: row.cli.commands.map(command => ({ ...command, positionals: ['resourceId'] })),
      } } : {}),
      bindings: { ...row.bindings, mcpToolName: id.replaceAll('.', '_') },
    };
  }),
));
