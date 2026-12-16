import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { isInstallationXWingCodecRootV1, openManagedControllerActionCodecV1, type ManagedControllerOpenedActionCodec } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import { readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';

const ED25519_PUBLIC_KEY_BYTES = 32;

/** Opens a controller packet on the installation it names. A Session start needs this installation's X-Wing key. */
export async function openInstalledControllerCodec(
  input: Omit<Parameters<typeof openManagedControllerActionCodecV1>[0], 'authorization' | 'installationXWing' | 'includeInvocation'>
    & Readonly<{ authorization: ExternalActionExecutionAuthorizationV1 }>,
): Promise<ManagedControllerOpenedActionCodec | null> {
  if (!isInstallationXWingCodecRootV1(input.authorization.binding)) return openManagedControllerActionCodecV1({ ...input, includeInvocation: true });
  const seed = await readOrCreateInstallationXWingSeed({ installationId: input.installationId,
    publicKey: encodeBase64(input.installationPrivateKey.slice(-ED25519_PUBLIC_KEY_BYTES), 'base64url') });
  try {
    const recipient = await createXWingDraft11Recipient(seed);
    try {
      return openManagedControllerActionCodecV1({ ...input, includeInvocation: true,
        installationXWing: { recipient, kem: await loadXWingDraft11() } });
    } finally { recipient.secretKey.fill(0); }
  } finally { seed.fill(0); }
}
