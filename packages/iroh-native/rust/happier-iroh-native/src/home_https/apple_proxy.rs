//! The proxy route iOS and macOS name for one address, proxy scripts and exceptions included.

use std::ffi::c_void;
use std::ptr;

use core_foundation::{
    array::{CFArray, CFArrayRef},
    base::{CFType, TCFType},
    dictionary::{CFDictionary, CFDictionaryRef},
    error::CFErrorRef,
    number::CFNumber,
    runloop::{kCFRunLoopDefaultMode, CFRunLoop, CFRunLoopSource, CFRunLoopSourceRef},
    string::{CFString, CFStringRef},
    url::{CFURLCreateWithString, CFURLRef, CFURL},
    ConcreteCFType,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};

use super::{IdentityError, SystemHomeProxy};

#[repr(C)]
struct StreamContext {
    version: isize,
    info: *mut c_void,
    retain: Option<unsafe extern "C" fn(*const c_void) -> *const c_void>,
    release: Option<unsafe extern "C" fn(*const c_void)>,
    copy_description: Option<unsafe extern "C" fn(*const c_void) -> CFStringRef>,
}

#[link(name = "CFNetwork", kind = "framework")]
unsafe extern "C" {
    fn CFNetworkCopySystemProxySettings() -> CFDictionaryRef;
    fn CFNetworkCopyProxiesForURL(target: CFURLRef, settings: CFDictionaryRef) -> CFArrayRef;
    fn CFNetworkCopyProxiesForAutoConfigurationScript(
        script: CFStringRef,
        target: CFURLRef,
        error: *mut CFErrorRef,
    ) -> CFArrayRef;
    fn CFNetworkExecuteProxyAutoConfigurationURL(
        pac: CFURLRef,
        target: CFURLRef,
        callback: unsafe extern "C" fn(*mut c_void, CFArrayRef, CFErrorRef),
        context: *mut StreamContext,
    ) -> CFRunLoopSourceRef;
    static kCFProxyAutoConfigurationURLKey: CFStringRef;
    static kCFProxyAutoConfigurationJavaScriptKey: CFStringRef;
    static kCFProxyHostNameKey: CFStringRef;
    static kCFProxyPasswordKey: CFStringRef;
    static kCFProxyPortNumberKey: CFStringRef;
    static kCFProxyTypeKey: CFStringRef;
    static kCFProxyTypeAutoConfigurationJavaScript: CFStringRef;
    static kCFProxyTypeAutoConfigurationURL: CFStringRef;
    static kCFProxyTypeHTTP: CFStringRef;
    static kCFProxyTypeHTTPS: CFStringRef;
    static kCFProxyTypeNone: CFStringRef;
    static kCFProxyUsernameKey: CFStringRef;
}

type ProxyEntry = CFDictionary<CFString, CFType>;
type ProxyList = CFArray<ProxyEntry>;
type ProxySettings = CFDictionary<CFType, CFType>;

unsafe extern "C" fn resolved(context: *mut c_void, result: CFArrayRef, error: CFErrorRef) {
    // The source is scheduled and invalidated on the same thread that owns the callback context.
    let output = unsafe { &mut *context.cast::<Option<ProxyList>>() };
    if !result.is_null() && error.is_null() {
        *output = Some(unsafe { ProxyList::wrap_under_get_rule(result) });
    }
    CFRunLoop::get_current().stop();
}

fn pac_url(url: CFURL, target: &CFURL) -> Result<ProxyList, IdentityError> {
    let mut result: Option<ProxyList> = None;
    let mut context = StreamContext {
        version: 0,
        info: (&mut result as *mut Option<ProxyList>).cast(),
        retain: None,
        release: None,
        copy_description: None,
    };
    let source = unsafe {
        CFNetworkExecuteProxyAutoConfigurationURL(
            url.as_concrete_TypeRef(),
            target.as_concrete_TypeRef(),
            resolved,
            &mut context,
        )
    };
    if source.is_null() {
        return Err(IdentityError::ProxyRequired);
    }
    let source = unsafe { CFRunLoopSource::wrap_under_create_rule(source) };
    let run_loop = CFRunLoop::get_current();
    let mode = unsafe { kCFRunLoopDefaultMode };
    run_loop.add_source(&source, mode);
    CFRunLoop::run_current();
    run_loop.remove_source(&source, mode);
    unsafe { core_foundation::runloop::CFRunLoopSourceInvalidate(source.as_concrete_TypeRef()) };
    result.ok_or(IdentityError::ProxyRequired)
}

fn entry_value<T: ConcreteCFType>(entry: &ProxyEntry, key: CFStringRef) -> Option<T> {
    let key = unsafe { CFString::wrap_under_get_rule(key) };
    entry.find(&key)?.downcast::<T>()
}

fn first_route(proxies: &ProxyList, target: Option<&CFURL>) -> Result<Option<SystemHomeProxy>, IdentityError> {
    let entry = proxies.get(0).ok_or(IdentityError::ProxyRequired)?;
    let kind = entry_value::<CFString>(&entry, unsafe { kCFProxyTypeKey })
        .ok_or(IdentityError::ProxyRequired)?;
    let is = |expected| kind == unsafe { CFString::wrap_under_get_rule(expected) };
    if is(unsafe { kCFProxyTypeNone }) {
        return Ok(None);
    }
    if is(unsafe { kCFProxyTypeAutoConfigurationURL }) {
        let target = target.ok_or(IdentityError::ProxyRequired)?;
        let pac = entry_value::<CFURL>(&entry, unsafe { kCFProxyAutoConfigurationURLKey })
            .ok_or(IdentityError::ProxyRequired)?;
        return first_route(&pac_url(pac, target)?, None);
    }
    if is(unsafe { kCFProxyTypeAutoConfigurationJavaScript }) {
        let target = target.ok_or(IdentityError::ProxyRequired)?;
        let script =
            entry_value::<CFString>(&entry, unsafe { kCFProxyAutoConfigurationJavaScriptKey })
                .ok_or(IdentityError::ProxyRequired)?;
        let proxies = unsafe {
            CFNetworkCopyProxiesForAutoConfigurationScript(
                script.as_concrete_TypeRef(),
                target.as_concrete_TypeRef(),
                ptr::null_mut(),
            )
        };
        if proxies.is_null() {
            return Err(IdentityError::ProxyRequired);
        }
        return first_route(&unsafe { ProxyList::wrap_under_create_rule(proxies) }, None);
    }
    // Apple's HTTPS type selects an HTTP CONNECT proxy for an HTTPS destination.
    if !is(unsafe { kCFProxyTypeHTTP }) && !is(unsafe { kCFProxyTypeHTTPS }) {
        return Err(IdentityError::ProxyRequired);
    }
    let host = entry_value::<CFString>(&entry, unsafe { kCFProxyHostNameKey })
        .ok_or(IdentityError::ProxyRequired)?
        .to_string();
    let port = entry_value::<CFNumber>(&entry, unsafe { kCFProxyPortNumberKey })
        .and_then(|value| value.to_i32())
        .and_then(|value| u16::try_from(value).ok())
        .ok_or(IdentityError::ProxyRequired)?;
    // A bare IPv6 address needs brackets in a URL.
    let host = if host.contains(':') && !host.starts_with('[') { format!("[{host}]") } else { host };
    let text = |key| entry_value::<CFString>(&entry, key).map(|value| value.to_string());
    let username = text(unsafe { kCFProxyUsernameKey });
    let password = text(unsafe { kCFProxyPasswordKey });
    let authorization = (username.is_some() || password.is_some()).then(|| {
        let login = format!("{}:{}", username.unwrap_or_default(), password.unwrap_or_default());
        format!("Basic {}", STANDARD.encode(login))
    });
    Ok(Some(SystemHomeProxy { url: format!("http://{host}:{port}/"), authorization }))
}

pub fn resolve(target: &str) -> Result<Option<SystemHomeProxy>, IdentityError> {
    let settings = unsafe { CFNetworkCopySystemProxySettings() };
    if settings.is_null() {
        return Err(IdentityError::ProxyRequired);
    }
    route(target, &unsafe { ProxySettings::wrap_under_create_rule(settings) })
}

fn route(target: &str, settings: &ProxySettings) -> Result<Option<SystemHomeProxy>, IdentityError> {
    let target = CFString::new(target);
    let target =
        unsafe { CFURLCreateWithString(ptr::null(), target.as_concrete_TypeRef(), ptr::null()) };
    if target.is_null() {
        return Err(IdentityError::ProxyRequired);
    }
    let target = unsafe { CFURL::wrap_under_create_rule(target) };
    let proxies = unsafe {
        CFNetworkCopyProxiesForURL(target.as_concrete_TypeRef(), settings.as_concrete_TypeRef())
    };
    if proxies.is_null() {
        return Err(IdentityError::ProxyRequired);
    }
    first_route(
        &unsafe { ProxyList::wrap_under_create_rule(proxies) },
        Some(&target),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "https://home.example.test/";

    fn settings(entries: &[(&str, CFType)]) -> ProxySettings {
        let pairs: Vec<_> =
            entries.iter().map(|(key, value)| (CFString::new(key).as_CFType(), value.clone())).collect();
        ProxySettings::from_CFType_pairs(&pairs)
    }

    fn text(value: &str) -> CFType { CFString::new(value).as_CFType() }
    fn number(value: i32) -> CFType { CFNumber::from(value).as_CFType() }

    fn script(route: &str) -> ProxySettings {
        settings(&[
            ("ProxyAutoConfigEnable", number(1)),
            ("ProxyAutoConfigJavaScript", text(&format!(
                "function FindProxyForURL(url, host) {{ return host === 'home.example.test' ? '{route}' : 'DIRECT'; }}"
            ))),
        ])
    }

    fn proxy(url: &str) -> Option<SystemHomeProxy> {
        Some(SystemHomeProxy { url: url.into(), authorization: None })
    }

    #[test]
    fn a_network_without_a_proxy_goes_direct() {
        assert_eq!(route(HOME, &settings(&[])), Ok(None));
    }

    #[test]
    fn a_configured_proxy_is_used() {
        let network = settings(&[
            ("HTTPSEnable", number(1)), ("HTTPSProxy", text("proxy.example.test")), ("HTTPSPort", number(3128)),
        ]);
        assert_eq!(route(HOME, &network), Ok(proxy("http://proxy.example.test:3128/")));
    }

    #[test]
    fn a_proxy_script_decides_for_each_address() {
        let network = script("PROXY proxy.example.test:8080");
        assert_eq!(route(HOME, &network), Ok(proxy("http://proxy.example.test:8080/")));
        assert_eq!(route("https://other.example.test/", &network), Ok(None));
    }

    #[test]
    fn a_kind_of_proxy_we_cannot_use_is_named_and_not_bypassed() {
        assert_eq!(route(HOME, &script("SOCKS proxy.example.test:1080")), Err(IdentityError::ProxyRequired));
    }

    #[test]
    fn many_connections_can_ask_a_networks_script_at_once() {
        use std::io::{Read, Write};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let network = format!("http://{}/proxy.pac", server.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in server.incoming().flatten() {
                std::thread::spawn(move || {
                    let mut stream = stream;
                    let _ = stream.read(&mut [0; 2048]);
                    let script = "function FindProxyForURL(url, host) { return 'PROXY proxy.example.test:8080'; }";
                    let _ = write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/x-ns-proxy-autoconfig\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{script}", script.len());
                });
            }
        });
        let asking: Vec<_> = (0..20).map(|_| {
            let network = network.clone();
            std::thread::spawn(move || (0..5).for_each(|_| {
                let network = settings(&[
                    ("ProxyAutoConfigEnable", number(1)), ("ProxyAutoConfigURLString", text(&network)),
                ]);
                assert_eq!(route(HOME, &network).ok(), Some(proxy("http://proxy.example.test:8080/")));
            }))
        }).collect();
        for thread in asking { thread.join().unwrap(); }
    }
}
