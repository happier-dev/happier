import { PET_DAEMON_RPC_METHODS } from '@happier-dev/protocol/pets/daemonRpc';
import type { AccountPetCreateRequestV1, AccountPetCreateResponseV1 } from '@happier-dev/protocol';

import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';

import { createPetPackageDiscoveryCache } from '../discovery/petPackageDiscoveryCache';
import { createAccountPetViaActiveServer } from '../storage/createAccountPetClient';
import { handleDiscoverPets } from './handleDiscoverPets';
import { handleForgetLocalPetPackage } from './handleForgetLocalPetPackage';
import { handleImportAccountPetPackage, handleImportLocalPetPackage } from './handleImportPetPackage';
import { handleReadPetPreviewAsset } from './handleReadPetAsset';
import { handleValidatePetPackage } from './handleValidatePetPackage';
import { isPetCompanionFeatureEnabled } from './petCompanionFeatureGate';
import { createPetRpcRateLimiter } from './petRpcRateLimiter';

export function registerPetRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  createAccountPet?: (request: AccountPetCreateRequestV1) => Promise<AccountPetCreateResponseV1>;
  readServerFeaturesSnapshot?: () => CliServerFeaturesSnapshot | undefined | Promise<CliServerFeaturesSnapshot | undefined>;
}>): void {
  const discoveryCache = createPetPackageDiscoveryCache();
  const rateLimiter = createPetRpcRateLimiter();
  const companionGate = async () => ({
    companionFeatureEnabled: isPetCompanionFeatureEnabled(await params.readServerFeaturesSnapshot?.()),
    rateLimiter,
  });
  params.rpcHandlerManager.registerHandler(PET_DAEMON_RPC_METHODS.DISCOVER_PACKAGES, async (raw) => handleDiscoverPets(raw, {
    discoveryCache,
    ...(await companionGate()),
  }));
  params.rpcHandlerManager.registerHandler(PET_DAEMON_RPC_METHODS.VALIDATE_PACKAGE, async (raw) => handleValidatePetPackage(raw, {
    discoveryCache,
    ...(await companionGate()),
  }));
  params.rpcHandlerManager.registerHandler(PET_DAEMON_RPC_METHODS.IMPORT_LOCAL_PACKAGE, async (raw) => handleImportLocalPetPackage(raw, {
    discoveryCache,
    ...(await companionGate()),
  }));
  params.rpcHandlerManager.registerHandler(PET_DAEMON_RPC_METHODS.IMPORT_ACCOUNT_PACKAGE, async (raw) => handleImportAccountPetPackage(raw, {
    discoveryCache,
    createAccountPet: params.createAccountPet ?? createAccountPetViaActiveServer,
    ...(await companionGate()),
  }));
  params.rpcHandlerManager.registerHandler(PET_DAEMON_RPC_METHODS.FORGET_LOCAL_PACKAGE, async (raw) => handleForgetLocalPetPackage(raw, {
    discoveryCache,
    ...(await companionGate()),
  }));
  params.rpcHandlerManager.registerHandler(PET_DAEMON_RPC_METHODS.READ_PREVIEW_ASSET, async (raw) => handleReadPetPreviewAsset(raw, {
    discoveryCache,
    ...(await companionGate()),
  }));
}
