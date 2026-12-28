import { projectPluginFailureText } from '@happier-dev/plugin-sdk';
import { readMachineProvisionerCredentialRefusal, projectMachineProvisionerActionFailure } from '@happier-dev/plugin-sdk/machine-provisioners';

// Railway Public API: https://docs.railway.com/integrations/api
export const RAILWAY_ORIGIN = 'https://backboard.railway.com';
export const RAILWAY_API = RAILWAY_ORIGIN + '/graphql/v2';

export class NativeError extends Error {
  constructor(readonly code: string, readonly status?: number, readonly nativeErrorCode?: string, readonly validationMessage?: string) {
    super(code);
  }

  get isGraphqlRefusal(): boolean {
    return this.code === 'railway_graphql_access_denied' || this.code === 'railway_commit_not_found'
      || this.code === 'railway_project_not_found' || this.code === 'railway_invalid_request';
  }
}

function readValidationMessage(message: unknown): string | undefined {
  if (typeof message !== 'string') return undefined;
  const text = message.trim();
  // Accept a diagnostic line, excluding request dumps and inline assignments.
  if (!text || /[\r\n\u2028\u2029{}=]|\b(?:headers?|variables?|authorization|cookie)\s*:/iu.test(text)) return undefined;
  return projectPluginFailureText(new Error(text)) === text ? text : undefined;
}

export function railwayErrorCode(error: unknown): string {
  if (error instanceof NativeError) return error.code;
  if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'credential_unavailable') {
    return 'credential_unavailable';
  }
  return 'railway_unavailable';
}

// Railway documents these GraphQL responses as refusals. An error alongside
// data or other errors cannot establish that the request had no effect.
function readGraphqlFailure(errors: unknown, status: number, hasData: boolean): NativeError {
  const entries: readonly unknown[] = Array.isArray(errors) ? errors : [];
  let code = 'railway_graphql_unavailable';
  for (const error of entries) {
    if (error === null || typeof error !== 'object') continue;
    if (!hasData && entries.length === 1 && 'message' in error) {
      if (error.message === 'Not Authorized') code = 'railway_graphql_access_denied';
      if (error.message === 'Commit not found') code = 'railway_commit_not_found';
      if (error.message === 'Project not found') code = 'railway_project_not_found';
    }
    const extensions = 'extensions' in error ? error.extensions : undefined;
    if (extensions && typeof extensions === 'object' && 'code' in extensions && typeof extensions.code === 'string'
      && /^(?:BAD_USER_INPUT|INTERNAL_SERVER_ERROR|PROJECT_LIMIT_REACHED|ENVIRONMENT_LIMIT_REACHED|ALREADY_EXISTS|CONFLICT|FORBIDDEN|UNAUTHENTICATED)$/.test(extensions.code)) {
      if (!hasData && entries.length === 1 && extensions.code === 'BAD_USER_INPUT') {
        return new NativeError('railway_invalid_request', status, extensions.code,
          readValidationMessage('message' in error ? error.message : undefined));
      }
      return new NativeError(code, status, extensions.code);
    }
  }
  return new NativeError(code, status);
}

/** The request adapter carries the invocation's admitted Connected Account. */
export function createRailwayGraphqlClient(request: typeof fetch, signal?: AbortSignal) {
  return async (query: string, variables: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> => {
    try {
      signal?.throwIfAborted();
      const response = await request(RAILWAY_API, {
        method: 'POST', redirect: 'error', signal: signal ?? null,
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, variables }),
      });
      if (!response.ok) {
        const code = readMachineProvisionerCredentialRefusal(response.status) ?? 'railway_http_' + response.status;
        throw new NativeError(code, response.status);
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new NativeError('railway_invalid_response', response.status);
      }
      if (!body || typeof body !== 'object') throw new NativeError('railway_invalid_response');
      // HTTP 200 does not establish GraphQL success.
      if ('errors' in body && (!Array.isArray(body.errors) || body.errors.length > 0)) {
        throw readGraphqlFailure(body.errors, response.status, 'data' in body && body.data !== null);
      }
      if (!('data' in body) || !body.data || typeof body.data !== 'object' || Array.isArray(body.data)) {
        throw new NativeError('railway_invalid_response');
      }
      return body.data as Record<string, unknown>;
    } catch (error) {
      return projectMachineProvisionerActionFailure(error, () => {
        throw error instanceof NativeError ? error : new NativeError(railwayErrorCode(error));
      });
    }
  };
}
