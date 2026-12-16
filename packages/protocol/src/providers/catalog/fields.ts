import { ProviderModelSourceDescriptorV1Schema } from '../../models/descriptor.js';

function isCatalogObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEnumerableData(descriptor: PropertyDescriptor | undefined): descriptor is PropertyDescriptor & { value: unknown } {
  return descriptor !== undefined && descriptor.enumerable === true && 'value' in descriptor;
}

function requiredData(value: unknown, key: string): unknown {
  if (!isCatalogObject(value)) throw new TypeError('Provider catalog response must be an object');
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!isEnumerableData(descriptor)) throw new TypeError(`Provider catalog response is missing ${key}`);
  return descriptor.value;
}

function array(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value;
}

function optionalData(value: unknown, key: string): unknown {
  if (!isCatalogObject(value)) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return isEnumerableData(descriptor) ? descriptor.value : undefined;
}

function optionalString(value: unknown, key: string): string | undefined {
  if (!isCatalogObject(value)) throw new TypeError('Provider model row must be an object');
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (!descriptor) return undefined;
  if (!isEnumerableData(descriptor) || typeof descriptor.value !== 'string') {
    throw new TypeError(`Provider model ${key} must be a string`);
  }
  return descriptor.value;
}

function requiredString(value: unknown, key: string): string {
  const output = optionalString(value, key);
  if (output === undefined) throw new TypeError(`Provider model is missing ${key}`);
  return output;
}

function contextWindowTokens(value: unknown, key: string, invalid: 'omit' | 'reject' = 'omit'): number | undefined {
  const parsed = ProviderModelSourceDescriptorV1Schema.shape.contextWindowTokens.safeParse(optionalData(value, key));
  if (parsed.success) return parsed.data;
  if (invalid === 'reject') throw new TypeError(`Provider model ${key} must be a positive bounded integer`);
  return undefined;
}

function maxOutputTokens(value: unknown, key: string): number | undefined {
  const parsed = ProviderModelSourceDescriptorV1Schema.shape.maxOutputTokens.safeParse(optionalData(value, key));
  return parsed.success ? parsed.data : undefined;
}

function readApiCapabilities(value: unknown) {
  const parsed = ProviderModelSourceDescriptorV1Schema.shape.apiCapabilities.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function listCapability(value: unknown, marker: string): 'supported' | 'unsupported' | undefined {
  if (!Array.isArray(value) || value.length === 0
    || !value.every((item: unknown) => typeof item === 'string' && item.trim() !== '')) return undefined;
  return value.includes(marker) ? 'supported' : 'unsupported';
}

/** Read decoded Provider catalog fields without reading inherited or accessor properties. */
export const providerCatalogFields = { requiredData, array, optionalData, optionalString, requiredString, contextWindowTokens, maxOutputTokens, readApiCapabilities, listCapability } as const;
