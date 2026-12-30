export declare function routeDeploymentProviderHttp(
  input: Readonly<{ proxyUrl: string; caPath: string; hosts: readonly string[] }>,
): Promise<Readonly<{
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
  stop(): Promise<void>;
}>>;
