import { carryHolderReplayRange, getHolderReplayRecord } from '@happier-dev/agent-session-host/sessionHolderReplayPosition';
import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { AgentAcpExtensionContext, AgentAcpTerminalEvidence } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  RequestError,
  type AgentApp,
  type ClientApp,
  type CreateElicitationRequest,
  type CreateElicitationResponse,
  type CreateTerminalRequest,
  type CreateTerminalResponse,
  type KillTerminalRequest,
  type KillTerminalResponse,
  type ParamsParser,
  type ReadTextFileRequest,
  type ReadTextFileResponse,
  type RequestPermissionRequest,
  type RequestPermissionResponse,
  type ReleaseTerminalRequest,
  type ReleaseTerminalResponse,
  type SessionNotification,
  type Stream,
  type TerminalOutputRequest,
  type TerminalOutputResponse,
  type WaitForTerminalExitRequest,
  type WaitForTerminalExitResponse,
  type WriteTextFileRequest,
  type WriteTextFileResponse,
} from '@agentclientprotocol/sdk/unstable';

export type AcpClientTransport = Stream | AgentApp;

export type AcpClientTerminalHandlers = Readonly<{
  create(params: CreateTerminalRequest, signal: AbortSignal): Promise<CreateTerminalResponse>;
  output(params: TerminalOutputRequest): TerminalOutputResponse;
  waitForExit(params: WaitForTerminalExitRequest): Promise<WaitForTerminalExitResponse>;
  kill(params: KillTerminalRequest): Promise<KillTerminalResponse>;
  release(params: ReleaseTerminalRequest): Promise<ReleaseTerminalResponse>;
}>;

export type AcpClientConnectionHandlers = Readonly<{
  requestPermission: (
    params: RequestPermissionRequest,
  ) => RequestPermissionResponse | Promise<RequestPermissionResponse>;
  sessionUpdate: (params: SessionNotification) => void | Promise<void>;
  readTextFile?: (
    params: ReadTextFileRequest,
  ) => ReadTextFileResponse | Promise<ReadTextFileResponse>;
  writeTextFile?: (
    params: WriteTextFileRequest,
  ) => WriteTextFileResponse | Promise<WriteTextFileResponse>;
  terminal?: AcpClientTerminalHandlers;
  createElicitation?: (
    params: CreateElicitationRequest,
    context?: Readonly<{ signal: AbortSignal }>,
  ) => CreateElicitationResponse | Promise<CreateElicitationResponse>;
}>;

export type AcpExtensionHandlerContext = AgentAcpExtensionContext;

export type AcpExtensionContextFactory = (
  method: string,
  sdkSignal: AbortSignal,
  requestId?: string | number,
) => AcpExtensionHandlerContext;

export type AcpExtensionRegistration = Readonly<{
  kind: 'request' | 'notification';
  method: string;
  interactive?: true;
  holdsTranscript?: true;
  register: (app: ClientApp, createContext: AcpExtensionContextFactory) => void;
}>;

function parseExtensionParams<Params>(parser: ParamsParser<Params>, value: unknown): Params {
  try {
    return typeof parser === 'function' ? parser(value) : parser.parse(value);
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw RequestError.invalidParams({ details: 'Extension parameters failed validation' });
  }
}

export function defineAcpExtensionRequest<Params, Response>(
  definition: Readonly<{
    method: string;
    interactive?: true;
    params: ParamsParser<Params>;
    handler: (
      params: Params,
      context: AcpExtensionHandlerContext,
    ) => Response | Promise<Response>;
  }>,
): AcpExtensionRegistration {
  return {
    kind: 'request',
    method: definition.method,
    ...(definition.interactive ? { interactive: true } : {}),
    register: (app, createContext) => {
      app.onRequest(definition.method, { parse: value => parseExtensionParams(definition.params, value) }, (context) => (
        definition.handler(
          context.params,
          createContext(definition.method, context.signal, context.requestId ?? undefined),
        )
      ));
    },
  };
}

export function defineAcpExtensionNotification<Params>(definition: Readonly<{
  method: string;
  holdsTranscript?: true;
  params: ParamsParser<Params>;
  handler: (
    params: Params,
    context: AcpExtensionHandlerContext,
  ) => void | Promise<void>;
}>): AcpExtensionRegistration {
  return {
    kind: 'notification',
    method: definition.method,
    ...(definition.holdsTranscript ? { holdsTranscript: true } : {}),
    register: (app, createContext) => {
      app.onNotification(definition.method, {
        parse: value => {
          const parsed = parseExtensionParams(definition.params, value);
          return definition.holdsTranscript && value && typeof value === 'object' && parsed && typeof parsed === 'object'
            ? carryHolderReplayRange(value, parsed) : parsed;
        },
      }, context => {
        const replay = definition.holdsTranscript && context.params && typeof context.params === 'object'
          ? getHolderReplayRecord(context.params)
          : undefined;
        try {
          return definition.handler(context.params, createContext(definition.method, context.signal));
        } finally {
          // Transcript effects are registered synchronously and settle on their own commit.
          replay?.finishDispatch();
        }
      });
    },
  };
}

export type AcpClientConnectionOptions = Readonly<{
  name: string;
  transport: AcpClientTransport;
  handlers: AcpClientConnectionHandlers;
  extensions?: ReadonlyArray<AcpExtensionRegistration>;
  createExtensionContext?: AcpExtensionContextFactory;
  /** Fixed provider classification extracted before arbitrary error data is stripped. */
  isAuthenticationSetupFailure?: (failure: Readonly<{ code: unknown; data: unknown }>) => boolean;
  /** Agent projection of native terminal evidence, run before arbitrary error data is stripped. */
  projectTerminalEvidence?: AcpTerminalEvidenceProjector;
}>;

/** Returns a validated, redacted diagnostic or null; never throws. */
export type AcpTerminalEvidenceProjector = (
  evidence: AgentAcpTerminalEvidence,
  turn?: Readonly<{ providerSessionId: string | null }>,
) => PluginDiagnosticData | null;
