import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';

const id = z.string().check(z.trim(), z.minLength(1));

/** Identity only: a surface reference never supplies data access or an executable target. */
export const WidgetSurfaceRefV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: id, accountId: id,
  /** Explicit attached Artifact binding; it grants no access and is not stored owner identity. */
  artifactId: z.optional(id),
  owner: z.pipe(z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('home') }),
    z.strictObject({ kind: z.literal('sessionBoard'), sessionId: id }),
    z.strictObject({ kind: z.literal('companion'), sessionId: id }),
    z.strictObject({ kind: z.literal('workBoard'), boardId: id }),
    z.strictObject({ kind: z.literal('project'), projectId: id, layoutId: z.optional(id) }),
    z.strictObject({ kind: z.literal('pluginArea'), pluginId: id, pageId: id, area: id, layoutId: z.optional(id) }),
    z.strictObject({ kind: z.literal('corePage'), pageId: id, area: id, layoutId: z.optional(id) }),
  ]), z.transform(owner => {
    if (owner.kind !== 'project' || owner.layoutId !== 'overview') return owner;
    // The stock Project layout keeps its original omitted-default Artifact identity.
    const canonical = { ...owner };
    delete canonical.layoutId;
    return canonical;
  })),
}));
export type WidgetSurfaceRefV1 = z.infer<typeof WidgetSurfaceRefV1Schema>;

export const WidgetInstanceRefV1Schema = lazyZodSchema(() => z.strictObject({
  surface: WidgetSurfaceRefV1Schema,
  instanceId: id,
}));
export type WidgetInstanceRefV1 = z.infer<typeof WidgetInstanceRefV1Schema>;

/** Opaque, qualified reference identity shared by composer writers and dispatch readers. */
export function formatWidgetInstanceRefKeyV1(ref: WidgetInstanceRefV1): string {
  return JSON.stringify(WidgetInstanceRefV1Schema.parse(ref));
}

export function parseWidgetInstanceRefKeyV1(key: string): WidgetInstanceRefV1 | null {
  let value: unknown;
  try { value = JSON.parse(key); } catch { return null; }
  const parsed = WidgetInstanceRefV1Schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export const WidgetSurfaceRefV1StoredSchema = createStoredReadSchema(WidgetSurfaceRefV1Schema);
export const WidgetInstanceRefV1StoredSchema = createStoredReadSchema(WidgetInstanceRefV1Schema);
