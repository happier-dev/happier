import { z } from '../../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { SAVED_SECRET_REF_MAX_LENGTH_V1 } from '../../../account/settings/savedSecretReferenceV1.js';
import { PluginIdSchema } from '../../pluginId.js';
import { PluginContributionIdentityV1Schema, PluginContributionLocalIdSchema } from '../../contributionIdentity.js';
import { asProtocolZod, projectZodProtocolSchema } from '../../actions/internalProtocolZodAdapter.js';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '../../actions/protocolComposableSchema.js';
import { discussionAddressV1ProtocolFields } from '../../../discussions/references.js';
import { TaskResourceAddressV1Schema } from '../../../todos/taskResourceAddressV1.js';
import { WorkflowReadingBindingV1Schema } from '../../../workflows/workflowReadingV1.js';

const ResourceKindProtocolSchema = defineProtocolUnion([
  defineProtocolLiteral('pullRequest'), defineProtocolLiteral('issue'),
  defineProtocolLiteral('ciRun'), defineProtocolLiteral('securityAlert'),
]);
export const PluginUiResourceKindV1Schema = lazyZodSchema(() => asProtocolZod(ResourceKindProtocolSchema));
export const PluginUiResourceIntentV1Schema = defineProtocolObject({
  kind: ResourceKindProtocolSchema,
  url: defineProtocolString({ minLength: 1, pattern: '^https?://' }),
}, { policy: 'closed' });
export type PluginUiResourceIntentV1 = ReturnType<typeof PluginUiResourceIntentV1Schema.parse>;

/** A structural position is interpreted only by the file viewer's plugin. */
export const PluginUiFilePositionV1Schema = defineProtocolObject({
  pluginId: PluginIdSchema,
  position: defineProtocolJsonValue(),
}, { policy: 'closed' });

/** Exact checkout file intent shared by host navigation and workspace Action admission. */
export const PluginUiWorkspaceFileResourceIntentV1Schema = defineProtocolObject({
    kind: defineProtocolLiteral('workspace_file'),
    workspaceId: defineProtocolString({ minLength: 1 }),
    machineId: defineProtocolString({ minLength: 1 }),
    path: defineProtocolString({ minLength: 1 }),
    viewer: defineProtocolLiteral('text').optional(),
    filePosition: PluginUiFilePositionV1Schema.optional(),
  }, { policy: 'closed' });

const artifactShareFields = {
  kind: defineProtocolLiteral('artifact'), artifactId: defineProtocolString({ minLength: 1 }),
  presentation: defineProtocolLiteral('share'), projectSourceId: defineProtocolString({ minLength: 1 }).optional(),
};
const repoDesignShareFields = {
  kind: defineProtocolLiteral('design_repo_work'), presentation: defineProtocolLiteral('share'),
  ref: defineProtocolObject({
    kind: defineProtocolLiteral('repo'), workspaceId: defineProtocolString({ minLength: 1 }),
    machineId: defineProtocolString({ minLength: 1 }), path: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }),
  name: defineProtocolString({ minLength: 1 }), repoSaveBasis: defineProtocolJsonValue(),
};
const designAlbumPhotoCount = defineProtocolNumber({ integer: true, minimum: 1 });

/** Host navigation extends provider URL intents without widening provider lookup inputs. */
export const PluginUiOpenResourceIntentV1Schema = defineProtocolUnion([
  PluginUiResourceIntentV1Schema,
  defineProtocolObject({
    kind: defineProtocolLiteral('external_url'),
    url: defineProtocolString({ minLength: 1, pattern: '^https?://' }),
  }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('artifact'), artifactId: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }),
  defineProtocolObject(artifactShareFields, { policy: 'closed' }),
  defineProtocolObject(repoDesignShareFields, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('artifact_shared_folder'), presentation: defineProtocolLiteral('share'),
    folder: defineProtocolObject({
      id: defineProtocolString({ minLength: 1 }), name: defineProtocolString({ minLength: 1 }),
    }, { policy: 'closed' }),
  }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('automation'), automationId: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('workspace_source_control'),
    workspaceId: defineProtocolString({ minLength: 1 }),
    machineId: defineProtocolString({ minLength: 1 }),
    /** Checkout-relative folder whose changed files open selected for the commit. */
    folderPath: defineProtocolString({ minLength: 1 }).optional(),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('saved_secret'),
    ref: defineProtocolString({ minLength: 1, maxLength: SAVED_SECRET_REF_MAX_LENGTH_V1 }),
  }, { policy: 'closed' }),
]);
export type PluginUiOpenResourceIntentV1 = ReturnType<typeof PluginUiOpenResourceIntentV1Schema.parse>;
/**
 * Live host requests may also open a checkout file, a mounted Session's Board item, a public sticker's pack callout,
 * a Discussion, the share sheet's album context, or the New schedule form with a saved Data View already chosen.
 * Stored Workflow links retain their existing grammar.
 */
const hostOpenResourceIntentSchema = defineProtocolUnion([
  PluginUiOpenResourceIntentV1Schema,
  defineProtocolObject({
    kind: defineProtocolLiteral('workflow_reading'),
    binding: projectZodProtocolSchema(WorkflowReadingBindingV1Schema),
    name: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('pullRequest'),
    url: defineProtocolString({ minLength: 1, pattern: '^https?://' }),
    publishReview: defineProtocolObject({
      reviewId: defineProtocolString({ minLength: 1 }),
      commentIds: defineProtocolArray(defineProtocolString({ minLength: 1 })),
    }, { policy: 'closed' }),
  }, { policy: 'closed' }),
  PluginUiWorkspaceFileResourceIntentV1Schema,
  defineProtocolObject({ ...artifactShareFields, photoCount: designAlbumPhotoCount }, { policy: 'closed' }),
  defineProtocolObject({ ...repoDesignShareFields, photoCount: designAlbumPhotoCount }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('artifact'), artifactId: defineProtocolString({ minLength: 1 }),
    task: projectZodProtocolSchema(TaskResourceAddressV1Schema),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('discussion'), ...discussionAddressV1ProtocolFields,
    reportDraft: defineProtocolObject({
      text: defineProtocolString(),
      taskAttachment: defineProtocolJsonValue(),
      artifactIds: defineProtocolArray(defineProtocolString({ minLength: 1 })),
    }, { policy: 'closed' }).optional(),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('session_board_item'), itemId: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('expression_pack'),
    packId: defineProtocolString({ minLength: 1 }), version: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }),
  defineProtocolObject({
    kind: defineProtocolLiteral('artifact'), artifactId: defineProtocolString({ minLength: 1 }),
    /** `schedule` prepares its result on a schedule; `check` tells the person when its number passes a limit. */
    presentation: defineProtocolUnion([defineProtocolLiteral('schedule'), defineProtocolLiteral('check')]), name: defineProtocolString({ minLength: 1 }),
  }, { policy: 'closed' }),
]);
export type PluginUiHostOpenResourceIntentV1 = ReturnType<typeof hostOpenResourceIntentSchema.parse>;

/** An ephemeral caller-frame key. It is never a stored Resource intent. */
export const PluginUiSessionWorkRowTargetV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('sessionWorkRow'),
  key: z.string().check(z.minLength(1)),
}));
export type PluginUiSessionWorkRowTargetV1 = z.infer<typeof PluginUiSessionWorkRowTargetV1Schema>;


/**
 * The control that opened a presentation, in the guest's own viewport: a hosted frame's host maps it through the
 * frame it measures, so a Share sheet hangs from the button that opened it. Presentation only: it travels beside the
 * intent on an openResource request and is never part of the intent, so stored intents (Workflow wait links) never
 * carry screen coordinates.
 */
export const PluginUiOpenResourceAnchorV1Schema = lazyZodSchema(() => z.strictObject({
  rect: z.strictObject({
    x: z.number(), y: z.number(), width: z.number().check(z.nonnegative()), height: z.number().check(z.nonnegative()),
  }),
  viewport: z.strictObject({ width: z.number().check(z.positive()), height: z.number().check(z.positive()) }),
}));
export type PluginUiOpenResourceAnchorV1 = z.infer<typeof PluginUiOpenResourceAnchorV1Schema>;

/** One openResource request as it crosses the frame: the intent's own fields, plus an optional `anchor` beside them. */
export function parsePluginUiOpenResourceRequestV1(payload: unknown):
  { resource: PluginUiHostOpenResourceIntentV1; anchor?: PluginUiOpenResourceAnchorV1 } | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const { anchor, ...intent } = payload as Record<string, unknown>;
  const resource = hostOpenResourceIntentSchema.safeParse(intent);
  if (!resource.success) return null;
  if (anchor === undefined) return { resource: resource.data };
  const parsedAnchor = PluginUiOpenResourceAnchorV1Schema.safeParse(anchor);
  return parsedAnchor.success ? { resource: resource.data, anchor: parsedAnchor.data } : null;
}

/** Integration-owned recognition and a local or qualified destination, carried by its declared UI view. */
export const PluginUiResourceLinkV1Schema = lazyZodSchema(() => z.strictObject({
  kind: PluginUiResourceKindV1Schema,
  urlPattern: z.string().check(z.refine(value => {
    try { new RegExp(value); return true; } catch { return false; }
  }, 'Resource URL pattern must be a regular expression.')),
  destination: asProtocolZod(defineProtocolUnion([PluginContributionLocalIdSchema, PluginContributionIdentityV1Schema])),
}));
export type PluginUiResourceLinkV1 = z.infer<typeof PluginUiResourceLinkV1Schema>;
