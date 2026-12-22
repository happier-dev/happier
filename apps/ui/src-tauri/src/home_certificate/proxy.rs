//! The protected transport uses the operating user's destination-specific proxy route.

use base64::Engine;
use happier_iroh_native::home_https::{IdentityError, ManagedHomeProxy};
use percent_encoding::percent_decode_str;
use url::Url;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Proxy {
    url: String,
    authorization: Option<String>,
}

impl Proxy {
    pub(super) fn as_native(&self) -> ManagedHomeProxy<'_> {
        ManagedHomeProxy {
            url: &self.url,
            authorization: self.authorization.as_deref(),
        }
    }
}

fn parse_proxy(route: &str) -> Result<Option<Proxy>, IdentityError> {
    if route == "direct://" {
        return Ok(None);
    }
    let mut url = Url::parse(route).map_err(|_| IdentityError::ProxyRequired)?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host().is_none()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(IdentityError::ProxyRequired);
    }
    let authorization = if !url.username().is_empty() || url.password().is_some() {
        let username = percent_decode_str(url.username())
            .decode_utf8()
            .map_err(|_| IdentityError::ProxyRequired)?;
        let password = percent_decode_str(url.password().unwrap_or_default())
            .decode_utf8()
            .map_err(|_| IdentityError::ProxyRequired)?;
        Some(format!(
            "Basic {}",
            base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"))
        ))
    } else {
        None
    };
    url.set_password(None)
        .map_err(|_| IdentityError::ProxyRequired)?;
    url.set_username("")
        .map_err(|_| IdentityError::ProxyRequired)?;
    Ok(Some(Proxy {
        url: url.into(),
        authorization,
    }))
}

pub(super) fn resolve(target: &Url) -> Result<Option<Proxy>, IdentityError> {
    parse_proxy(&resolve_system(target)?)
}

#[cfg(target_os = "linux")]
fn resolve_system(target: &Url) -> Result<String, IdentityError> {
    use gtk::gio::{prelude::ProxyResolverExt, Cancellable, ProxyResolver};
    // GIO evaluates configured PAC and bypass rules, where supported by the installed resolver.
    let proxies = ProxyResolver::default()
        .lookup(target.as_str(), Cancellable::NONE)
        .map_err(|_| IdentityError::ProxyRequired)?;
    proxies
        .first()
        .map(ToString::to_string)
        .ok_or(IdentityError::ProxyRequired)
}

#[cfg(target_os = "macos")]
#[path = "proxy_macos.rs"]
mod macos;
#[cfg(target_os = "macos")]
use macos::resolve_system;

#[cfg(target_os = "windows")]
#[path = "proxy_windows.rs"]
mod windows;
#[cfg(target_os = "windows")]
use windows::resolve_system;
