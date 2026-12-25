use std::error::Error;
use std::future::{poll_fn, Future};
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

/// The proxy to use for this address, or none. `Err` when the system names one that can't be used here.
pub type ResolveHomeHttpsProxy = dyn Fn(&Uri) -> Result<Option<HomeHttpsProxy>, ()> + Send + Sync;

/// Asks for the route once per new connection, so a changed network applies to the next one.
#[derive(Clone)]
pub(super) struct HomeHttpsConnector {
    tcp: HttpConnector,
    resolve_proxy: Arc<ResolveHomeHttpsProxy>,
}

impl HomeHttpsConnector {
    pub(super) fn new(resolve_proxy: Arc<ResolveHomeHttpsProxy>) -> Self {
        let mut tcp = HttpConnector::new();
        tcp.enforce_http(false);
        tcp.set_nodelay(true);
        Self { tcp, resolve_proxy }
    }
}

fn tunnel(tcp: HttpConnector, proxy: HomeHttpsProxy) -> Result<Tunnel<HttpsConnector<HttpConnector>>, rustls::Error> {
    // The proxy has its own verified TLS leg. It never has the Home signer.
    let proxy_tls = rustls::ClientConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .and_then(|builder| builder.with_platform_verifier())?
    .with_no_client_auth();
    let connector = HttpsConnectorBuilder::new()
        .with_tls_config(proxy_tls)
        .https_or_http()
        .enable_http1()
        .wrap_connector(tcp);
    let tunnel = Tunnel::new(proxy.url, connector);
    Ok(match proxy.authorization {
        Some(authorization) => tunnel.with_auth(authorization),
        None => tunnel,
    })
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
        self.tcp.poll_ready(context).map_err(Into::into)
    }

    fn call(&mut self, target: Uri) -> Self::Future {
        let mut tcp = self.tcp.clone();
        let resolve_proxy = self.resolve_proxy.clone();
        Box::pin(async move {
            let address = target.clone();
            let proxy_tcp = tcp.clone();
            // The system may fetch and run a proxy script to answer, and reading its authorities touches the disk.
            let tunnel = tokio::task::spawn_blocking(move || {
                let proxy = resolve_proxy(&address)?;
                proxy.map(|proxy| tunnel(proxy_tcp, proxy).map_err(|_| ())).transpose()
            }).await?.map_err(|()| ProxyConnectFailure)?;
            let Some(mut tunnel) = tunnel else { return Ok(tcp.call(target).await?.into()); };
            poll_fn(|context| tunnel.poll_ready(context)).await.map_err(|_| ProxyConnectFailure)?;
            tunnel.call(target).await.map_err(|_| ProxyConnectFailure.into())
        })
    }
}
