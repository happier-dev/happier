import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import {
  SHARED_SAVED_SECRET_ACTION_IDS_V1,
  SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1,
  SHARED_SAVED_SECRET_ACTION_METHODS_V1,
  SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1,
  SHARED_SAVED_SECRET_ACTION_PATHS_V1,
} from '../../account/settings/savedSecretResourceActionsV1.js';
import { isSharedSavedSecretClientReadActionIdV1, SHARED_SAVED_SECRET_HOME_READ_ACTION_IDS_V1 } from '../../account/settings/savedSecretResourceActionIdsV1.js';
import { HostedWorkerSecretConsentV1Schema } from '../../account/settings/savedSecretResourceContentSchemaV1.js';
import type { PreNormalizedActionSpec } from '../actionSpecs.js';
import { homeDomainActionRow } from './homeDomainRow.js';

const READ_ACTIONS: ReadonlySet<string> = new Set(SHARED_SAVED_SECRET_HOME_READ_ACTION_IDS_V1);

const createReviewSchema = lazyZodSchema(() => z.omit(SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.shared.create'],
  { storedContent: true, keyEnvelopes: true }));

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

export const SHARED_SAVED_SECRET_ACTION_SPECS: readonly PreNormalizedActionSpec[] = lazyActionSpecArray(() => Object.freeze(
  SHARED_SAVED_SECRET_ACTION_IDS_V1.map((id): PreNormalizedActionSpec => {
    if (id === 'secrets.shared.repair') return {
      id, title: 'Finish sharing Saved Secret', description: 'Prepare owed key envelopes for the already-approved audience at the exact Saved Secret revision.',
      safety: 'danger', sideEffectClass: 'write', executionPlacement: 'client',
      approval: { result: 'required', flow: 'deferred' }, approvalPolicy: { uiConfirmation: 'direct' }, placements: [],
      surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: false, voice: false },
      bindings: { mcpToolName: 'secrets_shared_repair' },
      cli: { acceptsServerId: true, commands: [{ path: ['secrets', 'shared', 'repair'], visibility: 'canonical' }] },
      inputSchema: SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id], outputSchema: SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[id],
      inputHints: { fields: [] },
    };
    if (id === 'secrets.shared.reveal') return {
      id, title: 'Reveal shared Saved Secret', description: 'Display an exact managed Saved Secret only to the person in the app.',
      safety: 'danger', sideEffectClass: 'write', executionPlacement: 'client',
      approval: { result: 'optional', flow: 'deferred' }, approvalPolicy: { uiConfirmation: 'direct' }, placements: [],
      // CLI/Agent/MCP callers request it through the ordinary default Ask; the
      // value is shown only in the approving person's app and never returned.
      surfaces: { ui: true, cli: true, agent: true, mcp: true, rpc: false, voice: false, api: false },
      bindings: { mcpToolName: 'secrets_shared_reveal' },
      cli: { acceptsServerId: true, commands: [{ path: ['secrets', 'shared', 'reveal'], visibility: 'canonical' }] },
      inputSchema: SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id], outputSchema: SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[id],
      inputHints: { fields: [] },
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
      inputHints: { description: personDescriptions[id], fields: [] },
    };
    const reviewSchema = id === 'secrets.shared.create'
      ? createReviewSchema
      : id === 'secrets.shared.promote'
        // Promotion's transaction operands can contain Settings and additional
        // secret material. Review the Create metadata and Settings revision.
        ? lazyZodSchema(() => z.extend(createReviewSchema, {
          expectedSettingsVersion: SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id].shape.expectedSettingsVersion,
        }))
        : id === 'secrets.shared.update'
          ? lazyZodSchema(() => z.extend(
            z.omit(SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id], { storedContent: true, keyEnvelopes: true }),
            { hostedWorkerConsents: z.optional(z.array(HostedWorkerSecretConsentV1Schema)) },
          ))
          : undefined;
    const observationSchema = reviewSchema ?? (id === 'secrets.shared.grants.set'
      ? lazyZodSchema(() => z.omit(SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id], { keyEnvelopes: true }))
      : undefined);
    const projectInput = observationSchema && ((input: unknown) => {
      const parsed = SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id].safeParse(input);
      if (!parsed.success) return {};
      // Project only declared review operands. Absent optional operands have
      // no JSON value in approval previews and public receipts.
      const projection = Object.fromEntries(Object.entries(parsed.data).filter(
        ([key, value]) => value !== undefined && Object.hasOwn(observationSchema.shape, key),
      ));
      if (id === 'secrets.shared.update' && 'storedContent' in parsed.data) {
        const content = parsed.data.storedContent;
        if (content.t === 'plain' && content.v.v === 1 && content.v.hostedWorkerConsents !== undefined) {
          projection.hostedWorkerConsents = content.v.hostedWorkerConsents;
        }
      }
      return projection;
    });
    const row = homeDomainActionRow({
      mcp: true,
      inputHints: { description: personDescriptions[id], fields: [] },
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
        'secrets.shared.grants.set': 'Replace the complete Account, Team, and Group audience of a shared Saved Secret.',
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
        projectInput,
      } } : {}),
      // Observation redaction only. `create`/`promote`/`update` deliberately do NOT
      // declare `approvalInputCustody: 'live_only'`, and that is settled, not an
      // oversight: their `storedContent` is the explicit
      // `{ t: 'plain', v } | { t: 'encrypted', c }` envelope
      // (`savedSecretResourceContentSchemaV1.ts:81-90`), so an e2ee resource puts
      // only ciphertext into the durable approval args, and a plain resource puts
      // the same bytes the Account-scoped destination stores in cleartext anyway —
      // identical custody class, no new disclosure. These Actions are also
      // deferred-replayable, so a live-only input would break replay for no gain.
      ...(projectInput ? { projectObservationInput: projectInput } : {}),
    });
    if (!row.surfaces.mcp) return row;
    return {
      ...row,
      bindings: { ...row.bindings, mcpToolName: id.replaceAll('.', '_') },
    };
  }),
));
