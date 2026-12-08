import { expect, it } from 'vitest';

import { decodeRegistryAssetPackBodyV1, readRegistryAssetMemberBytesV1 } from './registryAssetPackV1.js';

it('opens one typed pack and refuses a member that declares another item type', () => {
  const member = { id: 'wave', label: 'Wave', mediaType: 'image/png', contentBase64: 'iVBORw==' };
  const body = { kind: 'asset', version: '1', itemType: 'sticker', items: [member] };
  const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

  const pack = decodeRegistryAssetPackBodyV1(encode(body));
  expect(pack).toMatchObject(body);
  expect(readRegistryAssetMemberBytesV1(pack, { version: '1', assetId: 'wave' })).toEqual({
    mediaType: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71),
  });
  expect(decodeRegistryAssetPackBodyV1(encode({
    ...body, items: [member, { ...member, id: 'smile', itemType: 'emoji' }],
  }))).toBeNull();
});
