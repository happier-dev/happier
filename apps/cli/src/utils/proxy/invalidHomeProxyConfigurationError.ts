export class InvalidHomeProxyConfigurationError extends Error {
  readonly code = 'invalid_home_proxy_configuration';

  constructor(message = 'The protected Home requires a valid HTTP or HTTPS CONNECT proxy. Correct the configured proxy URL or set an explicit NO_PROXY exclusion.') {
    super(message);
    this.name = 'InvalidHomeProxyConfigurationError';
  }
}
