import type { RegistrySourceV1 } from './registrySourcesV1.js';

/** Every reader of a registry sends the source's declared header, including a raw custom header. */
export function registryTokenHeaderV1(source: RegistrySourceV1, token: string): Readonly<{ name: string; value: string }> {
  const header = source.token?.header;
  const name = header?.name ?? 'Authorization';
  const value = header ? header.scheme ? `${header.scheme} ${token}` : token : `Bearer ${token}`;
  // The platform's HTTP header syntax check runs before dispatch.
  const checked = new Headers([[name, value]]);
  return { name, value: checked.get(name)! };
}
