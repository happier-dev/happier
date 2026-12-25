import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

/** Routing is admitted by the Action catalog, before approval and transport. */
export function withClientActionInput(schema: z.ZodMiniType, required = false): z.ZodMiniType {
  return lazyZodSchema(() => mapClientActionObjects(schema, object => {
    const clientId = required ? z.string().check(z.trim(), z.minLength(1)) : z.string().check(z.minLength(1));
    return z.safeExtend(object, { clientId: object.shape.clientId ?? (required ? clientId : z.optional(clientId)) });
  }));
}

function mapClientActionObjects(schema: z.ZodMiniType, map: (object: z.ZodMiniObject) => z.ZodMiniType): z.ZodMiniType {
  // Resolve deferred definitions before testing their native schema identity.
  const kind = schema._zod.def.type;
  const mapPart = (part: z.core.$ZodType) => lazyZodSchema(() => mapClientActionObjects(part as z.ZodMiniType, map));
  if (kind === 'object') return map(schema as z.ZodMiniObject);
  if (kind === 'union') {
    const union = schema as z.ZodMiniUnion;
    return z.core.clone(union, { ...union._zod.def, options: union._zod.def.options.map(mapPart) });
  }
  if (kind === 'intersection') {
    const intersection = schema as z.ZodMiniIntersection;
    return z.core.clone(intersection, { ...intersection._zod.def,
      left: mapPart(intersection._zod.def.left), right: mapPart(intersection._zod.def.right) });
  }
  throw new Error(`Client Action input must declare an object: ${kind}`);
}

/** The same input for a caller that knows no other device, also where the Action declares the selector itself. */
export function withoutClientActionInputSchema(schema: z.ZodMiniType): z.ZodMiniType {
  return lazyZodSchema(() => mapClientActionObjects(schema, object => {
    if (!object.shape.clientId) return object;
    const { clientId: _clientId, ...shape } = object.shape;
    return z.core.clone(object, { ...object._zod.def, shape });
  }));
}

/** The selector belongs to delivery, not a domain owner's strict input. */
export function withoutClientActionInput(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.hasOwn(input, 'clientId')) return input;
  const { clientId: _clientId, ...domain } = input as Record<string, unknown>;
  return domain;
}

/** Surface vocabulary binders must carry the caller's exact delivery choice. */
export function retainClientActionInput(input: unknown, bound: unknown): unknown {
  const clientId = input && typeof input === 'object' ? Reflect.get(input, 'clientId') : undefined;
  return typeof clientId === 'string' && bound && typeof bound === 'object' && !Array.isArray(bound)
    ? { ...bound, clientId } : bound;
}
