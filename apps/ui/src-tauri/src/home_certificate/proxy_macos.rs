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
use happier_iroh_native::home_https::IdentityError;
use url::Url;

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

fn first_route(proxies: &ProxyList, target: Option<&CFURL>) -> Result<String, IdentityError> {
    let entry = proxies.get(0).ok_or(IdentityError::ProxyRequired)?;
    let kind = entry_value::<CFString>(&entry, unsafe { kCFProxyTypeKey })
        .ok_or(IdentityError::ProxyRequired)?;
    let is = |expected| kind == unsafe { CFString::wrap_under_get_rule(expected) };
    if is(unsafe { kCFProxyTypeNone }) {
        return Ok(String::from("direct://"));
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
    let mut proxy = Url::parse("http://localhost/").map_err(|_| IdentityError::ProxyRequired)?;
    proxy
        .set_host(Some(&host))
        .map_err(|_| IdentityError::ProxyRequired)?;
    proxy
        .set_port(Some(port))
        .map_err(|_| IdentityError::ProxyRequired)?;
    if let Some(username) = entry_value::<CFString>(&entry, unsafe { kCFProxyUsernameKey }) {
        proxy
            .set_username(&username.to_string())
            .map_err(|_| IdentityError::ProxyRequired)?;
    }
    if let Some(password) = entry_value::<CFString>(&entry, unsafe { kCFProxyPasswordKey }) {
        proxy
            .set_password(Some(&password.to_string()))
            .map_err(|_| IdentityError::ProxyRequired)?;
    }
    Ok(proxy.into())
}

pub(super) fn resolve_system(target: &Url) -> Result<String, IdentityError> {
    let target = CFString::new(target.as_str());
    let target =
        unsafe { CFURLCreateWithString(ptr::null(), target.as_concrete_TypeRef(), ptr::null()) };
    if target.is_null() {
        return Err(IdentityError::ProxyRequired);
    }
    let target = unsafe { CFURL::wrap_under_create_rule(target) };
    let settings = unsafe { CFNetworkCopySystemProxySettings() };
    if settings.is_null() {
        return Err(IdentityError::ProxyRequired);
    }
    let settings = unsafe { CFDictionary::<CFType, CFType>::wrap_under_create_rule(settings) };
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
