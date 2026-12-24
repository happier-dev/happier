import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { isInstallationXWingCodecRootV1, openExternalActionRequesterAccountContextV1, openManagedControllerActionCodecV1, requiresWorkflowRunBirthV1,
  type InstallationXWingOpenerV1, type ManagedControllerOpenedActionCodec } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';

import { readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';

const ED25519_PUBLIC_KEY_BYTES = 32;

async function withInstallationXWing<T>(installation: Readonly<{ installationId: string; installationPrivateKey: Uint8Array }>,
  open: (installationXWing: InstallationXWingOpenerV1) => T): Promise<T> {
  const seed = await readOrCreateInstallationXWingSeed({ installationId: installation.installationId,
    publicKey: encodeBase64(installation.installationPrivateKey.slice(-ED25519_PUBLIC_KEY_BYTES), 'base64url') });
  try {
    const recipient = await createXWingDraft11Recipient(seed);
    try {
      return open({ recipient, kem: await loadXWingDraft11() });
    } finally { recipient.secretKey.fill(0); }
  } finally { seed.fill(0); }
}

/** Opens a controller packet on the installation it names. A Session start needs this installation's X-Wing key. */
export async function openInstalledControllerCodec(
  input: Omit<Parameters<typeof openManagedControllerActionCodecV1>[0], 'authorization' | 'installationXWing' | 'includeInvocation'>
    & Readonly<{ authorization: ExternalActionExecutionAuthorizationV1 }>,
): Promise<ManagedControllerOpenedActionCodec | null> {
  if (!isInstallationXWingCodecRootV1(input.authorization.binding)) return openManagedControllerActionCodecV1({ ...input, includeInvocation: true });
  return await withInstallationXWing(input, installationXWing =>
    openManagedControllerActionCodecV1({ ...input, includeInvocation: true, installationXWing }));
}

/** Opens a requester's sign-in packet on the installation it names. An encrypted guest's Workflow start needs this installation's X-Wing key. */
export async function openInstalledRequesterAccountContext(
  input: Omit<Parameters<typeof openExternalActionRequesterAccountContextV1>[0], 'authorization' | 'installationXWing' | 'includeInvocation'>
    & Readonly<{ authorization: ExternalActionExecutionAuthorizationV1 }>,
) {
  if (input.purpose.kind !== 'external_action' || !requiresWorkflowRunBirthV1(input.authorization.binding)) {
    return openExternalActionRequesterAccountContextV1({ ...input, includeInvocation: true });
  }
  return await withInstallationXWing(input, installationXWing =>
    openExternalActionRequesterAccountContextV1({ ...input, includeInvocation: true, installationXWing }));
}
