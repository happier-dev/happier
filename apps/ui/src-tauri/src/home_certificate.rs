//! A renderer can use only a lease admitted for its webview by the installed policy.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use happier_iroh_native::home_https::{self as native, ForwarderMetadata, IdentityError};
use serde::{Deserialize, Serialize};
use tauri::{Manager, Runtime, State, Webview};
use url::Url;

mod proxy;

pub(crate) const ADMISSION_HEADER: &str = "x-happier-home-client-certificate-admission";
pub(crate) const UNAVAILABLE: &str = "client_certificate_unavailable";

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Scope {
    Home,
    AccountService,
}

fn exact_https_origin(target: &Url, expected: &Url) -> bool {
    target.scheme() == "https"
        && target.username().is_empty()
        && target.password().is_none()
        && target.fragment().is_none()
        && target.origin() == expected.origin()
}

#[derive(Clone)]
struct Lease {
    metadata: ForwarderMetadata,
    window: String,
    webview: String,
    origin: Url,
    scope: Scope,
    address: Url,
    reference: String,
    proxy: Option<proxy::Proxy>,
}

#[derive(Clone, Default)]
pub(crate) struct HomeCertificates {
    leases: Arc<Mutex<HashMap<String, Lease>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EndpointMetadata {
    handle: String,
    port: u16,
    host: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DisplayMetadata {
    expires_at: u64,
}

pub(crate) struct HomeCertificateDial {
    pub(crate) url: Url,
    pub(crate) capability: String,
}

fn prepare(
    origin: &Url,
    address: &Url,
    reference: &str,
    previous: Option<&str>,
) -> Result<(ForwarderMetadata, Option<proxy::Proxy>), IdentityError> {
    if !exact_https_origin(address, origin)
        || origin.origin().ascii_serialization() != origin.as_str().trim_end_matches('/')
    {
        return Err(IdentityError::Unavailable);
    }
    let proxy = proxy::resolve(address)?;
    let metadata = native::prepare_managed_home_https(
        &origin.origin().ascii_serialization(),
        reference,
        proxy.as_ref().map(proxy::Proxy::as_native),
        previous,
    )?;
    Ok((metadata, proxy))
}

fn stop(handle: &str) {
    if native::stop(handle).is_err() {
        log::warn!("Could not retire a desktop Home certificate endpoint");
    }
}

impl HomeCertificates {
    fn lookup(&self, webview: &str, handle: &str) -> Result<Lease, &'static str> {
        let leases = self.leases.lock().map_err(|_| UNAVAILABLE)?;
        leases
            .get(handle)
            .filter(|lease| lease.webview == webview)
            .cloned()
            .ok_or(UNAVAILABLE)
    }

    pub(crate) async fn dial(
        &self,
        webview: &str,
        handle: &str,
        target: &Url,
    ) -> Result<HomeCertificateDial, &'static str> {
        let lease = self.lookup(webview, handle)?;
        if !exact_https_origin(target, &lease.origin) {
            return Err(UNAVAILABLE);
        }
        let expired = std::time::UNIX_EPOCH.elapsed().map_or(true, |now| {
            now.as_millis() >= u128::from(lease.metadata.expires_at_ms)
        });
        if expired {
            return Err(IdentityError::Expired.code());
        }
        if !native::is_listening(handle) {
            return Err(UNAVAILABLE);
        }
        let checked_target = target.clone();
        let checked_route =
            tauri::async_runtime::spawn_blocking(move || proxy::resolve(&checked_target))
                .await
                .map_err(|_| IdentityError::ProxyRequired.code())?
                .map_err(IdentityError::code)?;
        if checked_route != lease.proxy {
            return Err(IdentityError::ProxyRequired.code());
        }
        // The target contributes only path and query to the already admitted listener.
        let mut url = Url::parse(&format!("http://127.0.0.1:{}", lease.metadata.port))
            .map_err(|_| UNAVAILABLE)?;
        url.set_path(target.path());
        url.set_query(target.query());
        Ok(HomeCertificateDial {
            url,
            capability: lease.metadata.capability,
        })
    }

    pub(crate) fn close_window(&self, window: &str) {
        let Ok(mut leases) = self.leases.lock() else {
            return;
        };
        let handles: Vec<_> = leases
            .values()
            .filter(|lease| lease.window == window)
            .map(|lease| lease.metadata.handle.clone())
            .collect();
        for handle in &handles {
            leases.remove(handle);
        }
        drop(leases);
        for handle in handles {
            tauri::async_runtime::spawn_blocking(move || stop(&handle));
        }
    }
}

#[tauri::command]
pub(crate) async fn desktop_home_certificate_prepare<R: Runtime>(
    webview: Webview<R>,
    certificates: State<'_, HomeCertificates>,
    origin: Url,
    scope: Scope,
    address: Url,
    reference: String,
) -> Result<EndpointMetadata, &'static str> {
    // Only the bundled app webviews have this capability. Their shared policy owner supplies
    // the already validated selector; the host checks its destination and holds the native grant.
    let (metadata, proxy, origin, address, reference) =
        tauri::async_runtime::spawn_blocking(move || {
            let (metadata, proxy) = prepare(&origin, &address, &reference, None)?;
            Ok::<_, IdentityError>((metadata, proxy, origin, address, reference))
        })
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(IdentityError::code)?;
    let mut leases = certificates.leases.lock().map_err(|_| UNAVAILABLE)?;
    if webview
        .app_handle()
        .get_webview_window(webview.label())
        .is_none()
    {
        drop(leases);
        tauri::async_runtime::spawn_blocking(move || stop(&metadata.handle));
        return Err(UNAVAILABLE);
    }
    let endpoint = EndpointMetadata {
        handle: metadata.handle.clone(),
        port: metadata.port,
        host: true,
    };
    leases.insert(
        metadata.handle.clone(),
        Lease {
            metadata,
            window: webview.window().label().to_owned(),
            webview: webview.label().to_owned(),
            origin,
            scope,
            address,
            reference,
            proxy,
        },
    );
    Ok(endpoint)
}

#[tauri::command]
pub(crate) async fn desktop_home_certificate_read(
    reference: String,
) -> Result<DisplayMetadata, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        native::inspect_managed_home_identity(&reference)
            .map(|expires_at| DisplayMetadata { expires_at })
    })
    .await
    .map_err(|_| UNAVAILABLE)?
    .map_err(IdentityError::code)
}

#[tauri::command]
pub(crate) fn desktop_home_certificate_is_listening<R: Runtime>(
    webview: Webview<R>,
    certificates: State<'_, HomeCertificates>,
    origin: Url,
    scope: Scope,
    port: u16,
) -> bool {
    let Ok(leases) = certificates.leases.lock() else {
        return false;
    };
    leases.values().any(|lease| {
        lease.webview == webview.label()
            && lease.origin == origin
            && lease.scope == scope
            && lease.metadata.port == port
            && native::is_listening(&lease.metadata.handle)
    })
}

#[tauri::command]
pub(crate) async fn desktop_home_certificate_release<R: Runtime>(
    webview: Webview<R>,
    certificates: State<'_, HomeCertificates>,
    handle: String,
) -> Result<(), &'static str> {
    if certificates.lookup(webview.label(), &handle).is_err() {
        return Ok(());
    }
    tauri::async_runtime::spawn_blocking({
        let leases = certificates.leases.clone();
        move || {
            native::stop(&handle).map_err(|_| UNAVAILABLE)?;
            leases.lock().map_err(|_| UNAVAILABLE)?.remove(&handle);
            Ok(())
        }
    })
    .await
    .map_err(|_| UNAVAILABLE)?
}

#[tauri::command]
pub(crate) async fn desktop_home_certificate_refresh<R: Runtime>(
    webview: Webview<R>,
    certificates: State<'_, HomeCertificates>,
    handles: Vec<String>,
) -> Result<Vec<String>, &'static str> {
    let owned: Vec<_> = handles
        .iter()
        .filter_map(|handle| certificates.lookup(webview.label(), handle).ok())
        .collect();
    tauri::async_runtime::spawn_blocking(move || {
        let mut retired = Vec::new();
        for lease in owned {
            let handle = &lease.metadata.handle;
            match prepare(
                &lease.origin,
                &lease.address,
                &lease.reference,
                Some(handle),
            ) {
                Ok((metadata, _)) if &metadata.handle == handle => {
                    native::retire_idle_connections(handle);
                    continue;
                }
                Ok((metadata, _)) => {
                    // The supervisor reacquires from the current policy after invalidating the old ID.
                    stop(&metadata.handle);
                }
                Err(_) => {}
            }
            stop(handle);
            retired.push(lease.metadata.handle);
        }
        retired
    })
    .await
    .map_err(|_| UNAVAILABLE)
}
