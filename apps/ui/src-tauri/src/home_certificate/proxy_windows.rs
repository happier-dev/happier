use std::ffi::c_void;
use std::ptr;
use std::sync::{mpsc, OnceLock};

use happier_iroh_native::home_https::IdentityError;
use url::Url;
use windows_sys::Win32::{
    Foundation::{GlobalFree, ERROR_IO_PENDING},
    Networking::WinHttp::*,
};

struct InternetHandle(*mut c_void);

impl Drop for InternetHandle {
    fn drop(&mut self) {
        unsafe { WinHttpCloseHandle(self.0) };
    }
}

// WinHTTP permits concurrent resolver handles on one asynchronous session.
unsafe impl Sync for InternetHandle {}
unsafe impl Send for InternetHandle {}

struct CurrentUserConfig(WINHTTP_CURRENT_USER_IE_PROXY_CONFIG);

impl Drop for CurrentUserConfig {
    fn drop(&mut self) {
        for value in [
            self.0.lpszAutoConfigUrl,
            self.0.lpszProxy,
            self.0.lpszProxyBypass,
        ] {
            unsafe { GlobalFree(value.cast()) };
        }
    }
}

struct ProxyResult(WINHTTP_PROXY_RESULT);

impl Drop for ProxyResult {
    fn drop(&mut self) {
        unsafe { WinHttpFreeProxyResult(&mut self.0) };
    }
}

unsafe extern "system" fn resolved(
    _: *mut c_void,
    context: usize,
    status: u32,
    _: *mut c_void,
    _: u32,
) {
    if context == 0 {
        return;
    }
    // WinHTTP delivers a single terminal proxy completion or request error for the context.
    if matches!(
        status,
        WINHTTP_CALLBACK_STATUS_GETPROXYFORURL_COMPLETE | WINHTTP_CALLBACK_STATUS_REQUEST_ERROR
    ) {
        let complete = unsafe { Box::from_raw(context as *mut mpsc::Sender<u32>) };
        let _ = complete.send(status);
    }
}

fn session() -> Result<&'static InternetHandle, IdentityError> {
    static SESSION: OnceLock<Option<InternetHandle>> = OnceLock::new();
    SESSION
        .get_or_init(|| {
            let agent: Vec<_> = "Happier\0".encode_utf16().collect();
            let handle = unsafe {
                WinHttpOpen(
                    agent.as_ptr(),
                    WINHTTP_ACCESS_TYPE_NO_PROXY,
                    ptr::null(),
                    ptr::null(),
                    WINHTTP_FLAG_ASYNC,
                )
            };
            if handle.is_null() {
                return None;
            }
            let handle = InternetHandle(handle);
            let previous = unsafe {
                WinHttpSetStatusCallback(
                    handle.0,
                    Some(resolved),
                    WINHTTP_CALLBACK_STATUS_GETPROXYFORURL_COMPLETE
                        | WINHTTP_CALLBACK_STATUS_REQUEST_ERROR,
                    0,
                )
            };
            // WINHTTP_INVALID_STATUS_CALLBACK is (WINHTTP_STATUS_CALLBACK)(-1).
            if previous.is_some_and(|callback| callback as usize == usize::MAX) {
                return None;
            }
            Some(handle)
        })
        .as_ref()
        .ok_or(IdentityError::ProxyRequired)
}

pub(super) fn resolve_system(target: &Url) -> Result<String, IdentityError> {
    let session = session()?;
    let mut config = CurrentUserConfig(WINHTTP_CURRENT_USER_IE_PROXY_CONFIG::default());
    if unsafe { WinHttpGetIEProxyConfigForCurrentUser(&mut config.0) } == 0 {
        return Err(IdentityError::ProxyRequired);
    }
    let mut options = WINHTTP_AUTOPROXY_OPTIONS {
        dwFlags: WINHTTP_AUTOPROXY_ALLOW_STATIC | WINHTTP_AUTOPROXY_ALLOW_CM,
        ..Default::default()
    };
    if !config.0.lpszAutoConfigUrl.is_null() {
        options.dwFlags |= WINHTTP_AUTOPROXY_CONFIG_URL;
        options.lpszAutoConfigUrl = config.0.lpszAutoConfigUrl;
    }
    if config.0.fAutoDetect != 0 {
        options.dwFlags |= WINHTTP_AUTOPROXY_AUTO_DETECT;
        options.dwAutoDetectFlags = WINHTTP_AUTO_DETECT_TYPE_DHCP | WINHTTP_AUTO_DETECT_TYPE_DNS_A;
    }
    let mut resolver = ptr::null_mut();
    if unsafe { WinHttpCreateProxyResolver(session.0, &mut resolver) } != 0 || resolver.is_null() {
        return Err(IdentityError::ProxyRequired);
    }
    let resolver = InternetHandle(resolver);
    let url: Vec<_> = target.as_str().encode_utf16().chain([0]).collect();
    let (complete, wait) = mpsc::channel::<u32>();
    let context = Box::into_raw(Box::new(complete));
    let status =
        unsafe { WinHttpGetProxyForUrlEx(resolver.0, url.as_ptr(), &options, context as usize) };
    if status != ERROR_IO_PENDING {
        // WinHTTP owns the callback context only after starting an asynchronous resolution.
        unsafe { drop(Box::from_raw(context)) };
        return Err(IdentityError::ProxyRequired);
    }
    if wait.recv().ok() != Some(WINHTTP_CALLBACK_STATUS_GETPROXYFORURL_COMPLETE) {
        return Err(IdentityError::ProxyRequired);
    }
    let mut result = ProxyResult(WINHTTP_PROXY_RESULT::default());
    if unsafe { WinHttpGetProxyResult(resolver.0, &mut result.0) } != 0
        || result.0.cEntries == 0
        || result.0.pEntries.is_null()
    {
        return Err(IdentityError::ProxyRequired);
    }
    let first = unsafe { &*result.0.pEntries };
    if first.fProxy == 0 {
        return Ok(String::from("direct://"));
    }
    if first.pwszProxy.is_null() {
        return Err(IdentityError::ProxyRequired);
    }
    let host = unsafe {
        let mut length = 0;
        while *first.pwszProxy.add(length) != 0 {
            length += 1;
        }
        String::from_utf16(std::slice::from_raw_parts(first.pwszProxy, length))
            .map_err(|_| IdentityError::ProxyRequired)?
    };
    let scheme = match first.ProxyScheme {
        WINHTTP_INTERNET_SCHEME_HTTP => "http",
        WINHTTP_INTERNET_SCHEME_HTTPS => "https",
        _ => return Err(IdentityError::ProxyRequired),
    };
    let mut proxy =
        Url::parse(&format!("{scheme}://localhost/")).map_err(|_| IdentityError::ProxyRequired)?;
    proxy
        .set_host(Some(&host))
        .map_err(|_| IdentityError::ProxyRequired)?;
    if first.ProxyPort != 0 {
        proxy
            .set_port(Some(first.ProxyPort))
            .map_err(|_| IdentityError::ProxyRequired)?;
    }
    Ok(proxy.into())
}
