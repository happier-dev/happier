use std::ffi::{c_char, c_void, CString};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::json;

use crate::{c_request_string, parse_json, response};

type Sign = extern "C" fn(*mut c_void, u16, *const u8, usize, *mut u8, usize) -> usize;
type Direct = extern "C" fn(*const c_char) -> bool;
type Close = extern "C" fn(*mut c_void, *const c_char);
type Release = extern "C" fn(*mut c_void);

struct PlatformSigner {
    // The Swift side retains its thread-safe signer for the entire Rust owner.
    context: usize,
    sign: Sign,
    release: Release,
    signature_capacity: usize,
}

impl Drop for PlatformSigner {
    fn drop(&mut self) { (self.release)(self.context as *mut c_void); }
}

impl PlatformSigner {
    fn sign(&self, scheme: rustls::SignatureScheme, transcript: &[u8]) -> Option<Vec<u8>> {
        let mut signature = vec![0; self.signature_capacity];
        let count = (self.sign)(
            self.context as *mut c_void,
            u16::from(scheme),
            transcript.as_ptr(), transcript.len(),
            signature.as_mut_ptr(), signature.len(),
        );
        if count == 0 || count > signature.len() { return None; }
        signature.truncate(count);
        Some(signature)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct OpenRequest {
    origin: String,
    chain: Vec<String>,
    schemes: Vec<u16>,
    expires_at_ms: u64,
    signature_capacity: usize,
}

#[no_mangle]
pub extern "C" fn happier_home_https_start(
    request: *const c_char,
    context: *mut c_void,
    sign: Sign,
    direct: Direct,
    close: Close,
    release: Release,
) -> *mut c_char {
    let mut signer = PlatformSigner { context: context as usize, sign, release, signature_capacity: 0 };
    response(|| {
        let Ok(request) = parse_json::<OpenRequest>(request) else {
            return json!({"status": "failed", "code": "client_certificate_unavailable"});
        };
        let Ok(chain) = request.chain.iter().map(|der| STANDARD.decode(der)).collect::<Result<Vec<_>, _>>() else {
            return json!({"status": "failed", "code": "client_certificate_unavailable"});
        };
        signer.signature_capacity = request.signature_capacity;
        let route = Arc::new(move |url: &http::Uri| {
            CString::new(url.to_string()).is_ok_and(|url| direct(url.as_ptr()))
        });
        let signer = Arc::new(signer);
        let signing_owner = signer.clone();
        let sign = Arc::new(move |scheme, transcript: &[u8]| signing_owner.sign(scheme, transcript));
        let on_close = Arc::new(move |handle: &str| {
            if let Ok(handle) = CString::new(handle) { close(signer.context as *mut c_void, handle.as_ptr()); }
        });
        match super::start(&request.origin, chain, &request.schemes, request.expires_at_ms, sign, route, on_close) {
            Ok(metadata) => json!(metadata),
            Err(code) => json!({"status": "failed", "code": code}),
        }
    })
}

#[no_mangle]
pub extern "C" fn happier_home_https_stop(handle: *const c_char) -> bool {
    c_request_string(handle).is_ok_and(|handle| super::stop(&handle).is_ok())
}

#[no_mangle]
pub extern "C" fn happier_home_https_is_listening(handle: *const c_char) -> bool {
    c_request_string(handle).is_ok_and(|handle| super::is_listening(&handle))
}

#[no_mangle]
pub extern "C" fn happier_home_https_retire_idle_connections(handle: *const c_char) -> bool {
    c_request_string(handle).is_ok_and(|handle| super::retire_idle_connections(&handle))
}
