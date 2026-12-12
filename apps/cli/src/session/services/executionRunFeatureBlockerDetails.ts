import { FeatureAxisSchema, FeatureBlockerCodeSchema } from '@happier-dev/protocol/features/decision';
import { isFeatureId } from '@happier-dev/protocol/features/catalog';
import type { FeatureAxis, FeatureBlockerCode, FeatureId } from '@happier-dev/protocol';

declare const executionRunFeatureBlockerDetailsBrand: unique symbol;
export type ExecutionRunFeatureBlockerDetails = Readonly<{
  featureId: FeatureId;
  blockedBy: FeatureAxis;
  blockerCode: FeatureBlockerCode;
  [executionRunFeatureBlockerDetailsBrand]: true;
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readOwnDataProperty(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  return descriptor && Object.prototype.hasOwnProperty.call(descriptor, 'value')
    ? descriptor.value
    : undefined;
}

export function normalizeExecutionRunFeatureBlockerDetails(
  value: unknown,
): ExecutionRunFeatureBlockerDetails | undefined {
  if (!isRecord(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;

  const featureId = readOwnDataProperty(value, 'featureId');
  const blockedBy = FeatureAxisSchema.safeParse(readOwnDataProperty(value, 'blockedBy'));
  const blockerCode = FeatureBlockerCodeSchema.safeParse(readOwnDataProperty(value, 'blockerCode'));
  if (!isFeatureId(featureId)) return undefined;
  if (!blockedBy.success || !blockerCode.success) return undefined;
  return {
    featureId,
    blockedBy: blockedBy.data,
    blockerCode: blockerCode.data,
  } as ExecutionRunFeatureBlockerDetails;
}
