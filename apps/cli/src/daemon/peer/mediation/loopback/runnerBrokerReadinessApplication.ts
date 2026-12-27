import type { Socket } from 'node:net';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionOutputDiagnostic } from '@happier-dev/protocol/actions/executor/actionFailureDiagnostic';
import type { FastifyInstance } from 'fastify';
import axios from '@/api/client/credentialAxios';
import { doesRunnerBrokerReadinessResponseMatchRequestV1, RunnerBrokerReadinessResponseV1Schema } from '@happier-dev/protocol/teams/credentials/readinessV1';
import { RunnerBrokerReadinessRequestV1Schema } from '@happier-dev/protocol/ephemeralRunner/brokerReadinessRequestV1';
import type { RunnerBrokerReadinessRequestV1, RunnerBrokerReadinessResponseV1 } from '@happier-dev/protocol/teams';

const RUNNER_BROKER_READINESS_BODY_LIMIT_BYTES = 64 * 1024;

export type RunnerBrokerReadinessAuthorizer = (
  request: RunnerBrokerReadinessRequestV1,
  signal: AbortSignal,
) => Promise<RunnerBrokerReadinessResponseV1>;

const admittedReadiness = Symbol('admittedReadiness');
type AdmittedReadinessSocket = Socket & { [admittedReadiness]?: RunnerBrokerReadinessResponseV1 };

export type RunnerBrokerReadinessLocalCurrentnessCheck = (
  input: Readonly<{
    selection: RunnerBrokerReadinessResponseV1['credentialSelectionBinding'];
    modelId: RunnerBrokerReadinessRequestV1['modelId'];
  }>,
  signal: AbortSignal,
) => Promise<RunnerBrokerReadinessResponseV1['readiness']>;

export function registerRunnerBrokerReadinessApplication(
  app: FastifyInstance,
  dependencies: Readonly<{
    authorize?: RunnerBrokerReadinessAuthorizer;
    checkLocalCurrentness?: RunnerBrokerReadinessLocalCurrentnessCheck;
  }>,
): void {
  app.post('/readiness', async (request, reply) => {
    const parsed = RunnerBrokerReadinessRequestV1Schema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send();
    const abort = new AbortController();
    const onClose = () => abort.abort(new Error('runner_broker_readiness_client_closed'));
    request.raw.once('aborted', onClose);
    if (request.raw.aborted) onClose();
    try {
      let response = dependencies.authorize
        ? RunnerBrokerReadinessResponseV1Schema.parse(await dependencies.authorize(parsed.data, abort.signal))
        : (request.raw.socket as AdmittedReadinessSocket)[admittedReadiness];
      abort.signal.throwIfAborted();
      if (!response || !doesRunnerBrokerReadinessResponseMatchRequestV1(parsed.data, response)) {
        return reply.code(403).send();
      }
      if (response.readiness.kind === 'available' && dependencies.checkLocalCurrentness) {
        const currentness = await dependencies.checkLocalCurrentness(
          {
            selection: response.credentialSelectionBinding,
            modelId: parsed.data.modelId,
          },
          abort.signal,
        );
        if (currentness.kind !== 'available') {
          const failureCause = readActionOutputDiagnostic(currentness)?.failureCause;
          response = { ...response, readiness: currentness, ...(failureCause ? { failureCause } : {}) };
        }
      }
      abort.signal.throwIfAborted();
      return reply.code(200).send(response);
    } catch (error) {
      const homeStatus = axios.isAxiosError(error) ? error.response?.status : undefined;
      const status = homeStatus !== undefined
        && homeStatus >= 400
        && homeStatus < 500
        && homeStatus !== 429
        ? 403
        : 503;
      return reply.code(status).send({ failureCause: readActionOutputDiagnostic(error)?.failureCause
        ?? projectActionFailureCauseV1(error, 'runner.broker_readiness') });
    } finally {
      request.raw.off('aborted', onClose);
    }
  });
}

export function createRunnerBrokerReadinessApplicationLifecycle(input: Readonly<{
  checkLocalCurrentness: RunnerBrokerReadinessLocalCurrentnessCheck;
}>): Readonly<{
  prepareTarget(authorization: RunnerBrokerReadinessResponseV1): Promise<{ acceptSocket(socket: Socket): void }>;
  stop(): Promise<void>;
}> {
  let ready: Promise<FastifyInstance> | undefined;
  return Object.freeze({
    prepareTarget: async (authorization) => {
      ready ??= (async () => {
        const { default: fastify } = await import('fastify');
        const app = fastify({ logger: false, bodyLimit: RUNNER_BROKER_READINESS_BODY_LIMIT_BYTES });
        registerRunnerBrokerReadinessApplication(app, input);
        try {
          await app.ready();
          return app;
        } catch (error) {
          ready = undefined;
          await app.close().catch(() => undefined);
          throw error;
        }
      })();
      const app = await ready;
      return {
        acceptSocket(socket: AdmittedReadinessSocket) {
          // The existing one-shot proxy passes only its claimed connection.
          socket[admittedReadiness] = authorization;
          app.server.emit('connection', socket);
          socket.resume();
        },
      };
    },
    stop: async () => {
      const active = ready;
      ready = undefined;
      const app = await active?.catch(() => undefined);
      await app?.close();
    },
  });
}
