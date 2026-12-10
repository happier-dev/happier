import {
  methods,
  RequestError,
  type AuthenticateRequest,
  type AuthenticateResponse,
  type CancelNotification,
  type ClientContext,
  type ForkSessionRequest,
  type ForkSessionResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type DeleteSessionRequest,
  type DeleteSessionResponse,
  type InitializeRequest,
  type InitializeResponse,
  type LoadSessionRequest,
  type LoadSessionResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SetSessionConfigOptionRequest,
  type SetSessionConfigOptionResponse,
  type SetSessionModeRequest,
  type SetSessionModeResponse,
} from '@agentclientprotocol/sdk/unstable';
import { AsyncLocalStorage } from 'node:async_hooks';
import { redactBugReportSensitiveText, trimBugReportTextToMaxBytes } from '@happier-dev/protocol/bugs/reports/redaction';
import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';

import type { AcpClientConnectionOptions } from './types';
import { projectAcpPromptFailureCause } from './projectAcpPromptFailureCause';
import { classifyProviderLimitEvidence, parseProviderResetAt } from '@/daemon/connectedServices/quotas/normalization';

const ACP_ERROR_DIAGNOSTIC_MAX_BYTES = 16_384;

export type AcpNewSessionRequestPatch = Readonly<{
  requestMeta?: Readonly<Record<string, unknown>>;
  extraParams?: Readonly<Record<string, unknown>>;
}>;

export type AcpNewSessionRequestTransformer = (input: Readonly<{
  request: NewSessionRequest;
  initializeResponse: InitializeResponse | null;
}>) => AcpNewSessionRequestPatch | null | undefined | Promise<AcpNewSessionRequestPatch | null | undefined>;

const acpNewSessionRequestTransformerStorage = new AsyncLocalStorage<AcpNewSessionRequestTransformer>();

/** Scope a provider adapter hook to transform `session/new` on this opening handshake only. */
export function withAcpNewSessionRequestTransformer<T>(
  transformer: AcpNewSessionRequestTransformer,
  run: () => Promise<T>,
): Promise<T> {
  return acpNewSessionRequestTransformerStorage.run(transformer, run);
}

function cloneErrorWithSanitizedData(
  error: Error,
  data: Record<string, unknown>,
): Error & { data: Record<string, unknown> } {
  const descriptors = Object.getOwnPropertyDescriptors(error);
  delete descriptors.data;
  delete descriptors.authenticationSetupFailure;
  const clone = Object.create(Object.getPrototypeOf(error)) as Error & { data: Record<string, unknown> };
  Object.defineProperties(clone, descriptors);
  Object.defineProperty(clone, 'data', {
    configurable: true,
    enumerable: true,
    writable: true,
    value: data,
  });
  return clone;
}

export class AcpAgentPeer {
  private lastInitializeResponse: InitializeResponse | null = null;

  constructor(
    private readonly context: ClientContext,
    private readonly connectionSignal: AbortSignal,
    private readonly isAuthenticationSetupFailure?: AcpClientConnectionOptions['isAuthenticationSetupFailure'],
    private readonly projectTerminalEvidence?: AcpClientConnectionOptions['projectTerminalEvidence'],
  ) {}

  private assertActive(): void {
    if (this.connectionSignal.aborted) {
      throw Object.assign(new Error('ACP connection is closed'), { retryable: false });
    }
  }

  private async requestWithDiagnostics<Response>(request: () => Promise<Response>, prompt = false): Promise<Response> {
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof Error)) throw error;

      const failureCause = prompt && error instanceof RequestError ? projectAcpPromptFailureCause(error) : undefined;
      const data = (error as Error & { data?: unknown }).data;
      const dataRecord = data && typeof data === 'object' && !Array.isArray(data)
        ? data as Record<string, unknown>
        : null;
      const authenticationSetupFailure = this.isAuthenticationSetupFailure?.({
        code: 'code' in error ? error.code : undefined,
        data,
      }) === true;
      // The Agent reads its own vendor facts from `data` here, before the payload is reduced below;
      // only the projected, validated diagnostic survives.
      let projectedDiagnostic = null;
      if (this.projectTerminalEvidence) {
        const rawCode = 'code' in error ? error.code : undefined;
        const jsonData = AgentRuntimeJsonValueV1Schema.safeParse(data);
        projectedDiagnostic = this.projectTerminalEvidence({
          kind: 'request_error',
          code: typeof rawCode === 'number' || typeof rawCode === 'string' ? rawCode : null,
          message: error.message,
          data: jsonData.success ? jsonData.data : null,
        });
      }
      // Keep diagnostic identity alongside prose, without retaining arbitrary
      // provider payloads (request bodies, headers or credential material).
      const rawDetails = [
        typeof dataRecord?.details === 'string' ? dataRecord.details.trim() : '',
        ...(['service', 'errorName'] as const).flatMap((key) => {
          const value = dataRecord?.[key];
          return typeof value === 'string' && value.trim() ? [`${key}=${value.trim()}`] : [];
        }),
      ].filter(Boolean).join('; ');
      const sanitizedDetails = rawDetails
        ? trimBugReportTextToMaxBytes(
          redactBugReportSensitiveText(rawDetails),
          ACP_ERROR_DIAGNOSTIC_MAX_BYTES,
        ).trim()
        : '';

      const limitCategory = classifyProviderLimitEvidence([error, dataRecord]).category;
      const sanitizedData = {
        ...(sanitizedDetails ? { details: sanitizedDetails } : {}),
        ...(limitCategory === 'usage_limit' || limitCategory === 'rate_limit' ? {
          limitCategory,
          ...parseProviderResetAt({ body: dataRecord, headers: dataRecord?.headers, nowMs: Date.now() }),
        } : {}),
      };
      let safeError = error as Error & { data?: unknown };
      if (dataRecord) {
        // Retain normalized limit facts, never arbitrary provider payload fields.
        try {
          safeError.data = sanitizedData;
        } catch {
          safeError = cloneErrorWithSanitizedData(error, sanitizedData);
        }
      }
      const messageWithDetails = sanitizedDetails && !error.message.includes(sanitizedDetails)
        ? `${error.message}: ${sanitizedDetails}`
        : error.message;
      safeError.message = trimBugReportTextToMaxBytes(
        redactBugReportSensitiveText(messageWithDetails),
        ACP_ERROR_DIAGNOSTIC_MAX_BYTES,
      ).trim() || 'ACP request failed';
      if (typeof safeError.stack === 'string') {
        safeError.stack = trimBugReportTextToMaxBytes(
          redactBugReportSensitiveText(safeError.stack),
          ACP_ERROR_DIAGNOSTIC_MAX_BYTES,
        );
      }
      if (projectedDiagnostic) {
        if (!Object.isExtensible(safeError)
          || Object.getOwnPropertyDescriptor(safeError, 'diagnostic')?.configurable === false) {
          safeError = cloneErrorWithSanitizedData(safeError, sanitizedData);
        }
        // The canonical public diagnostic owner adopts a supplied, validated diagnostic as-is.
        Object.defineProperty(safeError, 'diagnostic', {
          configurable: true,
          enumerable: true,
          writable: true,
          value: projectedDiagnostic,
        });
      }
      if (failureCause && !projectedDiagnostic) {
        Object.defineProperty(safeError, 'failureCause', { configurable: true, value: failureCause });
      }
      if (authenticationSetupFailure) {
        if (!Object.isExtensible(safeError)
          || Object.getOwnPropertyDescriptor(safeError, 'authenticationSetupFailure')?.configurable === false) {
          safeError = cloneErrorWithSanitizedData(safeError, sanitizedData);
        }
        Object.defineProperty(safeError, 'authenticationSetupFailure', {
          configurable: true,
          value: true,
        });
      }
      // This peer cannot reconnect. Retrying on its closed transport only delays
      // the existing startup failure; provider refusals on a live peer may retry.
      if (this.connectionSignal.aborted) Object.assign(safeError, { retryable: false });
      throw safeError;
    }
  }

  async initialize(params: InitializeRequest): Promise<InitializeResponse> {
    this.assertActive();
    const response = await this.requestWithDiagnostics(() => this.context.request(methods.agent.initialize, params));
    this.lastInitializeResponse = response;
    return response;
  }

  authenticate(params: AuthenticateRequest): Promise<AuthenticateResponse> {
    this.assertActive();
    return this.requestWithDiagnostics(() => this.context.request(methods.agent.authenticate, params));
  }

  async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    this.assertActive();
    const transformer = acpNewSessionRequestTransformerStorage.getStore();
    let effectiveParams: NewSessionRequest = params;
    if (transformer) {
      const patch = await transformer({
        request: params,
        initializeResponse: this.lastInitializeResponse,
      });
      if (patch) {
        const mergedMeta = patch.requestMeta
          ? { ...(params._meta ?? {}), ...patch.requestMeta }
          : params._meta;
        const safeExtra = patch.extraParams ? { ...patch.extraParams } : {};
        delete safeExtra.cwd;
        delete safeExtra.mcpServers;
        delete safeExtra._meta;
        effectiveParams = {
          ...safeExtra,
          ...params,
          ...(mergedMeta !== undefined ? { _meta: mergedMeta } : {}),
        } as NewSessionRequest;
      }
    }
    return this.requestWithDiagnostics(() => this.context.request(methods.agent.session.new, effectiveParams));
  }

  async loadSession(params: LoadSessionRequest): Promise<LoadSessionResponse> {
    this.assertActive();
    return await this.requestWithDiagnostics(
      () => this.context.request(methods.agent.session.load, params),
    ) ?? {};
  }

  /** `session/resume`: reopen a session without replaying its history (advertised by `sessionCapabilities.resume`). */
  async resumeSession(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    this.assertActive();
    return await this.requestWithDiagnostics(
      () => this.context.request(methods.agent.session.resume, params),
    ) ?? {};
  }

  forkSession(params: ForkSessionRequest): Promise<ForkSessionResponse> {
    this.assertActive();
    return this.requestWithDiagnostics(() => this.context.request(methods.agent.session.fork, params));
  }

  listSessions(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    this.assertActive();
    return this.requestWithDiagnostics(() => this.context.request(methods.agent.session.list, params));
  }

  closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse> {
    this.assertActive();
    return this.requestWithDiagnostics(() => this.context.request(methods.agent.session.close, params));
  }

  deleteSession(params: DeleteSessionRequest): Promise<DeleteSessionResponse> {
    this.assertActive();
    return this.requestWithDiagnostics(() => this.context.request(methods.agent.session.delete, params));
  }

  prompt(params: PromptRequest): Promise<PromptResponse> {
    this.assertActive();
    return this.requestWithDiagnostics(() => this.context.request(methods.agent.session.prompt, params), true);
  }

  setSessionMode(params: SetSessionModeRequest): Promise<SetSessionModeResponse> {
    this.assertActive();
    return this.requestWithDiagnostics(() => this.context.request(methods.agent.session.setMode, params));
  }

  setSessionConfigOption(
    params: SetSessionConfigOptionRequest,
  ): Promise<SetSessionConfigOptionResponse> {
    this.assertActive();
    return this.requestWithDiagnostics(
      () => this.context.request(methods.agent.session.setConfigOption, params),
    );
  }

  setSessionModelLegacy(params: Readonly<{
    sessionId: string;
    modelId: string;
    _meta?: Readonly<Record<string, unknown>>;
  }>): Promise<unknown> {
    return this.requestExtension('session/set_model', params);
  }

  cancel(params: CancelNotification): Promise<void> {
    this.assertActive();
    return this.context.notify(methods.agent.session.cancel, params);
  }

  async requestExtension<Response = unknown, Params = unknown>(
    method: string,
    params?: Params,
    options?: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>,
  ): Promise<Response> {
    this.assertActive();
    const controller = new AbortController();
    const timeoutMs = typeof options?.timeoutMs === 'number'
      && Number.isFinite(options.timeoutMs)
      && options.timeoutMs > 0
      ? Math.trunc(options.timeoutMs)
      : null;
    let timeout: ReturnType<typeof setTimeout> | null = null;

    const abortFromCaller = (): void => {
      if (controller.signal.aborted) return;
      const error = new Error('ACP extension request was aborted');
      error.name = 'AbortError';
      controller.abort(error);
    };
    options?.signal?.addEventListener('abort', abortFromCaller, { once: true });
    if (options?.signal?.aborted) abortFromCaller();

    let timeoutError: Error | null = null;
    if (timeoutMs !== null) {
      timeout = setTimeout(() => {
        timeoutError = new Error(`ACP extension request timed out after ${timeoutMs}ms`);
        if (!controller.signal.aborted) controller.abort(timeoutError);
      }, timeoutMs);
    }

    const request = this.requestWithDiagnostics(() => this.context.request<Response, Params>(
      method,
      params,
      { cancellationSignal: controller.signal },
    ));
    const aborted = new Promise<never>((_resolve, reject) => {
      const rejectAborted = (): void => {
        const reason = timeoutError ?? controller.signal.reason;
        if (reason instanceof Error) reject(reason);
        else {
          const error = new Error('ACP extension request was aborted');
          error.name = 'AbortError';
          reject(error);
        }
      };
      if (controller.signal.aborted) rejectAborted();
      else controller.signal.addEventListener('abort', rejectAborted, { once: true });
    });

    return await Promise.race([request, aborted]).finally(() => {
      if (timeout) clearTimeout(timeout);
      options?.signal?.removeEventListener('abort', abortFromCaller);
    });
  }
}
