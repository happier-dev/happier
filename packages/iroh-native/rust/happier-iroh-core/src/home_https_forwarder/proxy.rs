use std::error::Error;
use std::future::Future;
use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll};

use http::{HeaderValue, Uri};
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder, MaybeHttpsStream};
use hyper_util::client::legacy::connect::{proxy::Tunnel, HttpConnector};
use hyper_util::rt::TokioIo;
use rustls_platform_verifier::BuilderVerifierExt;
use tokio::net::TcpStream;
use tower_service::Service;

#[derive(Clone, PartialEq, Eq)]
pub struct HomeHttpsProxy {
    pub url: Uri,
    pub authorization: Option<HeaderValue>,
}

#[derive(Clone)]
pub(super) enum HomeHttpsConnector {
    Direct(HttpConnector),
    Connect(Tunnel<HttpsConnector<HttpConnector>>),
}

impl HomeHttpsConnector {
    pub(super) fn new(proxy: Option<HomeHttpsProxy>) -> io::Result<Self> {
        let mut tcp = HttpConnector::new();
        tcp.enforce_http(false);
        tcp.set_nodelay(true);
        let Some(proxy) = proxy else { return Ok(Self::Direct(tcp)); };

        // The proxy has its own verified TLS leg. It never has the Home signer.
        let proxy_tls = rustls::ClientConfig::builder_with_provider(Arc::new(
            rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .and_then(|builder| builder.with_platform_verifier())
        .map_err(io::Error::other)?
        .with_no_client_auth();
        let connector = HttpsConnectorBuilder::new()
            .with_tls_config(proxy_tls)
            .https_or_http()
            .enable_http1()
            .wrap_connector(tcp);
        let mut tunnel = Tunnel::new(proxy.url, connector);
        if let Some(authorization) = proxy.authorization {
            tunnel = tunnel.with_auth(authorization);
        }
        Ok(Self::Connect(tunnel))
    }
}

type ConnectError = Box<dyn Error + Send + Sync>;

#[derive(Debug)]
pub(super) struct ProxyConnectFailure;

impl std::fmt::Display for ProxyConnectFailure {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str("Home HTTPS proxy connection failed")
    }
}

impl Error for ProxyConnectFailure {}

impl Service<Uri> for HomeHttpsConnector {
    type Response = MaybeHttpsStream<TokioIo<TcpStream>>;
    type Error = ConnectError;
    type Future = Pin<Box<dyn Future<Output = Result<Self::Response, Self::Error>> + Send>>;

    fn poll_ready(&mut self, context: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
        match self {
            Self::Direct(connector) => connector.poll_ready(context).map_err(Into::into),
            Self::Connect(connector) => connector.poll_ready(context).map_err(|_| ProxyConnectFailure.into()),
        }
    }

    fn call(&mut self, target: Uri) -> Self::Future {
        match self {
            Self::Direct(connector) => {
                let connect = connector.call(target);
                Box::pin(async move { Ok(connect.await?.into()) })
            }
            Self::Connect(connector) => {
                let connect = connector.call(target);
                Box::pin(async move { connect.await.map_err(|_| ProxyConnectFailure.into()) })
            }
        }
    }
}
