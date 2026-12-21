#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "ios")]
mod apple;

use std::collections::HashMap;
use std::io;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use happier_iroh_core::home_https_forwarder::identity::{client_config, SignWithPlatform};
use happier_iroh_core::home_https_forwarder::{HomeHttpsForwarder, HomeHttpsUpstreamPool};
use http::{HeaderValue, Uri};
use rustls::pki_types::CertificateDer;
use serde::Serialize;
use tokio::runtime::{Builder, Runtime};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;

struct Forwarder {
    expires_at_ms: u64,
    upstream_pool: Arc<HomeHttpsUpstreamPool>,
    stop: watch::Sender<bool>,
    admission_closed: oneshot::Receiver<()>,
    job: JoinHandle<io::Result<()>>,
}

#[derive(Serialize)]
pub(crate) struct ForwarderMetadata {
    pub(crate) handle: String,
    pub(crate) port: u16,
    pub(crate) capability: String,
}

type DirectRoute = dyn Fn(&Uri) -> bool + Send + Sync;
type OnClose = dyn Fn(&str) + Send + Sync;
static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);

fn forwarders() -> &'static Mutex<HashMap<u64, Forwarder>> {
    static FORWARDERS: OnceLock<Mutex<HashMap<u64, Forwarder>>> = OnceLock::new();
    FORWARDERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn runtime() -> &'static Runtime {
    static RUNTIME: OnceLock<Runtime> = OnceLock::new();
    RUNTIME.get_or_init(|| {
        Builder::new_multi_thread()
            .thread_name("happier-home-https")
            .worker_threads(1)
            .enable_all()
            .build().expect("Home HTTPS runtime must build")
    })
}

pub(crate) fn start(
    origin: &str,
    chain: Vec<Vec<u8>>,
    schemes: &[u16],
    expires_at_ms: u64,
    sign: Arc<SignWithPlatform>,
    direct_route: Arc<DirectRoute>,
    on_close: Arc<OnClose>,
) -> Result<ForwarderMetadata, &'static str> {
    if binding_expired(expires_at_ms) { return Err("client_certificate_expired"); }
    let origin = origin.parse::<Uri>().map_err(|_| "client_certificate_unavailable")?;
    let chain = chain.into_iter().map(CertificateDer::from).collect();
    // Hardware and user-presence signing may block. Do not occupy Iroh's worker
    // or the Home HTTPS event loop while Keychain or the JVM performs the call.
    let sign_on_worker = Arc::new(move |scheme, transcript: &[u8]| {
        tokio::task::block_in_place(|| sign(scheme, transcript))
    });
    let config = client_config(chain, schemes, sign_on_worker)
        .map_err(|_| "client_certificate_unavailable")?;

    let mut random = [0u8; 32];
    getrandom::fill(&mut random).map_err(|_| "client_certificate_unavailable")?;
    let capability = URL_SAFE_NO_PAD.encode(random);
    let mut admission = HeaderValue::from_str(&capability).map_err(|_| "client_certificate_unavailable")?;
    admission.set_sensitive(true);
    let admit_upstream = Arc::new(move |url: &Uri| {
        if binding_expired(expires_at_ms) { return Err("client_certificate_expired"); }
        if !direct_route(url) { return Err("client_certificate_proxy_required"); }
        Ok(())
    });
    let listener = runtime().block_on(HomeHttpsForwarder::bind(origin, admission, config, admit_upstream))
        .map_err(|_| "client_certificate_unavailable")?;
    let port = listener.port().map_err(|_| "client_certificate_unavailable")?;
    let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
    let (stop, stop_rx) = watch::channel(false);
    let (closed_tx, admission_closed) = oneshot::channel();
    let mut active = forwarders().lock().map_err(|_| "client_certificate_unavailable")?;
    let upstream_pool = listener.upstream_pool();
    let requested_stop = stop_rx.clone();
    let job = runtime().spawn(async move {
        let result = listener.run(stop_rx, closed_tx).await;
        if !*requested_stop.borrow() {
            on_close(&handle.to_string());
        }
        result
    });
    active.insert(handle, Forwarder { expires_at_ms, upstream_pool, stop, admission_closed, job });
    Ok(ForwarderMetadata { handle: handle.to_string(), port, capability })
}

pub(crate) fn is_listening(handle: &str) -> bool {
    let Ok(handle) = handle.parse::<u64>() else { return false; };
    let Ok(active) = forwarders().lock() else { return false; };
    active.get(&handle).is_some_and(|listener| !listener.job.is_finished() && !binding_expired(listener.expires_at_ms))
}

pub(crate) fn retire_idle_connections(handle: &str) -> bool {
    let Ok(handle) = handle.parse::<u64>() else { return false; };
    let Ok(active) = forwarders().lock() else { return false; };
    if let Some(listener) = active.get(&handle) {
        listener.upstream_pool.retire_idle_connections();
    }
    true
}

fn binding_expired(expires_at_ms: u64) -> bool {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(true, |now| now.as_millis() >= u128::from(expires_at_ms))
}

pub(crate) fn stop(handle: &str) -> Result<(), &'static str> {
    let handle = handle.parse::<u64>().map_err(|_| "client_certificate_unavailable")?;
    let mut active = forwarders().lock().map_err(|_| "client_certificate_unavailable")?;
    let Some(listener) = active.remove(&handle) else { return Ok(()); };
    drop(active);
    listener.stop.send_replace(true);
    // The local port is no longer reachable after this signal. The isolated
    // worker completes requests already admitted under the old identity.
    let _ = listener.admission_closed.blocking_recv();
    Ok(())
}
