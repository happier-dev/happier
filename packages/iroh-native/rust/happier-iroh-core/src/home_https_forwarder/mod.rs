use std::convert::Infallible;
use std::error::Error;
use std::io;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::sync::{Arc, Mutex};

use http::header::{self, HeaderName, HeaderValue};
use http::uri::{Authority, Scheme};
use http::{HeaderMap, Method, Request, Response, StatusCode, Uri};
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Empty};
use hyper::body::{Bytes, Incoming};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::upgrade::{self, OnUpgrade};
use hyper_rustls::{HttpsConnector, HttpsConnectorBuilder};
use hyper_util::client::legacy::Client;
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use subtle::ConstantTimeEq;
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinSet;

use crate::stream::pump_bidirectional;

pub mod identity;
mod proxy;
pub use proxy::{HomeHttpsProxy, ResolveHomeHttpsProxy};
use proxy::{HomeHttpsConnector, ProxyConnectFailure};

#[cfg(test)]
mod tests;

const ADMISSION: &str = "x-happier-home-client-certificate-admission";
const FORWARDED_STATUS: &str = "x-happier-home-client-certificate-status";
const LOCAL_FAILURE: &str = "x-happier-home-client-certificate-failure";

type ResponseBody = UnsyncBoxBody<Bytes, hyper::Error>;
type Upstream = Client<HttpsConnector<HomeHttpsConnector>, Incoming>;
type AdmitUpstream = dyn Fn(&Uri) -> Result<(), &'static str> + Send + Sync;

struct ListenerScope {
    origin: Uri,
    capability: HeaderValue,
    upstream: Arc<HomeHttpsUpstreamPool>,
    admit_upstream: Arc<AdmitUpstream>,
}

/// Replaces idle connections on resume. Admitted requests retain their client's pool
/// for the lifetime of the request, while the next request dials under the same identity.
pub struct HomeHttpsUpstreamPool {
    connector: HttpsConnector<HomeHttpsConnector>,
    client: Mutex<Upstream>,
}

impl HomeHttpsUpstreamPool {
    fn new(connector: HttpsConnector<HomeHttpsConnector>) -> Self {
        let client = Mutex::new(Self::build_client(connector.clone()));
        Self { connector, client }
    }

    fn build_client(connector: HttpsConnector<HomeHttpsConnector>) -> Upstream {
        Client::builder(TokioExecutor::new())
            .pool_timer(TokioTimer::new())
            .retry_canceled_requests(false)
            .build(connector)
    }

    fn client(&self) -> Upstream {
        self.client.lock().unwrap_or_else(|error| error.into_inner()).clone()
    }

    pub fn retire_idle_connections(&self) {
        let mut client = self.client.lock().unwrap_or_else(|error| error.into_inner());
        *client = Self::build_client(self.connector.clone());
    }
}

/// An HTTPS-only local listener for one already approved origin and one Rustls
/// client configuration. The caller owns the worker and awaits its exit.
pub struct HomeHttpsForwarder {
    listener: TcpListener,
    scope: Arc<ListenerScope>,
}

impl HomeHttpsForwarder {
    pub async fn bind(
        origin: Uri,
        capability: HeaderValue,
        tls: rustls::ClientConfig,
        admit_upstream: Arc<AdmitUpstream>,
        resolve_proxy: Arc<ResolveHomeHttpsProxy>,
    ) -> io::Result<Self> {
        if origin.scheme() != Some(&Scheme::HTTPS)
            || origin.authority().is_none_or(|authority| authority.as_str().contains('@'))
            || origin.path_and_query().is_some_and(|path| path.as_str() != "/")
        {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "expected an HTTPS origin"));
        }
        let listener = TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0)).await?;
        let connector = HttpsConnectorBuilder::new()
            .with_tls_config(tls)
            .https_only()
            .enable_http1()
            .wrap_connector(HomeHttpsConnector::new(resolve_proxy));
        let upstream = Arc::new(HomeHttpsUpstreamPool::new(connector));
        Ok(Self {
            listener,
            scope: Arc::new(ListenerScope { origin, capability, upstream, admit_upstream }),
        })
    }

    pub fn port(&self) -> io::Result<u16> {
        Ok(self.listener.local_addr()?.port())
    }

    pub fn upstream_pool(&self) -> Arc<HomeHttpsUpstreamPool> {
        self.scope.upstream.clone()
    }

    pub async fn run(
        self,
        mut stop: watch::Receiver<bool>,
        admission_closed: oneshot::Sender<()>,
    ) -> io::Result<()> {
        let Self { listener, scope } = self;
        let mut connections = JoinSet::new();
        let result = loop {
            if *stop.borrow() { break Ok(()); }
            tokio::select! {
                biased;
                _ = stop.changed() => break Ok(()),
                item = listener.accept() => {
                    let stream = match item {
                        Ok((stream, _)) => stream,
                        Err(error) => break Err(error),
                    };
                    if stream.set_nodelay(true).is_err() { continue; }
                    connections.spawn(serve(stream, scope.clone(), stop.clone()));
                }
                item = connections.join_next(), if !connections.is_empty() => {
                    if item.is_some_and(|result| result.is_err()) {
                        break Err(io::Error::other("Home HTTPS forwarder connection failed"));
                    }
                }
            }
        };
        drop(listener);
        let _ = admission_closed.send(());
        drop(scope);
        if result.is_err() { connections.abort_all(); }
        while let Some(joined) = connections.join_next().await {
            if let Err(error) = joined {
                if error.is_panic() {
                    return Err(io::Error::other("Home HTTPS forwarder connection failed"));
                }
            }
        }
        result
    }
}

async fn serve(stream: TcpStream, scope: Arc<ListenerScope>, mut stop: watch::Receiver<bool>) {
    // At most one upgrade is possible on this HTTP/1.1 TCP connection. The
    // service sends it back to this same task for the duration of the pump.
    let (upgrade_tx, mut upgrade_rx) = tokio::sync::mpsc::channel(1);
    let response_stop = stop.clone();
    let service = service_fn(move |request| {
        forward(request, scope.clone(), response_stop.clone(), upgrade_tx.clone())
    });
    let mut connection = std::pin::pin!(http1::Builder::new()
        .serve_connection(TokioIo::new(stream), service)
        .with_upgrades());
    if *stop.borrow() { return; }
    tokio::select! {
        result = &mut connection => {
            if result.is_err() { return; }
        }
        _ = stop.changed() => {
            connection.as_mut().graceful_shutdown();
            let _ = connection.await;
            return;
        }
    }
    if let Ok((local, upstream)) = upgrade_rx.try_recv() {
        tokio::select! {
            biased;
            _ = stop.changed() => {}
            _ = pump_upgrade(local, upstream) => {}
        }
    }
}

async fn forward(
    mut request: Request<Incoming>,
    scope: Arc<ListenerScope>,
    stop: watch::Receiver<bool>,
    upgrade_tx: tokio::sync::mpsc::Sender<(OnUpgrade, OnUpgrade)>,
) -> Result<Response<ResponseBody>, Infallible> {
    let websocket = match prepare_request(&mut request, &scope.origin, &scope.capability) {
        Ok(upgrade) => upgrade,
        Err(status) => return Ok(empty_response(status)),
    };
    if *stop.borrow() { return Ok(empty_response(StatusCode::SERVICE_UNAVAILABLE)); }
    if let Err(code) = (scope.admit_upstream)(request.uri()) {
        return Ok(local_failure(code));
    }
    let local_upgrade = websocket.then(|| upgrade::on(&mut request));
    let mut response = match scope.upstream.client().request(request).await {
        Ok(response) => response,
        Err(error) => {
            let code = classified_tls_error(&error);
            return Ok(code.map_or_else(|| empty_response(StatusCode::BAD_GATEWAY), local_failure));
        }
    };
    let switched = response.status() == StatusCode::SWITCHING_PROTOCOLS;
    if switched {
        let Some(local) = local_upgrade else {
            return Ok(empty_response(StatusCode::BAD_GATEWAY));
        };
        if !websocket_upgrade(response.headers()) {
            return Ok(empty_response(StatusCode::BAD_GATEWAY));
        }
        if upgrade_tx.try_send((local, upgrade::on(&mut response))).is_err() {
            return Ok(empty_response(StatusCode::BAD_GATEWAY));
        }
    }

    prepare_response(&mut response, switched);
    Ok(response.map(BodyExt::boxed_unsync))
}

fn empty_response(status: StatusCode) -> Response<ResponseBody> {
    let mut response = Response::new(Empty::<Bytes>::new().map_err(|error| match error {}).boxed_unsync());
    *response.status_mut() = status;
    response
}

fn local_failure(code: &'static str) -> Response<ResponseBody> {
    let mut response = empty_response(StatusCode::BAD_GATEWAY);
    response.headers_mut().insert(LOCAL_FAILURE, HeaderValue::from_static(code));
    response
}

fn classified_tls_error(mut error: &(dyn Error + 'static)) -> Option<&'static str> {
    loop {
        if error.downcast_ref::<ProxyConnectFailure>().is_some() {
            return Some("client_certificate_proxy_required");
        }
        if let Some(error) = error.downcast_ref::<rustls::Error>() {
            use rustls::AlertDescription as Alert;
            return match error {
                rustls::Error::AlertReceived(Alert::CertificateRequired) => Some("client_certificate_required"),
                rustls::Error::AlertReceived(Alert::BadCertificate | Alert::UnsupportedCertificate
                    | Alert::CertificateRevoked | Alert::CertificateExpired | Alert::UnknownCA)
                    => Some("client_certificate_rejected"),
                rustls::Error::InvalidCertificate(_) => Some("server_certificate_untrusted"),
                rustls::Error::General(reason) if reason == "client_certificate_unavailable" => {
                    Some("client_certificate_unavailable")
                }
                _ => None,
            };
        }
        // The I/O wrapper may forward source() past the contained TLS error.
        error = match error.downcast_ref::<io::Error>().and_then(io::Error::get_ref) {
            Some(inner) => inner,
            None => error.source()?,
        };
    }
}

async fn pump_upgrade(local: OnUpgrade, upstream: OnUpgrade) {
    if let Ok((local, upstream)) = tokio::try_join!(local, upstream) {
        let (mut lr, mut lw) = tokio::io::split(TokioIo::new(local));
        let (mut ur, mut uw) = tokio::io::split(TokioIo::new(upstream));
        pump_bidirectional(&mut lr, &mut lw, &mut ur, &mut uw).await;
    }
}

fn prepare_request<B>(
    request: &mut Request<B>,
    origin: &Uri,
    capability: &HeaderValue,
) -> Result<bool, StatusCode> {
    let mut values = request.headers().get_all(ADMISSION).iter();
    let supplied = values.next().ok_or(StatusCode::FORBIDDEN)?;
    if values.next().is_some() || !bool::from(supplied.as_bytes().ct_eq(capability.as_bytes())) {
        return Err(StatusCode::FORBIDDEN);
    }
    let original_uri = request.uri();
    if request.method() == Method::CONNECT
        || original_uri.scheme().is_some()
        || original_uri.authority().is_some()
        || !original_uri.path().starts_with('/')
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let authority = origin.authority().ok_or(StatusCode::BAD_REQUEST)?;
    let path = original_uri.path_and_query().ok_or(StatusCode::BAD_REQUEST)?;
    *request.uri_mut() = Uri::builder()
        .scheme(Scheme::HTTPS)
        .authority(authority.clone())
        .path_and_query(path.clone())
        .build().map_err(|_| StatusCode::BAD_REQUEST)?;
    let headers = request.headers_mut();
    let websocket = websocket_upgrade(headers);
    strip_hop_headers(headers);
    headers.remove(ADMISSION);
    headers.remove(header::COOKIE);
    set_upstream_host(headers, authority)?;
    if websocket {
        pass_upgrade(headers);
        let ws_origin = format!("https://{authority}");
        headers.insert(header::ORIGIN, HeaderValue::from_str(&ws_origin).map_err(|_| StatusCode::BAD_REQUEST)?);
    }
    Ok(websocket)
}

fn set_upstream_host(headers: &mut HeaderMap, authority: &Authority) -> Result<(), StatusCode> {
    headers.insert(header::HOST, HeaderValue::from_str(authority.as_str()).map_err(|_| StatusCode::BAD_REQUEST)?);
    Ok(())
}

fn prepare_response<B>(response: &mut Response<B>, websocket: bool) {
    let status = response.status();
    let headers = response.headers_mut();
    strip_hop_headers(headers);
    headers.remove(ADMISSION);
    headers.remove(LOCAL_FAILURE);
    headers.remove(FORWARDED_STATUS);
    headers.remove(header::SET_COOKIE);
    if websocket { pass_upgrade(headers); }
    if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
        // RN must never follow a redirect from the loopback leg. Its HTTP
        // dispatch can reconstruct the status and evaluate the original URL.
        headers.insert(FORWARDED_STATUS, HeaderValue::from(status.as_u16()));
        *response.status_mut() = StatusCode::BAD_GATEWAY;
    }
}

fn websocket_upgrade(headers: &HeaderMap) -> bool {
    headers.get(header::UPGRADE).is_some_and(|value| value.as_bytes().eq_ignore_ascii_case(b"websocket"))
        && connection_tokens(headers).any(|token| token.eq_ignore_ascii_case("upgrade"))
}

fn connection_tokens(headers: &HeaderMap) -> impl Iterator<Item = &str> {
    headers.get_all(header::CONNECTION).iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(',').map(str::trim))
}

fn pass_upgrade(headers: &mut HeaderMap) {
    headers.insert(header::CONNECTION, HeaderValue::from_static("upgrade"));
    headers.insert(header::UPGRADE, HeaderValue::from_static("websocket"));
}

fn strip_hop_headers(headers: &mut HeaderMap) {
    let nominated: Vec<_> = connection_tokens(headers)
        .filter_map(|token| HeaderName::from_bytes(token.as_bytes()).ok())
        .collect();
    for name in nominated { headers.remove(name); }
    for name in [
        header::CONNECTION, header::UPGRADE, header::TRANSFER_ENCODING, header::TE, header::TRAILER,
        header::PROXY_AUTHENTICATE, header::PROXY_AUTHORIZATION,
        HeaderName::from_static("proxy-connection"), HeaderName::from_static("keep-alive"),
    ] {
        headers.remove(name);
    }
}
