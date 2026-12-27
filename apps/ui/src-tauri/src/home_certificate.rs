//! A renderer can use only a lease admitted for its webview: by the installed policy, or by the
//! person's own choice for that exact address.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use happier_iroh_native::home_https::{self as native, ForwarderMetadata, HomeIdentity, IdentityError};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Webview};
use url::Url;

mod bindings;
mod proxy;

use bindings::{Bindings, Commit};

pub(crate) const ADMISSION_HEADER: &str = "x-happier-home-client-certificate-admission";
pub(crate) const UNAVAILABLE: &str = "client_certificate_unavailable";

/// The scope of a connection made with the organization's certificate for a Home.
const ORGANIZATION_SCOPE: &str = "home";

/// The address whose saved choice changed, for every window that shows it.
const CHANGED_EVENT: &str = "desktopHomeCertificate://changed";
/// A connection another window was using ended with the choice behind it.
const CLOSED_EVENT: &str = "desktopHomeCertificate://closed";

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
    /// What admitted it: the policy's `home` or `accountService`, or the id of a person's choice.
    scope: String,
    address: Url,
    reference: String,
    proxy: Option<native::SystemHomeProxy>,
}

#[derive(Clone, Default)]
pub(crate) struct HomeCertificates {
    leases: Arc<Mutex<HashMap<String, Lease>>>,
    bindings: Arc<Mutex<Bindings>>,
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

fn exact_origin(origin: &Url) -> Result<String, &'static str> {
    let exact = origin.origin().ascii_serialization();
    if origin.scheme() != "https" || exact != origin.as_str().trim_end_matches('/') {
        return Err(UNAVAILABLE);
    }
    Ok(exact)
}

fn prepare(
    origin: &Url,
    address: &Url,
    reference: &str,
    previous: Option<&str>,
) -> Result<(ForwarderMetadata, Option<native::SystemHomeProxy>), IdentityError> {
    if !exact_https_origin(address, origin) {
        return Err(IdentityError::Unavailable);
    }
    let exact = exact_origin(origin).map_err(|_| IdentityError::Unavailable)?;
    let proxy = proxy::resolve(address)?;
    let metadata = native::prepare_managed_home_https(
        &exact,
        reference,
        proxy.as_ref().map(proxy::as_native),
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

    pub(crate) fn restore<R: Runtime>(&self, app: &AppHandle<R>) {
        let folder = app.path().app_local_data_dir();
        if let Ok(mut bindings) = self.bindings.lock() {
            *bindings = Bindings::load(folder.as_deref().ok());
        }
    }

    fn bindings(&self) -> Result<std::sync::MutexGuard<'_, Bindings>, &'static str> {
        self.bindings.lock().map_err(|_| UNAVAILABLE)
    }

    /// Registers a connection that was just opened, unless what it was opened with ended meanwhile.
    fn admit(&self, lease: Lease, chosen: bool, window_is_open: impl FnOnce() -> bool) -> Result<(), &'static str> {
        let exact = exact_origin(&lease.origin)?;
        let mut leases = self.leases.lock().map_err(|_| UNAVAILABLE)?;
        // A change is saved before it ends connections: either it finds this one, or this finds the change.
        let current = !chosen
            || self.bindings()?.reference(&exact, &lease.scope).as_deref() == Some(lease.reference.as_str());
        if !current || !window_is_open() {
            return Err(UNAVAILABLE);
        }
        leases.insert(lease.metadata.handle.clone(), lease);
        Ok(())
    }

    /// Takes every connection made with one choice, or with the organization's certificate.
    fn take(&self, origin: &Url, scope: &str) -> Vec<Lease> {
        self.leases.lock().map_or_else(|_| Vec::new(), |mut leases| {
            let handles: Vec<_> = leases
                .iter()
                .filter(|(_, lease)| &lease.origin == origin && lease.scope == scope)
                .map(|(handle, _)| handle.clone())
                .collect();
            handles.iter().filter_map(|handle| leases.remove(handle)).collect()
        })
    }

    /// A replacement returns the scope to retire. Reconfirmation keeps the saved scope and its connections.
    fn save_choice(&self, origin: &Url, attempt: &str, chain: &[Vec<u8>]) -> Result<Option<String>, &'static str> {
        let exact = exact_origin(origin)?;
        let leases = self.leases.lock().map_err(|_| UNAVAILABLE)?;
        let result = self.bindings()?.commit(&exact, attempt, |saved| {
            let handles = leases.values()
                .filter(|lease| &lease.origin == origin && lease.scope == saved.id)
                .map(|lease| lease.metadata.handle.as_str());
            native::managed_home_https_uses_chain(handles, chain)
        }).map_err(save_failed)?;
        Ok(match result {
            Commit::Unchanged => None,
            Commit::Replaced(previous) => Some(previous.map_or_else(|| ORGANIZATION_SCOPE.to_owned(), |binding| binding.id)),
        })
    }

    /// Ends every connection made with what no longer counts and tells the windows using it.
    fn retire<R: Runtime>(&self, caller: &Webview<R>, origin: &Url, scope: &str) {
        for lease in self.take(origin, scope) {
            stop(&lease.metadata.handle);
            // The calling window learns the same from the command's answer.
            if lease.webview != caller.label() {
                let _ = caller.emit_to(&lease.webview, CLOSED_EVENT, &lease.metadata.handle);
            }
        }
        let _ = caller.emit(CHANGED_EVENT, origin.origin().ascii_serialization());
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
    scope: String,
    address: Option<Url>,
    reference: Option<String>,
) -> Result<EndpointMetadata, &'static str> {
    // Only the bundled app webviews have this capability. Their shared policy owner supplies
    // the already validated selector; the host checks its destination and holds the native grant.
    // Without a selector the scope names the person's own choice, which the host resolves itself.
    let (address, reference, chosen) = match (address, reference) {
        (Some(address), Some(reference)) => (address, reference, false),
        _ => {
            let saved = certificates.bindings()?.reference(&exact_origin(&origin)?, &scope);
            (origin.clone(), saved.ok_or(UNAVAILABLE)?, true)
        }
    };
    let (metadata, proxy, origin, address, reference) =
        tauri::async_runtime::spawn_blocking(move || {
            let (metadata, proxy) = prepare(&origin, &address, &reference, None)?;
            Ok::<_, IdentityError>((metadata, proxy, origin, address, reference))
        })
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(IdentityError::code)?;
    let endpoint = EndpointMetadata {
        handle: metadata.handle.clone(),
        port: metadata.port,
        host: true,
    };
    let lease = Lease {
        metadata,
        window: webview.window().label().to_owned(),
        webview: webview.label().to_owned(),
        origin,
        scope,
        address,
        reference,
        proxy,
    };
    let window_is_open = || webview.app_handle().get_webview_window(webview.label()).is_some();
    if let Err(refused) = certificates.admit(lease, chosen, window_is_open) {
        tauri::async_runtime::spawn_blocking(move || stop(&endpoint.handle));
        return Err(refused);
    }
    Ok(endpoint)
}

#[tauri::command]
pub(crate) async fn desktop_home_certificate_read(
    reference: String,
) -> Result<DisplayMetadata, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        native::inspect_managed_home_identity(&reference)
            .map(|identity| DisplayMetadata { expires_at: identity.expires_at_ms })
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
    scope: String,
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

/// What the person can pick from: their identities on this system, and whether files can be chosen instead.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IdentityChoices {
    identities: Vec<HomeIdentity>,
    files: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChosenIdentity {
    label: String,
    issuer: Option<String>,
    expires_at: u64,
    status: &'static str,
}

impl ChosenIdentity {
    fn new(identity: HomeIdentity, status: &'static str) -> Self {
        let HomeIdentity { label, issuer, expires_at_ms, .. } = identity;
        Self { label, issuer, expires_at: expires_at_ms, status }
    }
}

async fn inspect(reference: String) -> Result<HomeIdentity, &'static str> {
    tauri::async_runtime::spawn_blocking(move || native::inspect_managed_home_identity(&reference))
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(IdentityError::code)
}

#[tauri::command]
pub(crate) async fn desktop_home_certificate_identities() -> Result<IdentityChoices, &'static str> {
    let identities = tauri::async_runtime::spawn_blocking(native::list_home_identities)
        .await
        .map_err(|_| UNAVAILABLE)?
        .map_err(IdentityError::code)?;
    Ok(IdentityChoices {
        identities,
        // macOS and Windows have a store every certificate can be added to. Linux has no such place.
        files: cfg!(target_os = "linux"),
    })
}

/// Tries one identity for one address. Without a reference the person picks files; `None` means they didn't.
#[tauri::command]
pub(crate) async fn desktop_home_certificate_choose<R: Runtime>(
    app: AppHandle<R>,
    certificates: State<'_, HomeCertificates>,
    origin: Url,
    attempt: String,
    reference: Option<String>,
    files_title: String,
) -> Result<Option<ChosenIdentity>, &'static str> {
    let origin = exact_origin(&origin)?;
    let reference = match reference {
        Some(reference) => reference,
        None => match pick_files(&app, files_title).await? {
            Some(reference) => reference,
            None => return Ok(None),
        },
    };
    let identity = inspect(reference).await?;
    certificates.bindings()?.stage(&origin, &attempt, identity.clone());
    Ok(Some(ChosenIdentity::new(identity, "available")))
}

#[cfg(target_os = "linux")]
async fn pick_files<R: Runtime>(app: &AppHandle<R>, title: String) -> Result<Option<String>, &'static str> {
    use tauri_plugin_dialog::DialogExt;

    let (picked, selection) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title(title)
        .add_filter("PEM (.pem, .crt, .cer, .key)", &["pem", "crt", "cer", "key"])
        .add_filter("*", &["*"])
        .pick_files(move |files| {
            let _ = picked.send(files);
        });
    let Some(files) = selection.await.map_err(|_| UNAVAILABLE)? else {
        return Ok(None);
    };
    let paths: Vec<_> = files.into_iter().map(|file| file.into_path()).collect::<Result<_, _>>().map_err(|_| UNAVAILABLE)?;
    native::files_reference(&paths).map(Some).ok_or(UNAVAILABLE)
}

#[cfg(not(target_os = "linux"))]
async fn pick_files<R: Runtime>(_app: &AppHandle<R>, _title: String) -> Result<Option<String>, &'static str> {
    Err(IdentityError::Unsupported.code())
}

#[tauri::command]
pub(crate) async fn desktop_home_certificate_cancel(
    certificates: State<'_, HomeCertificates>,
    origin: Url,
    attempt: String,
) -> Result<(), &'static str> {
    certificates.bindings()?.cancel(&exact_origin(&origin)?, &attempt);
    Ok(())
}

/// The id to connect with: the saved choice's, or the attempt's while it is being tried.
#[tauri::command]
pub(crate) async fn desktop_home_certificate_binding_id(
    certificates: State<'_, HomeCertificates>,
    origin: Url,
    attempt: Option<String>,
) -> Result<Option<String>, &'static str> {
    let binding = certificates.bindings()?.find(&exact_origin(&origin)?, attempt.as_deref());
    Ok(binding.map(|binding| binding.id))
}

#[tauri::command]
pub(crate) async fn desktop_home_certificate_saved(
    certificates: State<'_, HomeCertificates>,
    origin: Url,
) -> Result<Option<ChosenIdentity>, &'static str> {
    let Some(saved) = certificates.bindings()?.find(&exact_origin(&origin)?, None) else {
        return Ok(None);
    };
    Ok(Some(match inspect(saved.identity.reference.clone()).await {
        Ok(current) => ChosenIdentity::new(current, "available"),
        Err(code) if code == IdentityError::Expired.code() => ChosenIdentity::new(saved.identity, "expired"),
        Err(_) => ChosenIdentity::new(saved.identity, "unavailable"),
    }))
}

#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub(crate) enum SavedChoice {
    Unchanged { status: &'static str },
    Committed { binding: ChosenIdentity, previous_binding_id: String },
}

/// Saves a tried choice after the App has confirmed the Home with it.
#[tauri::command]
pub(crate) async fn desktop_home_certificate_commit<R: Runtime>(
    webview: Webview<R>,
    certificates: State<'_, HomeCertificates>,
    origin: Url,
    attempt: String,
) -> Result<SavedChoice, &'static str> {
    let exact = exact_origin(&origin)?;
    let trial = certificates.bindings()?.find(&exact, Some(&attempt)).ok_or(UNAVAILABLE)?;
    let (identity, chain) = tauri::async_runtime::spawn_blocking(move || {
        native::inspect_managed_home_identity_and_chain(&trial.identity.reference)
    }).await.map_err(|_| UNAVAILABLE)?.map_err(IdentityError::code)?;
    let Some(previous_binding_id) = certificates.save_choice(&origin, &attempt, &chain)? else {
        return Ok(SavedChoice::Unchanged { status: "unchanged" });
    };
    retire(webview, &certificates, origin, previous_binding_id.clone()).await?;
    Ok(SavedChoice::Committed { binding: ChosenIdentity::new(identity, "available"), previous_binding_id })
}

/// Forgets the choice. The certificate itself stays where the person keeps it.
#[tauri::command]
pub(crate) async fn desktop_home_certificate_remove<R: Runtime>(
    webview: Webview<R>,
    certificates: State<'_, HomeCertificates>,
    origin: Url,
) -> Result<Option<String>, &'static str> {
    let previous = certificates.bindings()?.remove(&exact_origin(&origin)?).map_err(save_failed)?;
    let Some(previous) = previous.map(|binding| binding.id) else {
        return Ok(None);
    };
    retire(webview, &certificates, origin, previous.clone()).await?;
    Ok(Some(previous))
}

fn save_failed(error: std::io::Error) -> &'static str {
    log::warn!("Could not save the Home certificate choice: {error}");
    UNAVAILABLE
}

async fn retire<R: Runtime>(
    webview: Webview<R>,
    certificates: &HomeCertificates,
    origin: Url,
    scope: String,
) -> Result<(), &'static str> {
    let certificates = certificates.clone();
    tauri::async_runtime::spawn_blocking(move || certificates.retire(&webview, &origin, &scope))
        .await
        .map_err(|_| UNAVAILABLE)
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "https://home.example.test:8443";

    fn choose(certificates: &HomeCertificates, attempt: &str, reference: &str) -> String {
        let identity =
            HomeIdentity { reference: reference.to_owned(), label: String::new(), issuer: None, expires_at_ms: 1 };
        certificates.bindings().unwrap().stage(HOME, attempt, identity);
        certificates.save_choice(&Url::parse(HOME).unwrap(), attempt, &[]).unwrap().unwrap()
    }

    fn opened(handle: &str, scope: &str, reference: &str) -> Lease {
        let origin = Url::parse(HOME).unwrap();
        Lease {
            metadata: ForwarderMetadata {
                handle: handle.to_owned(),
                port: 1,
                capability: String::new(),
                expires_at_ms: 1,
            },
            window: "main".to_owned(),
            webview: "main".to_owned(),
            address: origin.clone(),
            origin,
            scope: scope.to_owned(),
            reference: reference.to_owned(),
            proxy: None,
        }
    }

    fn handles(leases: Vec<Lease>) -> Vec<String> {
        leases.into_iter().map(|lease| lease.metadata.handle).collect()
    }

    #[test]
    fn a_connection_that_was_opening_does_not_outlive_its_choice() {
        let folder = tempfile::tempdir().unwrap();
        let certificates = HomeCertificates::default();
        *certificates.bindings().unwrap() = Bindings::load(Some(folder.path()));
        choose(&certificates, "first", "ana");
        assert_eq!(certificates.admit(opened("current", "first", "ana"), true, || true), Ok(()));
        assert_eq!(certificates.admit(opened("closed", "first", "ana"), true, || false), Err(UNAVAILABLE));

        assert_eq!(choose(&certificates, "second", "ben"), "first");
        assert_eq!(certificates.admit(opened("replaced", "first", "ana"), true, || true), Err(UNAVAILABLE));
        certificates.bindings().unwrap().remove(HOME).unwrap();
        assert_eq!(certificates.admit(opened("removed", "second", "ben"), true, || true), Err(UNAVAILABLE));
        assert_eq!(certificates.leases.lock().unwrap().keys().collect::<Vec<_>>(), ["current"]);
    }

    #[test]
    fn a_first_choice_ends_the_connection_made_with_the_organizations_certificate() {
        let folder = tempfile::tempdir().unwrap();
        let certificates = HomeCertificates::default();
        *certificates.bindings().unwrap() = Bindings::load(Some(folder.path()));
        certificates.admit(opened("organization", "home", "grant"), false, || true).unwrap();
        certificates.admit(opened("service", "accountService", "grant"), false, || true).unwrap();

        let replaced = choose(&certificates, "first", "ana");
        assert_eq!(handles(certificates.take(&Url::parse(HOME).unwrap(), &replaced)), ["organization"]);
    }
}
