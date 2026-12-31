const mount = '/fixture';
const certificate = `${mount}/server.pem`;
const key = `${mount}/server.key`;
const ca = `${mount}/client-ca.pem`;

const identityHeaders = [
  'Client-Cert',
  'Client-Cert-Chain',
  'X-Happier-Client-Cert',
  'X-Forwarded-Tls-Client-Cert',
  'X-Forwarded-Tls-Client-Cert-Info',
  'X-Happier-Client-Cert-Email',
  'X-Happier-Client-Cert-Upn',
  'X-Happier-Client-Cert-Subject',
  'X-Happier-Client-Cert-Issuer',
  'X-Happier-Client-Cert-Sha256',
];

const homeRoute = '^/(?:v[0-9]+/|health(?:/|$))';

export type GatewayTarget = Readonly<{
  home: string;
  web?: string;
}>;

export function renderNginxFixture(input: Readonly<{
  address: string;
  protectedPort?: number;
  optionalPort: number;
  ordinaryPort: number;
  nginxForwardedFormat?: 'legacy_headers' | 'nginx_escaped_pem';
  target: GatewayTarget;
  ordinary: GatewayTarget;
  ordinaryHomeBrowserHandoff?: boolean;
}>) {
  function proxy(upstream: string) {
    return `
      proxy_pass ${upstream};
      proxy_http_version 1.1;
      proxy_buffering off;
      proxy_request_buffering off;
    `;
  }

  function browserHandoffLocation(prefix: string, upstream: string, readable: boolean) {
    return `
    location ^~ /${prefix}/ {
      ${readable ? '' : 'proxy_hide_header Access-Control-Allow-Origin;'}
      rewrite ^/${prefix}(/.*)$ $1 break;
      ${proxy(upstream)}
    }`;
  }

  function server(port: number, target: GatewayTarget, mode: 'on' | 'optional' | 'off') {
    const identity = input.nginxForwardedFormat === 'legacy_headers'
      ? new Map([['X-Happier-Client-Cert-Subject', '$verified_client_subject']])
      : new Map([['X-Happier-Client-Cert', '$verified_client_leaf']]);
    const forwardedIdentity = identityHeaders.map((header) => {
      const value = mode === 'off' ? '""' : identity.get(header) ?? '""';
      return `proxy_set_header ${header} ${value};`;
    }).join('\n    ');
    return `
  server {
    listen ${input.address}:${port} ssl;
    ssl_certificate ${certificate};
    ssl_certificate_key ${key};
    ssl_client_certificate ${ca};
    ssl_verify_client ${mode};
    ssl_verify_depth 2;
    ssl_protocols ${mode === 'on' ? 'TLSv1.3' : 'TLSv1.2 TLSv1.3'};
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Forwarded "";
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $upstream_connection;
    ${forwardedIdentity}
    ${mode === 'on' && input.ordinaryHomeBrowserHandoff ? [
      browserHandoffLocation('browser', input.ordinary.home, false),
      browserHandoffLocation('browser-readable', input.ordinary.home, true),
      browserHandoffLocation('browser-other', target.home, false),
    ].join('') : ''}
    location ^~ /home/ {
      rewrite ^/home(/.*)$ $1 break;
      ${proxy(target.home)}
    }
    location ~ ${homeRoute} {
      ${proxy(target.home)}
    }
    location / {
      ${proxy(target.web ?? target.home)}
    }
  }`;
  }

  return `worker_processes 1;
error_log /dev/null;
events {}
http {
  map $http_upgrade $upstream_connection {
    default upgrade;
    "" "";
  }
  map $ssl_client_verify $verified_client_leaf {
    default "";
    SUCCESS $ssl_client_escaped_cert;
  }
  map $ssl_client_verify $verified_client_subject {
    default "";
    SUCCESS $ssl_client_s_dn;
  }
  map $ssl_client_s_dn $peer_label {
    default none;
    "CN=A" A;
    "CN=B" B;
    "CN=mappingCollision" mappingCollision;
    "CN=expired" expired;
    "CN=rejected" rejected;
  }
  map $request_uri $route_label {
    default other;
    ~^/home/health(?:[?]|$) prefixed_health;
    ~^/home/v1/features(?:[?]|$) prefixed_features;
    ~^/home/v1/updates/ prefixed_socket;
    ~^/home/v1/home/mtls/test(?:[?]|$) prefixed_certificate_test;
    ~^/home/v1/auth(?:/|[?]|$) prefixed_auth;
    ~^/home/v1/machines(?:/|[?]|$) prefixed_machines;
    ~^/health(?:[?]|$) health;
    ~^/v1/features(?:[?]|$) features;
    ~^/v1/updates/ socket;
    ~^/v1/auth(?:/|[?]|$) auth;
    ~^/v1/machines(?:/|[?]|$) machines;
  }
  map $arg_transport $transport_label {
    default http;
    polling polling;
    websocket websocket;
  }
  log_format qa escape=json
    '{"port":$server_port,"peer":"$peer_label","verified": "$ssl_client_verify",'
    '"tls":"$ssl_protocol","reused":"$ssl_session_reused","connection":"$connection",'
    '"requests":"$connection_requests","method":"$request_method","route":"$route_label",'
    '"transport":"$transport_label","status":$status}';
  access_log /dev/stdout qa;
  ssl_session_cache shared:fixture:1m;
  ${input.protectedPort ? server(input.protectedPort, input.target, 'on') : ''}
  ${server(input.optionalPort, input.target, 'optional')}
  ${server(input.ordinaryPort, input.ordinary, 'off')}
}
`;
}

export function renderCaddyFixture(host: string, address: string, port: number, target: GatewayTarget) {
  function proxy(upstream: string, matcher = '') {
    return `reverse_proxy ${matcher} ${upstream} {
      ${identityHeaders.filter((header) => header !== 'Client-Cert').map((header) => `header_up -${header}`).join('\n      ')}
      header_up Client-Cert ":{http.request.tls.client.certificate_der_base64}:"
    }`;
  }
  return `{
  admin off
  auto_https disable_redirects
  log {
    level ERROR
  }
}
https://${host}:${port} {
  bind ${address}
  tls ${certificate} ${key} {
    protocols tls1.3
    client_auth {
      mode require_and_verify
      trust_pool file ${ca}
    }
  }
  handle_path /home/* {
    ${proxy(target.home)}
  }
  @api path_regexp home ${homeRoute}
  handle @api {
    ${proxy(target.home)}
  }
  handle {
    ${proxy(target.web ?? target.home)}
  }
}
`;
}

export function renderTraefikFixture(target: GatewayTarget) {
  const routed = (rule: string, priority: number, service: string, ...beforeIdentity: string[]) => ({
    entryPoints: ['protected'],
    rule,
    priority,
    service,
    tls: {},
    middlewares: [...beforeIdentity, 'stripIdentity', 'forwardVerified'],
  });
  const service = (url: string) => ({ loadBalancer: { servers: [{ url }] } });
  // JSON is a YAML subset. Use the file provider without a Docker socket mount.
  return JSON.stringify({
    tls: {
      certificates: [{ certFile: certificate, keyFile: key }],
      stores: { default: { defaultCertificate: { certFile: certificate, keyFile: key } } },
      options: {
        default: {
          minVersion: 'VersionTLS13',
          clientAuth: { clientAuthType: 'RequireAndVerifyClientCert', caFiles: [ca] },
        },
      },
    },
    http: {
      routers: {
        prefixed: routed('PathPrefix(`/home/`)', 3, 'home', 'stripPrefix'),
        api: routed('PathRegexp(`' + homeRoute + '`)', 2, 'home'),
        web: routed('PathPrefix(`/`)', 1, 'web'),
      },
      middlewares: {
        stripPrefix: { stripPrefix: { prefixes: ['/home'] } },
        stripIdentity: { headers: { customRequestHeaders: Object.fromEntries(identityHeaders.map((header) => [header, ''])) } },
        forwardVerified: { passTLSClientCert: { pem: true } },
      },
      services: { home: service(target.home), web: service(target.web ?? target.home) },
    },
  });
}
