import { projectExternalActionBrowserSessionIdV1 } from '@happier-dev/protocol/actions/executor/browser';
import { readBrowserSurfaceSessionAccountIdV1 } from '@happier-dev/protocol/browser/session/surfaceId';
import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { resolveEffectiveSessionAccess } from '@/app/session/access/sessionAccess';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import type { Tx } from '@/storage/inTx';
import { readAdmittedSessionBrowserPolicyInTx } from '@/app/session/access/sessionBrowserPolicy';

/** Retain the Session Browser policy in the root authorization at the existing admission. */
export async function admitExternalActionBrowserSessionInTx(reader: Tx, input: Readonly<{
    binding: ExternalActionExecutionAuthorizationBindingV1;
    actionInput?: unknown;
    browserSessionId?: string;
    authentication: SessionAccessAuthentication;
}>) {
    const binding = input.binding;
    const sessionId = input.browserSessionId ?? projectExternalActionBrowserSessionIdV1(binding.actionId, input.actionInput);
    // Session-less Browser operations retain their domain owner's addressing.
    // Encrypted routing must match the actual operands before the receiver executes.
    if (!sessionId) return {};
    const browserSessionPolicy = await readAdmittedSessionBrowserPolicyInTx(reader, sessionId);
    // Browser launchpads can have an ephemeral Browser id with no Happier Session. A guest's own names them.
    const needsSessionAccess = browserSessionPolicy !== null
        || binding.accountId !== binding.custodianAccountId && binding.admittedMachineRole !== 'manage'
            && readBrowserSurfaceSessionAccountIdV1(sessionId) !== binding.accountId;
    if (needsSessionAccess && !await resolveEffectiveSessionAccess(reader, {
        accountId: binding.accountId, sessionId, authentication: input.authentication,
    })) return null;
    return browserSessionPolicy ? { browserSessionPolicy } : {};
}
