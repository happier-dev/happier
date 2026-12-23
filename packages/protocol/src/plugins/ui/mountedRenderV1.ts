import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { ArtifactRevisionV1Schema } from '../../artifacts/artifactRevisionV1.js';
import { BrowserScreenshotMediaReferenceV1Schema } from '../../browser/context/v1.js';
import { RPC_METHODS } from '../../rpc/methods.js';
import { computeSha256HexDigest } from '../../crypto/canonicalDigest.js';
import { StrictJsonValueSchema } from '../../json/strictJsonValue.js';

const id = z.string().check(z.minLength(1));
const pixels = z.number().check(z.int(), z.positive());

export const RenderTargetV1Schema = lazyZodSchema(() => z.strictObject({
  ref: z.strictObject({ serverId: id, artifactId: id }),
  revision: ArtifactRevisionV1Schema,
  frameId: id,
  frameRevision: pixels,
  viewportId: id,
  modeId: id,
}));
export type RenderTargetV1 = z.infer<typeof RenderTargetV1Schema>;

export const RenderStyleObservationV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('styles'),
  nodeIds: z.array(id),
  properties: z.array(z.string().check(z.regex(/^(?:--|-)?[a-z][a-z0-9-]*$/u))),
}));
export type RenderStyleObservationV1 = z.infer<typeof RenderStyleObservationV1Schema>;

export const RenderStyleObservationResultV1Schema = lazyZodSchema(() => z.strictObject({
  nodes: z.array(z.strictObject({
    nodeId: id,
    bounds: z.strictObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
    properties: z.record(z.string(), z.string()),
  })),
  missingNodeIds: z.array(id),
  unsupportedProperties: z.array(id),
  unavailableFonts: z.array(id),
}));
export type RenderStyleObservationResultV1 = z.infer<typeof RenderStyleObservationResultV1Schema>;

export const RenderGeometryObservationV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('lint/geometry'),
  nodes: z.array(z.strictObject({
    nodeId: id,
    bounds: z.strictObject({ x: z.number(), y: z.number(), width: z.number(), height: z.number() }),
    text: z.optional(z.strictObject({
      color: z.string(), fontSize: z.number(), fontWeight: z.string(), backgrounds: z.array(z.string()),
    })),
    image: z.optional(z.strictObject({ width: pixels, height: pixels, hasAlt: z.boolean() })),
    missingAlt: z.optional(z.literal(true)),
  })),
  parameterBindings: z.optional(z.array(z.strictObject({
    nodeId: id, key: id, expected: z.enum(['text', 'image']),
  }))),
}));
export type RenderGeometryObservationV1 = z.infer<typeof RenderGeometryObservationV1Schema>;

export const MountedRenderRequestV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  requesterAccountId: id,
  target: RenderTargetV1Schema,
  operation: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('screenshot'), draftScene: z.optional(StrictJsonValueSchema) }),
    z.strictObject({ kind: z.literal('lint/geometry') }),
    RenderStyleObservationV1Schema,
  ]),
}));
export type MountedRenderRequestV1 = z.infer<typeof MountedRenderRequestV1Schema>;

export const RenderObservationV1Schema = lazyZodSchema(() => z.union([
  z.union([
    z.strictObject({ kind: z.literal('screenshot'), imageRef: BrowserScreenshotMediaReferenceV1Schema }),
    z.strictObject({ kind: z.literal('screenshot'), pngBase64: id }),
  ]),
  z.strictObject({ kind: z.literal('styles'), observation: RenderStyleObservationResultV1Schema }),
  RenderGeometryObservationV1Schema,
]));
export type RenderObservationV1 = z.infer<typeof RenderObservationV1Schema>;

export const MountedRenderResponseV1Schema = lazyZodSchema(() => z.discriminatedUnion('status', [
  z.strictObject({
    v: z.literal(1), status: z.literal('rendered'), target: RenderTargetV1Schema, requesterAccountId: id,
    engine: z.enum(['chromium', 'webkit', 'gecko']), viewport: z.strictObject({ width: pixels, height: pixels }),
    observation: RenderObservationV1Schema,
  }),
  z.strictObject({
    v: z.literal(1), status: z.literal('unavailable'),
    reason: z.enum(['mount_unavailable', 'stale_renderer', 'capture_unavailable']),
  }),
  z.strictObject({
    v: z.literal(1), status: z.literal('refused'),
    reason: z.enum(['invalid_request', 'requester_mismatch']),
  }),
]));
export type MountedRenderResponseV1 = z.infer<typeof MountedRenderResponseV1Schema>;

export const HostedMountedRenderGuestMessageV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ready'), targets: z.array(RenderTargetV1Schema) }),
  z.strictObject({ kind: z.literal('retired') }),
  z.strictObject({ kind: z.literal('result'), requestId: id, response: MountedRenderResponseV1Schema }),
]));
export type HostedMountedRenderGuestMessageV1 = z.infer<typeof HostedMountedRenderGuestMessageV1Schema>;

export const HostedMountedRenderHostMessageV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('capture'), requestId: id, request: MountedRenderRequestV1Schema }),
  z.strictObject({ kind: z.literal('cancel'), requestId: id }),
]));
export type HostedMountedRenderHostMessageV1 = z.infer<typeof HostedMountedRenderHostMessageV1Schema>;

export type MountedRenderGuestTransport = Readonly<{
  send(message: HostedMountedRenderGuestMessageV1): void;
  subscribe(listener: (message: unknown) => void): () => void;
}>;

export const MOUNTED_RENDER_METHOD_PREFIX_V1 = `${RPC_METHODS.UI_ACTION_EXECUTE}.render.`;
export type MountedRenderAddressV1 = Pick<MountedRenderRequestV1, 'target' | 'requesterAccountId'>;

export function mountedRenderMethodV1({ target, requesterAccountId }: MountedRenderAddressV1): string {
  const { ref, revision, frameId, frameRevision, viewportId, modeId } = target;
  return MOUNTED_RENDER_METHOD_PREFIX_V1 + computeSha256HexDigest(JSON.stringify([
    ref.serverId, requesterAccountId, ref.artifactId, revision.headerVersion, revision.bodyVersion,
    frameId, frameRevision, viewportId, modeId,
  ]));
}

export function isMountedRenderMethodV1(method: string): boolean {
  return method.startsWith(MOUNTED_RENDER_METHOD_PREFIX_V1) && /^[a-f0-9]{64}$/u.test(method.slice(MOUNTED_RENDER_METHOD_PREFIX_V1.length));
}
