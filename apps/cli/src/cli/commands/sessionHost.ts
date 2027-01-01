import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { readHostedSessionScope, sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { createSessionHostHomeFeatures } from '@/features/sessionHostHomeFeatures';
import { observeEventLoopOperation, startEventLoopFreezeWatch } from '@/utils/diagnostics/eventLoopFreezeWatch';

import type { CommandContext, CommandHandler } from '../commandRegistry';

/**
 * `happier session-host`: the daemon's session host (internal; launched only by the daemon spawn
 * owner). It runs each daemon-added Session's runner command through the ordinary CLI dispatch,
 * inside that Session's own scope, and holds one Account carrier for all of them.
 */
export const handleSessionHostCliCommand: CommandHandler = async (context) => {
  if (context.args.length !== 1) throw new Error('session-host takes no arguments');
  const {
    startSessionHost,
    SESSION_HOST_READY_LINE,
    runWithRunnerHomeTransport,
    readPublishedDaemonProcessBirth,
    readStoredCredentials,
    createSessionHostCredentialHold,
    SessionHostLaunchAccountChangedError,
    createSessionHostAccountCurrentness,
    logger,
  } = await import('./sessionHostReadiness');
  const accountCurrentness = createSessionHostAccountCurrentness();
  const credentialHold = createSessionHostCredentialHold(accountCurrentness.installedCredentialIdentity);
  const homeFeatures = createSessionHostHomeFeatures();
  let stopFreezeWatch: (() => void) | undefined;
  const lent = await runWithRunnerHomeTransport(async () => {
    const host = await startSessionHost({
      holdAccountCurrentness: accountCurrentness.hold,
      holdHomeFeatures: homeFeatures.hold,
      runSessionCommand: async (argv, launch, bindInstalledAccountContact) => {
        // An unbound host parks without the Session's diagnostic sampling timer.
        stopFreezeWatch ??= startEventLoopFreezeWatch('session-host', (fields) => {
          logger.warnLocalFile('[Event loop] Freeze detected', fields);
        });
        const [{ dispatchCli }, { parseCliArgs }] = await observeEventLoopOperation('runner_entry_load', () => Promise.all([
          import('@/cli/dispatch'),
          import('@/cli/parseArgs'),
        ]));
        const { args, terminalRuntime } = parseCliArgs([...argv]);
        const dispatch = (sessionStart?: CommandContext['sessionStart']) => dispatchCli({
          args, terminalRuntime, rawArgv: [...process.argv.slice(0, 2), ...argv],
          ...(sessionStart ? { sessionStart } : {}),
        });
        const endWithAdmissionFailure = async (error: unknown) => {
          const { reportSessionRunnerFailure } = await import('@/cli/resolveSessionRunnerFailureExitCode');
          const { endSessionCommand } = await import('@/agent/runtime/lifecycle/runnerTerminationHandlers');
          endSessionCommand(reportSessionRunnerFailure(error));
        };
        // The daemon already admitted this Session's Account and Machine: its command re-derives neither.
        let credentials: Awaited<ReturnType<typeof credentialHold.resolve>> | null = null;
        if (launch.account) {
          try {
            const account = launch.account;
            credentials = await observeEventLoopOperation('runner_account_admission', () => credentialHold.resolve(account));
          } catch (error) {
            // A Session admitted for another Account than the one signed in here: end it with its typed cause.
            await endWithAdmissionFailure(error);
            return;
          }
        }
        const sessionStart = launch.account && credentials
          ? { credentials, machineId: launch.account.machineId, daemonAdmitted: true as const,
              ...(launch.account.settingsVersion === undefined ? {} : { accountSettingsVersionFloor: launch.account.settingsVersion }) }
          : undefined;
        const dispatchInstalledAccount = async () => {
          if (!sessionStart || bindInstalledAccountContact(sessionStart.credentials.token)) await dispatch(sessionStart);
        };
        const release = launch.account && credentials ? accountCurrentness.attach(launch.account, credentials) : undefined;
        const scope = readHostedSessionScope();
        if (scope && launch.account && credentials && release) {
          scope.installedHomeConnection = accountCurrentness.installedHomeConnection(launch.account, credentials);
        }
        try {
          await homeFeatures.run(configuration.activeServerId, resolveServerHttpBaseUrl(), () =>
            accountCurrentness.withProtectedCustody(async () => {
              const settings = launch.requesterSettings;
              const isolated = launch.runnerBootstrap?.bootstrap.launch?.agentIsolationRuntimeHome;
              if (!settings && !isolated) return await dispatchInstalledAccount();
              const { REQUESTER_SESSION_CREDENTIAL_FILE_ENV } = await import('@/daemon/sessionEncryption/requesterSessionCustody');
              const hasRequesterCredential = sessionProcessEnvironment()[REQUESTER_SESSION_CREDENTIAL_FILE_ENV] !== undefined;
              if (!settings && !hasRequesterCredential) return await dispatchInstalledAccount();

              const { createSessionLaunchSettingsStaleError, projectProtectedSessionLiveSettings, readSessionHostRequesterSettingsContext } =
                await import('@/agent/runtime/lifecycle/sessionHostRequesterSettings');
              if (!settings) return await endWithAdmissionFailure(createSessionLaunchSettingsStaleError());

              const childCredentials = hasRequesterCredential ? await readStoredCredentials() : null;
              const requester = childCredentials?.requesterSessionCredentialScope?.requesterSession;
              if (!childCredentials || requester?.attribution.accountId !== settings.accountId
                || requester.attribution.serverId !== settings.serverId || requester.sessionId !== settings.sessionId
                || requester.homeServerIdentityId !== settings.homeServerIdentityId) {
                return await endWithAdmissionFailure(new SessionHostLaunchAccountChangedError());
              }
              const accountSettingsContext = readSessionHostRequesterSettingsContext(settings);
              const scope = readHostedSessionScope();
              if (scope) {
                scope.protectedRequesterLaunch = {
                  projection: settings,
                  observeLiveSettings: accountCurrentness.observeRequesterSettings(childCredentials),
                  ...(accountSettingsContext ? { initialLiveSettings: projectProtectedSessionLiveSettings({
                    ...accountSettingsContext,
                    rawSettings: settings.admitted?.values,
                    settingsWithheld: settings.settingsWithheld,
                  }) } : {}),
                };
              }
              return await dispatch({
                credentials: childCredentials, machineId: requester.attribution.machineId, daemonAdmitted: true,
                settingsCustody: 'launch', accountSettingsVersionFloor: settings.versionFloor,
                ...(accountSettingsContext ? { accountSettingsContext } : {}),
              });
            }));
        } finally {
          release?.();
        }
      },
      // The daemon that launched (or later adopts) this host publishes its process birth in its own state.
      readTrustedCaller: readPublishedDaemonProcessBirth,
      // Held for a Session about to be created (New Session intent): prepare what that Session's
      // command runs before it arrives.
      preloadSessionRunner: () => observeEventLoopOperation('runner_preload', async () => {
        const { preloadSessionRunner } = await import('@/agent/runtime/lifecycle/sessionRunnerPreload');
        await preloadSessionRunner();
      }),
      preloadSessionRuntime: () => observeEventLoopOperation('runtime_preload', async () => {
        const { preloadSessionRuntime } = await import('@/agent/runtime/lifecycle/sessionRuntimePreload');
        await preloadSessionRuntime();
      }),
      preloadTypedCommand: () => observeEventLoopOperation('typed_command_preload', async () => {
        const { preloadTypedCommand } = await import('@/terminal/lent/commandPreload');
        await preloadTypedCommand('standby');
      }),
    });
    process.stdout.write(`${SESSION_HOST_READY_LINE} ${process.pid}\n`);
    return await Promise.race([host.whenEnded.then(() => null), host.whenLent]);
  }, context.signal).finally(() => stopFreezeWatch?.());
  if (lent) {
    const [{ runBorrowedCommand }, { runCliBootstrap }, { projectPath }] = await Promise.all([
      import('@/terminal/lent/borrower'), import('@/cli/bootstrap'), import('@/projectPath')]);
    await runBorrowedCommand(lent, () => runCliBootstrap(pathToFileURL(join(projectPath(), 'package-dist', 'index.mjs')).href));
  }
};
