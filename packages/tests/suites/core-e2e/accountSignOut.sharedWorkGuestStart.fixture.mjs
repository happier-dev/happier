import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { text } from 'node:stream/consumers';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../../../protocol/src/actions/actionIds.ts';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence.ts';
import { acquireRequesterAccountEncryptionCurrentness, sameRequesterAccountEncryptionCurrentness } from '../../../../apps/cli/src/api/client/accountEncryptionCurrentnessObservation.ts';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl.ts';
import { bootstrapAccountSettingsContext } from '../../../../apps/cli/src/settings/accountSettings/bootstrapAccountSettingsContext.ts';
import { createInvocationSavedSecretOperationContextV1 } from '../../../../apps/cli/src/settings/secrets/savedSecretOperationContext.ts';
import { createRequesterAccountSettingsPublication } from '../../../../apps/cli/src/settings/accountSettings/requesterAccountSettingsPublication.ts';
import { createRequesterApprovalProfilePublication } from '../../../../apps/cli/src/settings/profiles/hydrateProfileCatalog.ts';
import { createSnapshotActionSettingsProvider } from '../../../../apps/cli/src/settings/actionsSettingsProvider.ts';
import { createCliActionExecutorFromCredentials } from '../../../../apps/cli/src/session/actions/createCliActionExecutorFromCredentials.ts';
import { joinSessionStart } from '../../src/testkit/joinSessionStart.ts';

const { home, identity, guestId, token, launchInput } = JSON.parse(await text(process.stdin));
const credentials = decodeStoredCredentials({ token });
assert.ok(credentials);
const shutdown = new AbortController();
const disposals = [];
let phase = 'account_currentness';
try {
    const observation = acquireRequesterAccountEncryptionCurrentness({ accountId: guestId, token, serverBaseUrl: home });
    disposals.push(() => observation.dispose());
    const currentness = await observation.readWitness();
    assert.equal(currentness.mode, 'plain');
    phase = 'account_settings';
    const snapshot = await runWithServerHttpBaseUrl(home, () => bootstrapAccountSettingsContext({
        credentials, mode: 'blocking', publication: 'invocation', allowCacheFallback: false,
        expectedAccountEncryptionMode: currentness.mode, minSettingsVersion: currentness.settingsVersion,
        honorAccountSettingsModeEnv: false,
    }));
    const savedSecretOperationContext = runWithServerHttpBaseUrl(home, () => createInvocationSavedSecretOperationContextV1({
        credentials, snapshot, serverHttpBaseUrl: home, isCurrent: async signal => !signal?.aborted
            && (observation.isCurrent(currentness) || sameRequesterAccountEncryptionCurrentness(await observation.read(signal), currentness)),
    }));
    disposals.push(() => savedSecretOperationContext.withdrawCatalog());
    const publication = createRequesterAccountSettingsPublication({ observation, currentness, operationContext: savedSecretOperationContext });
    disposals.push(() => publication.dispose());
    const approvalProfiles = createRequesterApprovalProfilePublication({ observation, operationContext: savedSecretOperationContext, signal: shutdown.signal });
    disposals.push(() => approvalProfiles.dispose());
    const actionsSettingsProvider = createSnapshotActionSettingsProvider(() => {
        const settings = savedSecretOperationContext.readSnapshot();
        assert.ok(settings);
        return settings;
    }, savedSecretOperationContext);
    const executor = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
        serverId: identity, serverIdentityId: identity, serverApiUrl: home, actionsSettingsProvider, savedSecretOperationContext });
    async function executeAsPerson(actionId, input) {
        assert.equal(await publication.ensureCurrent(shutdown.signal), true);
        assert.equal(await approvalProfiles.ensureCurrent(shutdown.signal), true);
        return await executor.execute(actionId, input, { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: identity, serverIdentityId: identity, actionRequestId: randomUUID(), signal: shutdown.signal });
    }
    phase = 'start_hosted_session';
    const started = await executeAsPerson(SESSION_SPAWN_NEW_ACTION_ID_V1, launchInput);
    const result = await joinSessionStart({ executeAsPerson }, identity, started);
    if (!result.ok || result.result?.type !== 'success') process.exitCode = 1;
    console.log(JSON.stringify({ ok: result.ok, status: result.result?.type,
        code: result.errorCode ?? result.result?.errorCode, sessionId: result.result?.sessionId, phase }));
} catch (error) {
    console.log(JSON.stringify({ ok: false, code: error.name, phase }));
    process.exitCode = 1;
} finally {
    shutdown.abort();
    for (const dispose of disposals.reverse()) await dispose();
}
