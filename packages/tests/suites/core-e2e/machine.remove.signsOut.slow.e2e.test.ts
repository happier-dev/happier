import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { z } from 'zod/mini';

import { installPersonFirstUseAnswerBoundary } from '@happier-tests/ui-action-client';

import { bindExternalActionExecutionAuthorizationHttpPathV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1,
  ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1,
  ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1,
  AccountSignInsListOutputSchema,
  OTHER_COMPUTER_SIGN_IN_METHOD_V1,
} from '@happier-dev/protocol/auth/accountSignIns';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalQueueListResultV1Schema, ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { isApprovalRequestV2InFlightStatus } from '@happier-dev/protocol/approvals/approvalRequestV1';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION } from '@happier-dev/protocol/sessions/control/contract';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import {
  ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1,
  ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1,
  ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1,
  APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
  APPROVAL_REQUEST_GET_ACTION_ID_V1,
  APPROVAL_REQUEST_LIST_ACTION_ID_V1,
  MACHINE_LIST_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_REMOVE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';

import { readDaemonState } from '../../src/testkit/daemon/daemon';
import { enrollProjectDaemonHome } from '../../src/testkit/daemon/projectDaemon';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { registerMachineIdentity } from '../../src/testkit/machineIdentity';
import { selectOwnAgentKey, SYNTHETIC_CREDENTIAL_MARKER } from '../../src/testkit/ownAgentKey';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { createRunDirs } from '../../src/testkit/runDir';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { waitForRegexInFile } from '../../src/testkit/waitForRegexInFile';
import { runCliJson, type JsonEnvelope } from '../../src/testkit/uiE2e/cliJson';
import { waitFor } from '../../src/testkit/timing';

const AccountSignInsListEnvelopeSchema = z.object({ data: AccountSignInsListOutputSchema });
const run = createRunDirs({ runLabel: 'core' });

describe('Remove machine signs out a paired computer', () => {
  it('signs out the removed computer and preserves access from another paired computer', async () => {
    const testDir = run.testDir('machine-remove-signs-out');
    const postgres = await startDatabaseWorkbenchPostgres();
    try {
      const fixture = await startTeamSetupFFixture({
        testDir, dbProvider: 'postgres', advertiseRequestObservationEndpoint: true,
        serverEnv: {
          DATABASE_URL: postgres.homeDatabaseUrl,
          HAPPIER_FEATURE_SOCIAL_FRIENDS__ENABLED: '1',
          HAPPIER_FEATURE_SOCIAL_FRIENDS__ALLOW_USERNAME: '1',
        },
      });
      try {
        const owner = await fixture.createAccount('owner');
        const ownerId = readAccountIdFromToken(owner.credentials.token);
        if (!ownerId) throw new Error('Owner fixture omitted its Account identity');
        const outsider = await fixture.createAccount('outsider');
        const removed = await fixture.enrollDaemon(owner, { env: { HAPPIER_LOG_LEVEL: 'debug' } });
        const retained = await fixture.enrollDaemon(owner);
        const machineId = removed.target.machineId;
        const pairedCredential = decodeStoredCredentials(JSON.parse(await readFile(
          join(resolveCliHomeStoragePaths(removed.homeDir).serversDir, removed.cliServerId, 'access.key'), 'utf8',
        )));
        if (!pairedCredential) throw new Error('Terminal pairing omitted its persisted credential');
        await postgres.sql('happier', 'CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
        const countBindingReads = async () => Number(await postgres.sql('happier', `
          SELECT COALESCE(SUM(calls), 0) FROM pg_stat_statements
          WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND query ~* '^SELECT' AND query LIKE '%"signInId" = %'
            AND query NOT LIKE '%"revokedAt"%'
        `));
        const beforeRegistration = await countBindingReads();
        const registered = await registerMachineIdentity({
          baseUrl: fixture.actionServerApiUrl, token: pairedCredential.token, machineId,
        });
        expect(registered.status).toBe(200);
        // The existing auth lookup selects revocation state. An already-bound registration adds no query.
        expect(await countBindingReads() - beforeRegistration).toBe(0);

        const pairedCli = (cliHomeDir: string, label: string, args: string[]) => runCliJson({
          testDir, cliHomeDir, label, serverUrl: fixture.actionServerApiUrl,
          webappUrl: fixture.server.baseUrl, env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions },
          launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1],
          args,
        });
        const invoke = (cliHomeDir: string, label: string, action: string, input: unknown) => pairedCli(cliHomeDir, label,
          ['actions', 'invoke', action, '--input-json', JSON.stringify(input), '--yes', '--json']);
        await fixture.assertKnownGoodMachineControl(owner, removed);
        await fixture.assertKnownGoodMachineControl(owner, retained);
        expect(await invoke(removed.homeDir, 'removed-before', MACHINE_LIST_ACTION_ID_V1, { serverId: fixture.serverId }))
          .toMatchObject({ ok: true });
        // Keep one App signed in across the Devices reads and all Inbox decisions.
        const guest = await owner.withPersonActionClient(async executeAsOwner => {
          async function decideInApp(invocation: JsonEnvelope, actionId: string, decision: 'approve' | 'reject') {
            expect(invocation).toMatchObject({ ok: true });
            const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(invocation.data);
            const queue = await executeAsOwner(APPROVAL_REQUEST_LIST_ACTION_ID_V1, { actionId, status: 'open' });
            if (!queue.ok) throw new Error(`Could not read the App Inbox (${queue.errorCode})`);
            expect(ApprovalQueueListResultV1Schema.parse(queue.result).items.map(item => item.artifactId)).toEqual([artifactId]);
            expect(await executeAsOwner(APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, { artifactId, decision }))
              .toMatchObject({ ok: true });
            await waitFor(async () => {
              const result = await executeAsOwner(APPROVAL_REQUEST_GET_ACTION_ID_V1, { artifactId });
              if (!result.ok) throw new Error(`Could not read the App decision (${result.errorCode})`);
              const { request } = ApprovalRequestGetResultV1Schema.parse(result.result);
              if (isApprovalRequestV2InFlightStatus(request.status)) return false;
              expect(request).toMatchObject({ status: decision === 'approve' ? 'executed' : 'rejected' });
              return true;
            }, { context: `${actionId} ${decision} in the App`, failFast: true });
          }
          const signedInApp = await executeAsOwner(ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, {});
          if (!signedInApp.ok) throw new Error(`The App could not list its sign-ins (${signedInApp.errorCode})`);
          const appSignIn = AccountSignInsListOutputSchema.parse(signedInApp.result).signIns.find(row => row.current);
          if (!appSignIn) throw new Error('The App has no current sign-in');
          expect(appSignIn).toMatchObject({ kind: 'account', method: 'key_challenge' });
          const beforeDevices = await invoke(retained.homeDir, 'devices-before', ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, {});
          const { signIns: beforeRows, legacySignIns } = AccountSignInsListEnvelopeSchema.parse(beforeDevices).data;
          expect(beforeRows[0]).toMatchObject({ machineId: retained.target.machineId, current: true });
          const removedSignIn = beforeRows.find(row => row.machineId === machineId);
          expect(removedSignIn).toMatchObject({ current: false, kind: 'terminal' });
          expect(beforeRows.find(row => row.id === appSignIn.id))
            .toMatchObject({ kind: 'account', method: 'key_challenge', current: false });

          expect(legacySignIns).toBe('none');

          // An upgraded Home leaves this false for existing Accounts that may have unrecorded sign-ins.
          const ownerIdSql = ownerId.replaceAll("'", "''");
          await postgres.sql('happier', `UPDATE "Account" SET "legacySignInsRevoked" = false WHERE "id" = '${ownerIdSql}'`);
          const upgradedDevices = AccountSignInsListEnvelopeSchema.parse(
            await invoke(retained.homeDir, 'devices-on-upgraded-home', ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, {}),
          ).data;
          expect(upgradedDevices.legacySignIns).toBe('possible');
          expect(new Set(upgradedDevices.signIns.map(row => row.id))).toEqual(new Set(beforeRows.map(row => row.id)));
          const grouped = await executeAsOwner(ACCOUNT_SIGN_INS_REVOKE_LEGACY_ACTION_ID_V1, {});
          expect(grouped).toMatchObject({ ok: true, result: { status: 'signed_out' } });
          const afterGrouped = AccountSignInsListEnvelopeSchema.parse(
            await invoke(retained.homeDir, 'devices-after-grouped-sign-out', ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, {}),
          ).data;
          expect(afterGrouped.legacySignIns).toBe('none');
          expect(new Set(afterGrouped.signIns.map(row => row.id))).toEqual(new Set(beforeRows.map(row => row.id)));
          expect(afterGrouped.signIns.find(row => row.current)?.id).toBe(beforeRows[0].id);
          expect(await invoke(removed.homeDir, 'second-device-after-grouped-sign-out', MACHINE_LIST_ACTION_ID_V1, {
            serverId: fixture.serverId,
          })).toMatchObject({ ok: true });

          const revokePath = `/v1/machines/${machineId}/revoke`;
          const outsiderRevoke = await fetch(new URL(revokePath, fixture.actionServerApiUrl), {
            method: 'POST', headers: { Authorization: `Bearer ${outsider.auth.token}` },
          });
          expect(outsiderRevoke.status).toBe(404);
          expect(await outsiderRevoke.json()).toEqual({ error: 'machine_not_found' });

          const beforeRemoval = fixture.requestProxy?.entries().length ?? 0;
          const removalRequests = () => fixture.requestProxy?.entries().slice(beforeRemoval)
            .filter(request => request.method === 'POST' && request.path === revokePath);
          const pendingRemoval = await pairedCli(removed.homeDir, 'remove-self', ['machines', 'remove', '--machine-id', machineId, '--yes', '--json']);
          expect(removalRequests()).toHaveLength(0);
          await decideInApp(pendingRemoval, MACHINE_REMOVE_ACTION_ID_V1, 'approve');
          expect(removalRequests()).toMatchObject([{ statusCode: 200 }]);
          const daemonLogPath = removed.daemon.state.daemonLogPath;
          if (!daemonLogPath) throw new Error('Removed daemon did not publish its log path');
          await waitForRegexInFile({ path: daemonLogPath, regex: /\[API MACHINE\] Auth failed/,
            context: 'removed daemon settles in terminal authentication failure' });
          const revokedProcess = removed.daemon.proc.child;
          expect(revokedProcess.pid).toBe(removed.daemon.state.pid);
          const exit = revokedProcess.exitCode !== null || revokedProcess.signalCode !== null
            ? [revokedProcess.exitCode, revokedProcess.signalCode]
            : await once(revokedProcess, 'exit', { signal: AbortSignal.timeout(30_000) });
          expect(exit).toEqual([0, null]);
          expect(await readDaemonState(removed.homeDir)).toBeNull();
          expect(await invoke(removed.homeDir, 'removed-after', MACHINE_LIST_ACTION_ID_V1, { serverId: fixture.serverId }))
            .toMatchObject({ ok: false, error: { code: 'action_home_signed_out' } });
          expect(await invoke(retained.homeDir, 'retained-after', MACHINE_LIST_ACTION_ID_V1, { serverId: fixture.serverId }))
            .toMatchObject({ ok: true });

          const afterDevices = await invoke(retained.homeDir, 'devices-after-removal', ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, {});
          const afterRows = AccountSignInsListEnvelopeSchema.parse(afterDevices).data.signIns;
          expect(afterRows[0]).toMatchObject({ machineId: retained.target.machineId, current: true });
          expect(afterRows.map(row => row.id).sort()).toEqual(
            beforeRows.filter(row => row.id !== removedSignIn?.id).map(row => row.id).sort(),
          );

          const removedAuthStatus = await runCliJson({
            testDir, cliHomeDir: removed.homeDir, label: 'removed-auth-status', serverUrl: fixture.actionServerApiUrl,
            webappUrl: fixture.server.baseUrl, env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions },
            launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true }, acceptedExitCodes: [1],
            args: ['auth', 'status', '--json'],
          });
          expect(removedAuthStatus).toMatchObject({ ok: false, error: { code: 'not_authenticated', credentialState: 'invalid' } });

          const repaired = await enrollProjectDaemonHome({
            testDir: join(testDir, 'repair'), homeDir: removed.homeDir, account: owner,
            serverUrl: fixture.actionServerApiUrl, serverId: fixture.serverId, sourceOptions: fixture.sourceOptions,
            forceLogin: false,
          });
          expect(repaired.machineId).not.toBe(machineId);
          const repairedDaemon = await fixture.enrollDaemon(owner, { pairedHome: repaired });
          expect(repairedDaemon.daemon.state.pid).not.toBe(revokedProcess.pid);
          await fixture.assertKnownGoodMachineControl(owner, repairedDaemon);
          expect(await invoke(removed.homeDir, 'repaired', MACHINE_LIST_ACTION_ID_V1, { serverId: fixture.serverId }))
            .toMatchObject({ ok: true });
          const beforeSignOut = await runCliJson({
            testDir, cliHomeDir: repaired.homeDir, label: 'repaired-device-list', serverUrl: fixture.actionServerApiUrl,
            webappUrl: fixture.server.baseUrl, env: { ...process.env, NODE_OPTIONS: fixture.sourceOptions },
            launchOptions: { preferSourceEntrypoint: true, skipSharedDepsBuild: true },
            args: ['auth', 'devices', 'list', '--json'],
          });
          const { data: { signIns } } = AccountSignInsListEnvelopeSchema.parse(beforeSignOut);
          expect(signIns[0]).toMatchObject({ machineId: repaired.machineId, current: true });
          const targetSignInId = signIns[0].id;
          const readRetainedSignIns = async () => AccountSignInsListEnvelopeSchema.parse(
            await invoke(retained.homeDir, 'retained-device-list', ACCOUNT_SIGN_INS_LIST_ACTION_ID_V1, {}),
          ).data.signIns.map(row => row.id).sort();
          const beforeSignOutIds = await readRetainedSignIns();
          const beforeSignOutRequests = fixture.requestProxy?.entries().length ?? 0;
          const signOutRequests = () => fixture.requestProxy?.entries().slice(beforeSignOutRequests)
            .filter(request => request.method === 'POST' && request.path === ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1);
          for (const decision of ['reject', 'approve'] as const) {
            const pending = await pairedCli(retained.homeDir, `request-device-sign-out-${decision}`,
              ['auth', 'devices', 'sign-out', targetSignInId, '--yes', '--json']);
            expect(signOutRequests()).toHaveLength(0);
            await decideInApp(pending, ACCOUNT_SIGN_INS_REVOKE_ACTION_ID_V1, decision);
            if (decision === 'reject') {
              expect(signOutRequests()).toHaveLength(0);
              expect(await readRetainedSignIns()).toEqual(beforeSignOutIds);
            } else {
              expect(signOutRequests()).toMatchObject([{ statusCode: 200 }]);
              expect(await readRetainedSignIns()).toEqual(beforeSignOutIds.filter(id => id !== targetSignInId));
            }
          }
          expect(await invoke(repaired.homeDir, 'device-signed-out', MACHINE_LIST_ACTION_ID_V1, { serverId: fixture.serverId }))
            .toMatchObject({ ok: false, error: { code: 'action_home_signed_out' } });

          const beforeSecondRemoval = fixture.requestProxy?.entries().length ?? 0;
          const secondRemovalRequests = () => fixture.requestProxy?.entries().slice(beforeSecondRemoval)
            .filter(request => request.method === 'POST' && request.path === `/v1/machines/${repaired.machineId}/revoke`);
          const pendingSecondRemoval = await invoke(retained.homeDir, 'remove-repaired', MACHINE_REMOVE_ACTION_ID_V1, {
            serverId: fixture.serverId, machineId: repaired.machineId,
          });
          expect(secondRemovalRequests()).toHaveLength(0);
          await decideInApp(pendingSecondRemoval, MACHINE_REMOVE_ACTION_ID_V1, 'approve');
          expect(secondRemovalRequests()).toMatchObject([{ statusCode: 200 }]);
          expect(await invoke(removed.homeDir, 'repaired-then-removed', MACHINE_LIST_ACTION_ID_V1, { serverId: fixture.serverId }))
            .toMatchObject({ ok: false, error: { code: 'action_home_signed_out' } });

          const guest = await fixture.createAccount('guest');
          const guestId = readAccountIdFromToken(guest.credentials.token);
          if (!guestId) throw new Error('Guest fixture omitted its Account identity');
          await setUsername(fixture.server.baseUrl, owner.credentials.token, 'ads_custodian');
          await setUsername(fixture.server.baseUrl, guest.credentials.token, 'ads_guest');
          await addFriend(fixture.server.baseUrl, owner.credentials.token, guestId);
          await addFriend(fixture.server.baseUrl, guest.credentials.token, ownerId);
          expect(await executeAsOwner('machines.access.grant.set', {
            ...retained.target, principal: { kind: 'account', accountId: guestId }, level: 'admin', accessClass: 'full',
          })).toMatchObject({ ok: true, result: { kind: 'saved' } });
          expect(await executeAsOwner('machines.access.prepareKeys', retained.target))
            .toMatchObject({ ok: true, result: { kind: 'prepared' } });
          return guest;
        });
        onTestFinished(installPersonFirstUseAnswerBoundary());
        const startRequestPath = bindExternalActionExecutionAuthorizationHttpPathV1('session.spawn_new');
        const proxy = fixture.requestProxy;
        if (!proxy) throw new Error('Shared Session start requires request observation');
        const { sharedSession, beforeSharedStart } = await guest.withPersonActionClient(async executeAsGuest => {
          const person = { ...guest, executeAsPerson: executeAsGuest };
          const ownKey = await selectOwnAgentKey(person, `${SYNTHETIC_CREDENTIAL_MARKER}guest`);
          const requestStart = proxy.entries().length;
          const start = await joinSessionStart(person, retained.target.serverId,
            await executeAsGuest('session.spawn_new', {
              ...ownKey, executionTarget: retained.target,
              directory: { kind: 'path', path: retained.workspaceDir },
              agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
              permissionMode: 'read-only', approvalProfileId: null,
              connectedServices: { v: 2, bindingsByServiceId: {} }, terminal: { mode: 'plain' },
            }));
          if (!start.ok) throw new Error(`Shared Session start refused (${start.errorCode})`);
          const sharedSession = SessionSpawnNewActionResultV1Schema.parse(start.result);
          if (sharedSession.type !== 'success') throw new Error(`Shared Session start settled as ${sharedSession.type}`);
          expect((await guest.readSessionMetadata(sharedSession.sessionId)).machineId).toBe(retained.target.machineId);
          const turn = await executeAsGuest('session.message.send', {
            sessionId: sharedSession.sessionId, message: 'Confirm the shared Agent is running.', reply: 'none',
          });
          if (!turn.ok) throw new Error(`Shared Session turn refused (${turn.errorCode})`);
          expect(['accepted', 'alreadyAccepted']).toContain(SessionMessageSendResultV1Schema.parse(turn.result).status);
          await fixture.assertSessionAgentOutput(guest, sharedSession.sessionId);
          return { sharedSession, beforeSharedStart: requestStart };
        });

        // Sign out the device that asked Home to start the Session. Its bearer and the work's sign-in are separate.
        const startingDevice = proxy.entries().slice(beforeSharedStart).find(request =>
          request.method === 'POST' && request.statusCode === 200
          && new URL(request.path, fixture.actionServerApiUrl).pathname === startRequestPath,
        )?.headers.authorization;
        if (typeof startingDevice !== 'string') throw new Error('Shared Session start omitted its device');
        const otherDevice = [guest.auth.token, guest.credentials.token]
          .map(token => `Bearer ${token}`).find(bearer => bearer !== startingDevice);
        if (!otherDevice) throw new Error('Guest fixture omitted a separate device sign-in');
        const requestAs = (bearer: string, url: URL, method: 'GET' | 'POST' = 'GET') => fetch(url, {
          method, headers: {
            Authorization: bearer,
            ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(method === 'POST' ? { body: '{}' } : {}),
        });
        const readWorkSignIn = async () => {
          const response = await requestAs(otherDevice,
            new URL(ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, fixture.actionServerApiUrl), 'POST');
          expect(response.status).toBe(200);
          return AccountSignInsListOutputSchema.parse(await response.json()).signIns.find(row =>
            row.method === OTHER_COMPUTER_SIGN_IN_METHOD_V1 && row.machineId === retained.target.machineId);
        };
        const beforeGuestLogout = await readWorkSignIn();
        if (!beforeGuestLogout) throw new Error('Shared Session has no sign-in of its own');
        expect(beforeGuestLogout.current).toBe(false);
        const sharedSessionUrl = new URL(`/v2/sessions/${sharedSession.sessionId}`, fixture.actionServerApiUrl);
        sharedSessionUrl.searchParams.set('projection', SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION);
        expect((await requestAs(startingDevice, sharedSessionUrl)).status).toBe(200);
        const guestLogout = await requestAs(startingDevice,
          new URL(ACCOUNT_SIGN_INS_LOGOUT_HTTP_PATH_V1, fixture.actionServerApiUrl), 'POST');
        expect(guestLogout.status).toBe(200);
        expect(await guestLogout.json()).toMatchObject({ status: 'signed_out' });
        expect((await requestAs(startingDevice, sharedSessionUrl)).status).toBe(401);
        const survivingSession = await requestAs(otherDevice, sharedSessionUrl);
        expect(survivingSession.status).toBe(200);
        expect(await survivingSession.json()).toMatchObject({ session: { id: sharedSession.sessionId, active: true } });
        expect((await readWorkSignIn())?.id).toBe(beforeGuestLogout.id);
        await fixture.assertKnownGoodMachineControl(owner, retained);
      } finally {
        await fixture.stop();
      }
    } finally {
      await postgres.stop();
    }
  });
});
