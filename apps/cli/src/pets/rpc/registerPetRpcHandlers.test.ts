import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { PET_DAEMON_RPC_METHODS } from '@happier-dev/protocol';

import { createTransparentPetSpritesheetPng } from '../testkit/petTestImages';

describe('registerPetRpcHandlers', () => {
  it('fails closed with an unavailable Home feature snapshot through every registered daemon RPC handler', async () => {
    const { createRpcHandlerManager } = await import('@/api/rpc/RpcHandlerManager');
    const { registerPetRpcHandlers } = await import('./registerPetRpcHandlers');
    const rpcHandlerManager = createRpcHandlerManager({
      scopePrefix: 'machine',
      encryptionKey: new Uint8Array(32),
      encryptionVariant: 'dataKey',
      encryptionMode: 'plain',
    });

    registerPetRpcHandlers({
      rpcHandlerManager,
      readServerFeaturesSnapshot: async () => undefined,
    });

    for (const method of Object.values(PET_DAEMON_RPC_METHODS)) {
      await expect(rpcHandlerManager.invokeLocal(method, {})).resolves.toMatchObject({
        ok: false,
        errorCode: 'feature_disabled',
      });
    }
  });

  it('answers every preview of a gallery that asks for its pictures at once', async () => {
    const { createRpcHandlerManager } = await import('@/api/rpc/RpcHandlerManager');
    const { registerPetRpcHandlers } = await import('./registerPetRpcHandlers');
    const root = await mkdtemp(join(tmpdir(), 'happier-pets-gallery-'));
    try {
      const rpcHandlerManager = createRpcHandlerManager({
        scopePrefix: 'machine',
        encryptionKey: new Uint8Array(32),
        encryptionVariant: 'dataKey',
        encryptionMode: 'plain',
      });
      registerPetRpcHandlers({
        rpcHandlerManager,
        readServerFeaturesSnapshot: async () => ({ status: 'ready', features: { features: { pets: { companion: { enabled: true } } } } }) as never,
      });
      const { validatePetPackage } = await import('../validation/validatePetPackage');
      const sourceKeys: string[] = [];
      for (const id of ['blink', 'milo']) {
        const packagePath = join(root, id);
        await mkdir(packagePath);
        await writeFile(join(packagePath, 'pet.json'), JSON.stringify({ id, displayName: id, description: 'Companion', spritesheetPath: 'spritesheet.png' }));
        await writeFile(join(packagePath, 'spritesheet.png'), createTransparentPetSpritesheetPng());
        expect(await validatePetPackage({ packagePath })).toMatchObject({ ok: true });
        const validated = await rpcHandlerManager.invokeLocal(PET_DAEMON_RPC_METHODS.VALIDATE_PACKAGE, { packagePath }) as { previewHandle: { sourceKey: string } };
        sourceKeys.push(validated.previewHandle.sourceKey);
        // Validation keeps its own pace; only the pictures are asked for together.
        await new Promise(resolve => { setTimeout(resolve, 550); });
      }
      const previews = await Promise.all(sourceKeys.map(sourceKey => rpcHandlerManager.invokeLocal(PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET, { sourceKey })));
      expect(previews).toEqual(sourceKeys.map(sourceKey => expect.objectContaining({ sourceKey, mediaType: 'image/png' })));
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
