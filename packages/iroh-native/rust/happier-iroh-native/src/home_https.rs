#[cfg(target_os = "ios")]
mod apple;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(any(target_os = "ios", target_os = "macos"))]
mod apple_proxy;

use std::collections::HashMap;
use std::io;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use happier_iroh_core::home_https_forwarder::identity::{client_config, SignWithPlatform};
use happier_iroh_core::home_https_forwarder::{
    HomeHttpsForwarder, HomeHttpsProxy, HomeHttpsUpstreamPool, ResolveHomeHttpsProxy,
};
use http::{HeaderValue, Uri};
use rustls::pki_types::CertificateDer;
use serde::{Deserialize, Serialize};
use tokio::runtime::{Builder, Runtime};
use tokio::sync::{oneshot, watch};
use tokio::task::JoinHandle;

struct Forwarder {
    metadata: ForwarderMetadata,
    managed: Option<ManagedBinding>,
    upstream_pool: Arc<HomeHttpsUpstreamPool>,
    stop: watch::Sender<bool>,
    admission_closed: oneshot::Receiver<()>,
    job: JoinHandle<io::Result<()>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForwarderMetadata {
    pub handle: String,
    pub port: u16,
    pub capability: String,
    pub expires_at_ms: u64,
}

pub(super) struct PlatformIdentity {
    chain: Vec<Vec<u8>>,
    schemes: Vec<u16>,
    expires_at_ms: u64,
    sign: Arc<SignWithPlatform>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IdentityError {
    Unavailable,
    Unsupported,
    Expired,
    ProxyRequired,
    /// A chosen file is not a readable certificate or key.
    FileInvalid,
    /// The chosen files hold a certificate without its private key.
    FileWithoutKey,
}

impl IdentityError {
    pub fn code(self) -> &'static str {
        match self {
            Self::Unavailable => "client_certificate_unavailable",
            Self::Unsupported => "client_certificate_unsupported",
            Self::Expired => "client_certificate_expired",
            Self::ProxyRequired => "client_certificate_proxy_required",
            Self::FileInvalid => "client_certificate_import_invalid",
            Self::FileWithoutKey => "client_certificate_import_no_identity",
        }
    }
}

impl std::fmt::Display for IdentityError {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str(match self {
            Self::Unavailable => "Unlock the operating system certificate or contact your IT administrator.",
            Self::Unsupported => "Contact your IT administrator to configure a supported certificate provider.",
            Self::Expired => "Renew the operating system certificate or contact your IT administrator.",
            Self::ProxyRequired => "Contact your IT administrator to configure a supported proxy route for this address.",
            Self::FileInvalid => "Choose an unencrypted PEM certificate chain and its private key.",
            Self::FileWithoutKey => "Choose the certificate together with its private key.",
        })
    }
}

impl std::error::Error for IdentityError {}

/// The proxy the operating system names for one address.
#[cfg_attr(test, derive(Debug))]
#[derive(Clone, PartialEq, Eq)]
pub struct SystemHomeProxy {
    pub url: String,
    pub authorization: Option<String>,
}

#[cfg(any(target_os = "ios", target_os = "macos"))]
pub use apple_proxy::resolve as resolve_system_home_proxy;

pub struct ManagedHomeProxy<'a> {
    pub url: &'a str,
    pub authorization: Option<&'a str>,
}

#[derive(PartialEq, Eq)]
struct ManagedBinding {
    origin: Uri,
    reference: String,
    chain: Vec<Vec<u8>>,
    proxy: Option<HomeHttpsProxy>,
}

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

/// How a person recognizes one of their identities. The reference names it and grants nothing.
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeIdentity {
    pub reference: String,
    pub label: String,
    pub issuer: Option<String>,
    #[serde(rename = "expiresAt")]
    pub expires_at_ms: u64,
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
impl HomeIdentity {
    /// An identity to offer: `None` when its certificate is for another purpose, such as signing code.
    fn offer(reference: String, leaf: &[u8]) -> Option<Self> {
        let (_, certificate) = x509_parser::parse_x509_certificate(leaf).ok()?;
        let usage = certificate.extended_key_usage().ok()?;
        if usage.is_some_and(|usage| !usage.value.any && !usage.value.client_auth) {
            return None;
        }
        Self::describe(reference, leaf)
    }

    fn describe(reference: String, leaf: &[u8]) -> Option<Self> {
        let (_, certificate) = x509_parser::parse_x509_certificate(leaf).ok()?;
        Some(Self {
            reference,
            label: readable_name(certificate.subject()).unwrap_or_default(),
            issuer: readable_name(certificate.issuer()),
            expires_at_ms: u64::try_from(certificate.validity().not_after.timestamp()).ok()?.checked_mul(1_000)?,
        })
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
fn readable_name(name: &x509_parser::x509::X509Name<'_>) -> Option<String> {
    let common = name.iter_common_name().next().and_then(|value| value.as_str().ok()).map(str::to_owned);
    common.or_else(|| Some(name.to_string())).filter(|value| !value.trim().is_empty())
}

/// The signed-in person's own identities, expired ones included, without asking for access to any key.
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub fn list_home_identities() -> Result<Vec<HomeIdentity>, IdentityError> {
    list_identities()
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub fn inspect_managed_home_identity(reference: &str) -> Result<HomeIdentity, IdentityError> {
    inspect_managed_home_identity_and_chain(reference).map(|(identity, _)| identity)
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub fn inspect_managed_home_identity_and_chain(reference: &str) -> Result<(HomeIdentity, Vec<Vec<u8>>), IdentityError> {
    let identity = acquire_identity(reference)?;
    if binding_expired(identity.expires_at_ms) {
        return Err(IdentityError::Expired);
    }
    let leaf = identity.chain.first().ok_or(IdentityError::Unavailable)?;
    let display = HomeIdentity::describe(reference.to_owned(), leaf).ok_or(IdentityError::Unavailable)?;
    Ok((display, identity.chain))
}

/// True when at least one of these forwarders is live and all live forwarders use the chain.
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub fn managed_home_https_uses_chain<'a>(handles: impl Iterator<Item = &'a str>, chain: &[Vec<u8>]) -> bool {
    let Ok(active) = forwarders().lock() else { return false; };
    let mut live = handles
        .filter_map(|handle| active.get(&handle.parse::<u64>().ok()?))
        .filter(|forwarder| !forwarder.job.is_finished() && !binding_expired(forwarder.metadata.expires_at_ms));
    let matches = |forwarder: &Forwarder| forwarder.managed.as_ref().is_some_and(|binding| binding.chain == chain);
    live.next().is_some_and(matches) && live.all(matches)
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub fn prepare_managed_home_https(
    origin: &str,
    reference: &str,
    proxy: Option<ManagedHomeProxy<'_>>,
    previous_handle: Option<&str>,
) -> Result<ForwarderMetadata, IdentityError> {
    let origin = origin.parse::<Uri>().map_err(|_| IdentityError::Unavailable)?;
    if origin.scheme_str() != Some("https")
        || origin.authority().is_none_or(|authority| authority.as_str().contains('@'))
        || origin.path_and_query().is_some_and(|path| path.as_str() != "/")
    {
        return Err(IdentityError::Unavailable);
    }
    let proxy = proxy.map(resolve_proxy).transpose()?;
    let mut identity = acquire_identity(reference)?;
    if binding_expired(identity.expires_at_ms) {
        return Err(IdentityError::Expired);
    }
    let binding = ManagedBinding {
        origin: origin.clone(),
        reference: reference.to_owned(),
        chain: identity.chain.clone(),
        proxy,
    };
    if let Some(handle) = previous_handle.and_then(|value| value.parse::<u64>().ok()) {
        let active = forwarders().lock().map_err(|_| IdentityError::Unavailable)?;
        if let Some(forwarder) = active.get(&handle) {
            if !forwarder.job.is_finished()
                && !binding_expired(forwarder.metadata.expires_at_ms)
                && forwarder.managed.as_ref() == Some(&binding)
            {
                return Ok(forwarder.metadata.clone());
            }
        }
    }
    let expected_leaf = identity.chain.first().cloned().ok_or(IdentityError::Unavailable)?;
    let reference = reference.to_owned();
    identity.sign = Arc::new(move |scheme, transcript: &[u8]| {
        let current = acquire_identity(&reference).ok()?;
        if binding_expired(current.expires_at_ms) || current.chain.first() != Some(&expected_leaf) {
            return None;
        }
        (current.sign)(scheme, transcript)
    });
    let proxy = binding.proxy.clone();
    start_binding(origin, identity, Arc::new(move |_| Ok(proxy.clone())), Arc::new(|_| {}), Some(binding))
        .map_err(|code| match code {
            "client_certificate_expired" => IdentityError::Expired,
            _ => IdentityError::Unavailable,
        })
}

#[cfg(any(target_os = "ios", target_os = "linux", target_os = "macos", target_os = "windows"))]
fn resolve_proxy(proxy: ManagedHomeProxy<'_>) -> Result<HomeHttpsProxy, IdentityError> {
    let url = proxy.url.parse::<Uri>().map_err(|_| IdentityError::ProxyRequired)?;
    if !matches!(url.scheme_str(), Some("http" | "https"))
        || url.authority().is_none_or(|authority| authority.as_str().contains('@'))
        || url.path_and_query().is_some_and(|path| path.as_str() != "/")
    {
        return Err(IdentityError::ProxyRequired);
    }
    let authorization = proxy.authorization.map(|value| {
        let mut header = HeaderValue::from_str(value).map_err(|_| IdentityError::ProxyRequired)?;
        header.set_sensitive(true);
        Ok(header)
    }).transpose()?;
    Ok(HomeHttpsProxy { url, authorization })
}

#[cfg(target_os = "macos")]
use macos::{acquire as acquire_identity, identities as list_identities};
#[cfg(target_os = "windows")]
use windows::{acquire as acquire_identity, identities as list_identities};
#[cfg(target_os = "linux")]
use linux::{acquire as acquire_identity, identities as list_identities};
#[cfg(target_os = "linux")]
pub use linux::files_reference;

#[cfg(target_os = "ios")]
pub(crate) fn start(
    origin: &str,
    chain: Vec<Vec<u8>>,
    schemes: &[u16],
    expires_at_ms: u64,
    sign: Arc<SignWithPlatform>,
    on_close: Arc<OnClose>,
) -> Result<ForwarderMetadata, &'static str> {
    start_binding(
        origin.parse::<Uri>().map_err(|_| "client_certificate_unavailable")?,
        PlatformIdentity { chain, schemes: schemes.to_vec(), expires_at_ms, sign },
        Arc::new(|address| {
            let proxy = resolve_system_home_proxy(&address.to_string()).map_err(|_| ())?;
            proxy.map(|proxy| resolve_proxy(ManagedHomeProxy {
                url: &proxy.url,
                authorization: proxy.authorization.as_deref(),
            })).transpose().map_err(|_| ())
        }),
        on_close,
        None,
    )
}

fn start_binding(
    origin: Uri,
    identity: PlatformIdentity,
    resolve_proxy: Arc<ResolveHomeHttpsProxy>,
    on_close: Arc<OnClose>,
    managed: Option<ManagedBinding>,
) -> Result<ForwarderMetadata, &'static str> {
    let PlatformIdentity { chain, schemes, expires_at_ms, sign } = identity;
    if binding_expired(expires_at_ms) { return Err("client_certificate_expired"); }
    let chain = chain.into_iter().map(CertificateDer::from).collect();
    // Hardware and user-presence signing may block. Do not occupy Iroh's worker
    // or the Home HTTPS event loop while Keychain or the JVM performs the call.
    let sign_on_worker = Arc::new(move |scheme, transcript: &[u8]| {
        tokio::task::block_in_place(|| sign(scheme, transcript))
    });
    let config = client_config(chain, &schemes, sign_on_worker)
        .map_err(|_| "client_certificate_unavailable")?;

    let mut random = [0u8; 32];
    getrandom::fill(&mut random).map_err(|_| "client_certificate_unavailable")?;
    let capability = URL_SAFE_NO_PAD.encode(random);
    let mut admission = HeaderValue::from_str(&capability).map_err(|_| "client_certificate_unavailable")?;
    admission.set_sensitive(true);
    let admit_upstream = Arc::new(move |_: &Uri| {
        if binding_expired(expires_at_ms) { return Err("client_certificate_expired"); }
        Ok(())
    });
    let listener = runtime().block_on(HomeHttpsForwarder::bind(origin, admission, config, admit_upstream, resolve_proxy))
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
    let metadata = ForwarderMetadata { handle: handle.to_string(), port, capability, expires_at_ms };
    active.insert(handle, Forwarder { metadata: metadata.clone(), managed, upstream_pool, stop, admission_closed, job });
    Ok(metadata)
}

pub fn is_listening(handle: &str) -> bool {
    let Ok(handle) = handle.parse::<u64>() else { return false; };
    let Ok(active) = forwarders().lock() else { return false; };
    active.get(&handle).is_some_and(|listener| !listener.job.is_finished() && !binding_expired(listener.metadata.expires_at_ms))
}

pub fn retire_idle_connections(handle: &str) -> bool {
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

pub fn stop(handle: &str) -> Result<(), &'static str> {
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

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
mod node_operations {
    use super::*;
    use serde_json::{json, Value};
    use std::os::raw::c_char;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct PrepareRequest {
        origin: String,
        reference: String,
        proxy: Option<ProxyRequest>,
        previous_handle: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct ProxyRequest {
        url: String,
        authorization: Option<String>,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct HandleRequest {
        handle: String,
    }

    fn identity_error(error: IdentityError) -> Value {
        crate::error_response(error.code(), error.to_string())
    }

    #[no_mangle]
    pub extern "C" fn happier_iroh_native_prepare_managed_home_https_json(request: *const c_char) -> *mut c_char {
        crate::response(|| {
            let request = match crate::parse_json::<PrepareRequest>(request) {
                Ok(request) => request,
                Err(_) => return identity_error(IdentityError::Unavailable),
            };
            let proxy = request.proxy.as_ref().map(|value| ManagedHomeProxy {
                url: &value.url,
                authorization: value.authorization.as_deref(),
            });
            match prepare_managed_home_https(&request.origin, &request.reference, proxy, request.previous_handle.as_deref()) {
                Ok(forwarder) => json!({"ok": true, "result": forwarder}),
                Err(error) => identity_error(error),
            }
        })
    }

    #[no_mangle]
    pub extern "C" fn happier_iroh_native_stop_managed_home_https_json(request: *const c_char) -> *mut c_char {
        crate::response(|| {
            let request = match crate::parse_json::<HandleRequest>(request) {
                Ok(request) => request,
                Err(_) => return identity_error(IdentityError::Unavailable),
            };
            if stop(&request.handle).is_ok() {
                json!({"ok": true, "result": null})
            } else {
                identity_error(IdentityError::Unavailable)
            }
        })
    }
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "windows"))]
pub use node_operations::{
    happier_iroh_native_prepare_managed_home_https_json,
    happier_iroh_native_stop_managed_home_https_json,
};
