//! The desktop HTTP transport: every `http(s)` request the renderer makes on desktop.
//!
//! The renderer's owner is `apps/ui/sources/utils/platform/tauri/transferFetch.ts`; the Electron
//! target implements the same three commands in `apps/desktop/src/main/commands/httpTransport.ts`.
//!
//! One `desktop_http_fetch` invoke performs the request. The renderer sends the request as one raw
//! frame and the host answers with one raw frame, both `[u32 LE head length][head JSON][body bytes]`. A body the server declared small enough is in
//! that frame. A larger or open-ended body is held here and flows through
//! `desktop_http_read_body` into a channel, so streams, downloads and their progress keep working.
//! `desktop_http_cancel` ends a request at any phase. Requests are keyed by the calling webview and
//! a renderer-chosen id, so a cancel can address a request whose invoke has not answered yet.

use std::collections::HashMap;
use std::str::FromStr;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Response};
use tauri::{Runtime, State, Webview};
use tauri_plugin_http::reqwest::{
    self,
    header::{self, HeaderMap, HeaderName, HeaderValue},
    redirect::Policy,
    Method,
};
use tokio::sync::oneshot;

use crate::home_certificate::{HomeCertificates, ADMISSION_HEADER};

mod server_trust;

/// The largest declared body returned inside the fetch frame. Bigger or undeclared bodies stream,
/// so a download keeps incremental delivery and progress, and its consumer keeps its own size
/// bound, instead of the main process buffering the whole body first. API responses at boot are
/// kilobytes, far below this.
const INLINE_BODY_LIMIT: u64 = 1024 * 1024;

/// Statuses that never carry a body (https://fetch.spec.whatwg.org/#null-body-status).
const NULL_BODY_STATUSES: [u16; 5] = [101, 103, 204, 205, 304];

const CANCELLED: &str = "Request cancelled";
const USER_AGENT: &str = concat!("happier-desktop/", env!("CARGO_PKG_VERSION"));

/// Message trailers of the body channel: a data chunk ends with 0, the end of the body is `[1]`.
const CHUNK_MORE: u8 = 0;
const CHUNK_END: u8 = 1;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientConfig {
    method: String,
    url: url::Url,
    #[serde(default)]
    headers: Vec<(String, String)>,
    /// The frame's body bytes, never a JSON field.
    #[serde(skip)]
    data: Option<Vec<u8>>,
    /// `0` is the renderer's `redirect: 'manual'`; anything else follows redirects.
    #[serde(default)]
    max_redirections: Option<usize>,
}

/// The head of a request frame: the renderer's id for the request and what to send.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RequestFrameHead {
    request_id: u64,
    #[serde(flatten)]
    config: ClientConfig,
    #[serde(default)]
    certificate_lease: Option<String>,
}

/// The request frame's bytes. The custom-protocol IPC delivers them raw; its postMessage fallback
/// delivers the same bytes as a JSON array.
fn request_frame_bytes(body: &InvokeBody) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    match body {
        InvokeBody::Raw(bytes) => Ok(std::borrow::Cow::Borrowed(bytes)),
        InvokeBody::Json(value) => Vec::<u8>::deserialize(value)
            .map(std::borrow::Cow::Owned)
            .map_err(|error| format!("desktop_http_fetch expects a request frame: {error}")),
    }
}

/// Decodes `[u32 LE head length][head JSON][body bytes]`; an empty body is no body.
fn decode_request_frame(frame: &[u8]) -> Result<RequestFrameHead, String> {
    let malformed = || "desktop_http_fetch received a malformed request frame".to_owned();
    let head_length = frame.get(..4).and_then(|bytes| <[u8; 4]>::try_from(bytes).ok()).ok_or_else(malformed)?;
    let body_start = 4_usize.checked_add(u32::from_le_bytes(head_length) as usize).ok_or_else(malformed)?;
    let head = frame.get(4..body_start).ok_or_else(malformed)?;
    let mut head: RequestFrameHead = serde_json::from_slice(head).map_err(|error| error.to_string())?;
    let body = &frame[body_start..];
    head.config.data = (!body.is_empty()).then(|| body.to_vec());
    Ok(head)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ResponseHead {
    status: u16,
    status_text: String,
    url: String,
    headers: Vec<(String, String)>,
    /// The body is not in the frame: read it with `desktop_http_read_body`.
    streamed: bool,
}

type RequestKey = (String, u64);

/// A request between its fetch invoke and the end of its body. Dropping `cancel` (by removing the
/// entry) is the cancellation signal for whichever phase is running.
struct InFlight {
    window: String,
    _cancel: oneshot::Sender<()>,
    pending_body: Option<(reqwest::Response, oneshot::Receiver<()>)>,
}

struct Clients {
    follow: reqwest::Client,
    manual: reqwest::Client,
}

/// Managed state: one connection pool and cookie jar for the app, shared by every window.
#[derive(Default)]
pub struct DesktopHttp {
    clients: OnceLock<Result<Clients, String>>,
    certificate_local: OnceLock<Result<reqwest::Client, String>>,
    requests: Mutex<HashMap<RequestKey, InFlight>>,
}

fn build_clients() -> Result<Clients, String> {
    let jar = std::sync::Arc::new(reqwest::cookie::Jar::default());
    let tls = server_trust::client_config().map_err(|error| format!("desktop HTTP client unavailable: {error}"))?;
    let build = |policy: Policy| {
        reqwest::Client::builder()
            .cookie_provider(jar.clone())
            .use_preconfigured_tls(tls.clone())
            .redirect(policy)
            .gzip(true)
            .brotli(true)
            .build()
            .map_err(|error| format!("desktop HTTP client unavailable: {error}"))
    };
    Ok(Clients { follow: build(Policy::default())?, manual: build(Policy::none())? })
}

fn report_request_error(error: reqwest::Error) -> String {
    let error = error.without_url();
    log::warn!("Desktop HTTP request failed: {error:?}");
    server_trust::untrusted_server_code(&error).unwrap_or_else(|| {
        if error.is_connect() {
            "desktop_http_connect_failed".to_owned()
        } else {
            error.to_string()
        }
    })
}

// Forbidden request headers per https://fetch.spec.whatwg.org/#terminology-headers; the host
// owns them, as the browser would.
fn is_forbidden_header(name: &HeaderName) -> bool {
    matches!(
        *name,
        header::ACCEPT_CHARSET
            | header::ACCEPT_ENCODING
            | header::ACCESS_CONTROL_REQUEST_HEADERS
            | header::ACCESS_CONTROL_REQUEST_METHOD
            | header::CONNECTION
            | header::CONTENT_LENGTH
            | header::COOKIE
            | header::DATE
            | header::DNT
            | header::EXPECT
            | header::HOST
            | header::ORIGIN
            | header::REFERER
            | header::SET_COOKIE
            | header::TE
            | header::TRAILER
            | header::TRANSFER_ENCODING
            | header::UPGRADE
            | header::VIA
    ) || {
        let lower = name.as_str();
        lower.starts_with("proxy-") || lower.starts_with("sec-")
    }
}

pub(crate) fn request_headers(
    raw: Vec<(String, String)>,
    method: &Method,
    has_body: bool,
    origin: Option<&str>,
) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    for (name, value) in raw {
        let name = HeaderName::from_str(&name).map_err(|error| error.to_string())?;
        if is_forbidden_header(&name) || name.as_str() == ADMISSION_HEADER {
            continue;
        }
        headers.append(name, HeaderValue::from_str(&value).map_err(|error| error.to_string())?);
    }
    // https://fetch.spec.whatwg.org/#http-network-or-cache-fetch: a bodiless POST/PUT still
    // declares its length, and a Range request asks for identity encoding.
    if !has_body && matches!(*method, Method::POST | Method::PUT) {
        headers.insert(header::CONTENT_LENGTH, HeaderValue::from_static("0"));
    }
    if headers.contains_key(header::RANGE) {
        headers.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("identity"));
    }
    if !headers.contains_key(header::USER_AGENT) {
        headers.insert(header::USER_AGENT, HeaderValue::from_static(USER_AGENT));
    }
    if let Some(origin) = origin {
        headers.insert(header::ORIGIN, HeaderValue::from_str(origin).map_err(|error| error.to_string())?);
    }
    Ok(headers)
}

/// Whether the body travels inside the fetch frame.
fn body_is_inline(method: &Method, status: u16, content_length: Option<u64>) -> bool {
    *method == Method::HEAD
        || NULL_BODY_STATUSES.contains(&status)
        || content_length.is_some_and(|length| length <= INLINE_BODY_LIMIT)
}

fn encode_frame(head: &ResponseHead, body: &[u8]) -> Result<Vec<u8>, String> {
    let head = serde_json::to_vec(head).map_err(|error| error.to_string())?;
    let head_length = u32::try_from(head.len()).map_err(|error| error.to_string())?;
    let mut frame = Vec::with_capacity(4 + head.len() + body.len());
    frame.extend_from_slice(&head_length.to_le_bytes());
    frame.extend_from_slice(&head);
    frame.extend_from_slice(body);
    Ok(frame)
}

fn response_head(response: &reqwest::Response, streamed: bool) -> Result<ResponseHead, String> {
    let status = response.status();
    let headers = response
        .headers()
        .iter()
        .map(|(name, value)| {
            String::from_utf8(value.as_bytes().to_vec())
                .map(|value| (name.as_str().to_owned(), value))
                .map_err(|error| error.to_string())
        })
        .collect::<Result<_, _>>()?;
    Ok(ResponseHead {
        status: status.as_u16(),
        status_text: status.canonical_reason().unwrap_or_default().to_owned(),
        url: response.url().to_string(),
        headers,
        streamed,
    })
}

enum Fetched {
    Inline(Vec<u8>),
    Streamed(Vec<u8>, reqwest::Response),
}

impl DesktopHttp {
    fn clients(&self) -> Result<&Clients, String> {
        self.clients.get_or_init(build_clients).as_ref().map_err(Clone::clone)
    }

    fn certificate_local(&self) -> Result<&reqwest::Client, String> {
        self.certificate_local.get_or_init(|| reqwest::Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .gzip(true)
            .brotli(true)
            .build().map_err(|error| format!("desktop certificate transport unavailable: {error}"))
        ).as_ref().map_err(Clone::clone)
    }

    fn requests(&self) -> std::sync::MutexGuard<'_, HashMap<RequestKey, InFlight>> {
        // A panic while holding the map cannot leave it inconsistent: every update is one insert
        // or remove.
        self.requests.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[cfg(test)]
    pub(crate) async fn fetch(
        &self,
        key: RequestKey,
        origin: Option<&str>,
        config: ClientConfig,
        certificate: Option<(&HomeCertificates, &str)>,
    ) -> Result<Vec<u8>, String> {
        let window = key.0.clone();
        self.fetch_for_window(key, window, origin, config, certificate).await
    }

    pub(crate) async fn fetch_for_window(
        &self,
        key: RequestKey,
        window: String,
        origin: Option<&str>,
        config: ClientConfig,
        certificate: Option<(&HomeCertificates, &str)>,
    ) -> Result<Vec<u8>, String> {
        let ClientConfig { method, url, headers, data, max_redirections } = config;
        if !matches!(url.scheme(), "http" | "https") {
            return Err(format!("desktop HTTP supports http and https only, not {}", url.scheme()));
        }
        let method = Method::from_bytes(method.as_bytes()).map_err(|error| error.to_string())?;
        let mut headers = request_headers(headers, &method, data.is_some(), origin)?;
        let (cancel, mut cancelled) = oneshot::channel();
        self.requests().insert(key.clone(), InFlight { window, _cancel: cancel, pending_body: None });

        let exchange = async {
            let (client, dial_url) = if let Some((certificates, handle)) = certificate {
                let dial = certificates.dial(&key.0, handle, &url).await.map_err(str::to_owned)?;
                let mut capability = HeaderValue::from_str(&dial.capability).map_err(|_| "client_certificate_unavailable")?;
                capability.set_sensitive(true);
                headers.insert(ADMISSION_HEADER, capability);
                (self.certificate_local()?, dial.url)
            } else {
                let clients = self.clients()?;
                (if max_redirections == Some(0) { &clients.manual } else { &clients.follow }, url.clone())
            };
            let mut request = client.request(method.clone(), dial_url).headers(headers);
            if let Some(data) = data { request = request.body(data); }
            let response = request.send().await.map_err(report_request_error)?;
            let streamed = !body_is_inline(&method, response.status().as_u16(), response.content_length());
            let mut head = response_head(&response, streamed)?;
            if certificate.is_some() { head.url = url.into(); }
            if streamed {
                return Ok(Fetched::Streamed(encode_frame(&head, &[])?, response));
            }
            let body = response.bytes().await.map_err(report_request_error)?;
            Ok::<_, String>(Fetched::Inline(encode_frame(&head, &body)?))
        };
        let outcome = tokio::select! {
            outcome = exchange => outcome,
            _ = &mut cancelled => Err(CANCELLED.to_owned()),
        };

        let mut requests = self.requests();
        match outcome {
            Ok(Fetched::Streamed(frame, response)) => match requests.get_mut(&key) {
                Some(entry) => {
                    entry.pending_body = Some((response, cancelled));
                    Ok(frame)
                }
                None => Err(CANCELLED.to_owned()),
            },
            Ok(Fetched::Inline(frame)) => {
                requests.remove(&key);
                Ok(frame)
            }
            Err(error) => {
                requests.remove(&key);
                Err(error)
            }
        }
    }

    /// Streams a held body as `chunk + [0]` messages followed by `[1]`.
    pub(crate) async fn read_body(
        &self,
        key: RequestKey,
        send: impl Fn(Vec<u8>) -> Result<(), String>,
    ) -> Result<(), String> {
        let pending = self.requests().get_mut(&key).and_then(|entry| entry.pending_body.take());
        let Some((mut response, mut cancelled)) = pending else {
            self.requests().remove(&key);
            return Err(format!("desktop_http_read_body: no streamed body for request {}", key.1));
        };
        let streamed = async {
            while let Some(chunk) = response.chunk().await.map_err(report_request_error)? {
                let mut message = Vec::with_capacity(chunk.len() + 1);
                message.extend_from_slice(&chunk);
                message.push(CHUNK_MORE);
                send(message)?;
            }
            send(vec![CHUNK_END])
        };
        let outcome = tokio::select! {
            outcome = streamed => outcome,
            _ = &mut cancelled => Err(CANCELLED.to_owned()),
        };
        self.requests().remove(&key);
        outcome
    }

    /// Ends a request in whichever phase it is; the running invoke rejects with `Request cancelled`.
    pub(crate) fn cancel(&self, key: &RequestKey) {
        self.requests().remove(key);
    }

    /// Ends every in-flight fetch and opened unread body belonging to a destroyed window,
    /// leaving other windows' requests and the shared HTTP client pools untouched.
    pub(crate) fn close_window(&self, window: &str) {
        self.requests().retain(|_, entry| entry.window != window);
    }
}

fn request_key<R: Runtime>(webview: &Webview<R>, request_id: u64) -> RequestKey {
    (webview.label().to_owned(), request_id)
}

/// Resolves the caller webview's ASCII origin from the custom-protocol IPC `Origin` header
/// without blocking a Tokio worker on a synchronous GUI main-thread `webview.url()` round-trip.
/// Falls back to `fallback_url` when the header is absent (e.g. postMessage IPC fallback).
fn resolve_request_origin(
    headers: &tauri::http::HeaderMap,
    fallback_url: impl FnOnce() -> Option<url::Url>,
) -> Option<String> {
    if let Some(raw) = headers.get(tauri::http::header::ORIGIN).and_then(|value| value.to_str().ok()) {
        if let Ok(parsed) = url::Url::parse(raw) {
            return Some(parsed.origin().ascii_serialization());
        }
    }
    fallback_url().map(|url| url.origin().ascii_serialization())
}

#[tauri::command]
pub async fn desktop_http_fetch<R: Runtime>(
    webview: Webview<R>,
    http: State<'_, DesktopHttp>,
    certificates: State<'_, HomeCertificates>,
    request: tauri::ipc::Request<'_>,
) -> Result<Response, String> {
    let RequestFrameHead { request_id, config, certificate_lease } = decode_request_frame(&request_frame_bytes(request.body())?)?;
    // Same Origin the renderer's own document has, as a browser fetch would send.
    let origin = resolve_request_origin(request.headers(), || webview.url().ok());
    let certificate = certificate_lease.as_deref().map(|lease| (certificates.inner(), lease));
    let frame = http
        .fetch_for_window(
            request_key(&webview, request_id),
            webview.window().label().to_owned(),
            origin.as_deref(),
            config,
            certificate,
        )
        .await?;
    Ok(Response::new(frame))
}

#[tauri::command]
pub async fn desktop_http_read_body<R: Runtime>(
    webview: Webview<R>,
    http: State<'_, DesktopHttp>,
    request_id: u64,
    channel: Channel<InvokeResponseBody>,
) -> Result<(), String> {
    http.read_body(request_key(&webview, request_id), |message| {
        channel.send(InvokeResponseBody::Raw(message)).map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub fn desktop_http_cancel<R: Runtime>(webview: Webview<R>, http: State<'_, DesktopHttp>, request_id: u64) {
    http.cancel(&request_key(&webview, request_id));
}

#[cfg(test)]
mod tests {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Mutex;

    use super::*;

    /// A one-connection HTTP/1.1 server that answers with `response` and records the request.
    fn serve_once(response: Vec<u8>) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let url = format!("http://{}/probe", listener.local_addr().expect("addr"));
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut request = Vec::new();
            let mut buffer = [0_u8; 8192];
            // Read the head and any declared body, which can arrive in a later segment.
            loop {
                let read = stream.read(&mut buffer).expect("read");
                request.extend_from_slice(&buffer[..read]);
                let text = String::from_utf8_lossy(&request).to_lowercase();
                let Some(head_end) = text.find("\r\n\r\n") else { if read == 0 { break } else { continue } };
                let declared = text.lines().find_map(|line| line.strip_prefix("content-length:"))
                    .and_then(|value| value.trim().parse::<usize>().ok()).unwrap_or(0);
                if read == 0 || request.len() >= head_end + 4 + declared { break; }
            }
            stream.write_all(&response).expect("write");
            String::from_utf8_lossy(&request).into_owned()
        });
        (url, handle)
    }

    fn config(url: &str) -> ClientConfig {
        ClientConfig {
            method: "GET".into(),
            url: url.parse().expect("url"),
            headers: vec![("x-probe".into(), "1".into()), ("cookie".into(), "dropped=1".into())],
            data: None,
            max_redirections: None,
        }
    }

    fn decode(frame: &[u8]) -> (serde_json::Value, Vec<u8>) {
        let length = u32::from_le_bytes(frame[..4].try_into().expect("length")) as usize;
        (serde_json::from_slice(&frame[4..4 + length]).expect("head"), frame[4 + length..].to_vec())
    }

    fn request_frame(head: serde_json::Value, body: &[u8]) -> Vec<u8> {
        let head = serde_json::to_vec(&head).expect("head");
        let mut frame = (head.len() as u32).to_le_bytes().to_vec();
        frame.extend_from_slice(&head);
        frame.extend_from_slice(body);
        frame
    }

    #[test]
    fn classifies_a_refused_connection_for_the_fetch_bridge() {
        tauri::async_runtime::block_on(async {
            let socket = tokio::net::TcpSocket::new_v4().expect("socket");
            socket.bind("127.0.0.1:0".parse().expect("loopback")).expect("bind without listening");
            let url = format!("http://{}/probe", socket.local_addr().expect("addr"));
            let http = DesktopHttp::default();
            let refusal = http.fetch(("main".into(), 1), None, config(&url), None).await.expect_err("connection refusal");
            assert_eq!(refusal, "desktop_http_connect_failed");
            assert!(http.requests().is_empty(), "a refusal leaves nothing held");
        });
    }

    #[test]
    fn a_request_frame_carries_its_body_bytes_to_the_server() {
        let (url, server) = serve_once(b"HTTP/1.1 204 No Content\r\n\r\n".to_vec());
        let body = [0_u8, 255, 10, 13, 128];
        let frame = request_frame(serde_json::json!({ "requestId": 7, "method": "PUT", "url": url, "headers": [] }), &body);
        let RequestFrameHead { request_id, config, .. } = decode_request_frame(&request_frame_bytes(&InvokeBody::Raw(frame)).expect("raw")).expect("decode");
        assert_eq!(request_id, 7);
        let http = DesktopHttp::default();
        tauri::async_runtime::block_on(http.fetch(("main".into(), request_id), None, config, None)).expect("fetch");
        let request = server.join().expect("server");
        assert!(request.to_lowercase().contains("content-length: 5"));
        assert!(request.ends_with(&*String::from_utf8_lossy(&body)), "the body bytes reach the server unchanged");
    }

    #[test]
    fn request_frames_decode_from_both_ipc_forms_and_refuse_truncation() {
        let frame = request_frame(serde_json::json!({ "requestId": 3, "method": "GET", "url": "https://example.test/", "maxRedirections": 0 }), b"");
        let json = InvokeBody::Json(serde_json::to_value(&frame).expect("json array"));
        let RequestFrameHead { request_id, config, .. } = decode_request_frame(&request_frame_bytes(&json).expect("json")).expect("decode");
        assert_eq!((request_id, config.data, config.max_redirections), (3, None, Some(0)));
        assert!(decode_request_frame(&frame[..frame.len() - 1]).is_err());
        assert!(decode_request_frame(&[1, 0]).is_err());
    }

    #[test]
    fn a_declared_small_body_comes_back_in_the_one_fetch_frame() {
        let (url, server) = serve_once(
            b"HTTP/1.1 201 Created\r\ncontent-type: application/json\r\ncontent-length: 11\r\n\r\n{\"ok\":true}".to_vec(),
        );
        let http = DesktopHttp::default();
        let frame = tauri::async_runtime::block_on(http.fetch(("main".into(), 1), Some("tauri://localhost"), config(&url), None))
            .expect("fetch");
        let (head, body) = decode(&frame);
        assert_eq!(head["status"], 201);
        assert_eq!(head["streamed"], false);
        assert!(head["headers"].as_array().expect("headers").iter().any(|pair| pair[0] == "content-type"));
        assert_eq!(body, b"{\"ok\":true}");
        assert!(http.requests().is_empty(), "an inline response leaves nothing held");

        let request = server.join().expect("server").to_lowercase();
        assert!(request.contains("x-probe: 1"));
        assert!(request.contains("origin: tauri://localhost"));
        assert!(!request.contains("dropped=1"), "forbidden headers belong to the host");
    }

    #[test]
    fn an_undeclared_body_streams_through_read_body_and_ends_with_the_end_marker() {
        let (url, server) = serve_once(
            b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n".to_vec(),
        );
        let http = DesktopHttp::default();
        let key: RequestKey = ("main".into(), 7);
        let frame = tauri::async_runtime::block_on(http.fetch(key.clone(), None, config(&url), None)).expect("fetch");
        let (head, body) = decode(&frame);
        assert_eq!(head["streamed"], true);
        assert!(body.is_empty());

        let messages = Mutex::new(Vec::<Vec<u8>>::new());
        tauri::async_runtime::block_on(http.read_body(key, |message| {
            messages.lock().expect("messages").push(message);
            Ok(())
        }))
        .expect("read body");
        let messages = messages.into_inner().expect("messages");
        assert_eq!(messages.last(), Some(&vec![CHUNK_END]));
        let bytes: Vec<u8> = messages[..messages.len() - 1]
            .iter()
            .flat_map(|message| {
                assert_eq!(message.last(), Some(&CHUNK_MORE));
                message[..message.len() - 1].to_vec()
            })
            .collect();
        assert_eq!(bytes, b"abcde");
        assert!(http.requests().is_empty());
        server.join().expect("server");
    }

    #[test]
    fn a_cancel_ends_a_held_body_and_frees_it() {
        let (url, server) = serve_once(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nabc\r\n".to_vec());
        let http = DesktopHttp::default();
        let key: RequestKey = ("main".into(), 9);
        tauri::async_runtime::block_on(http.fetch(key.clone(), None, config(&url), None)).expect("fetch");
        http.cancel(&key);
        let outcome = tauri::async_runtime::block_on(http.read_body(key, |_| Ok(())));
        assert!(outcome.is_err());
        assert!(http.requests().is_empty());
        server.join().expect("server");
    }

    #[test]
    fn bodies_are_inline_only_when_declared_small_or_absent() {
        assert!(body_is_inline(&Method::GET, 200, Some(INLINE_BODY_LIMIT)));
        assert!(!body_is_inline(&Method::GET, 200, Some(INLINE_BODY_LIMIT + 1)));
        assert!(!body_is_inline(&Method::GET, 200, None));
        assert!(body_is_inline(&Method::GET, 204, None));
        assert!(body_is_inline(&Method::HEAD, 200, Some(u64::MAX)));
    }

    #[test]
    fn resolve_request_origin_uses_ipc_origin_header_without_main_thread_url_fallback() {
        let mut headers = tauri::http::HeaderMap::new();
        headers.insert(
            tauri::http::header::ORIGIN,
            tauri::http::HeaderValue::from_static("http://tauri.localhost"),
        );
        let mut fallback_calls = 0usize;
        let origin = resolve_request_origin(&headers, || {
            fallback_calls += 1;
            url::Url::parse("https://fallback.example/app").ok()
        });
        assert_eq!(origin.as_deref(), Some("http://tauri.localhost"));
        assert_eq!(fallback_calls, 0);

        let mut custom_headers = tauri::http::HeaderMap::new();
        custom_headers.insert(
            tauri::http::header::ORIGIN,
            tauri::http::HeaderValue::from_static("tauri://localhost"),
        );
        let custom_origin = resolve_request_origin(&custom_headers, || {
            fallback_calls += 1;
            url::Url::parse("tauri://localhost/").ok()
        });
        // Matches `webview.url().origin().ascii_serialization()` identically without a main-thread hop.
        assert_eq!(
            custom_origin,
            url::Url::parse("tauri://localhost/").ok().map(|u| u.origin().ascii_serialization())
        );
        assert_eq!(fallback_calls, 0);

        let empty_headers = tauri::http::HeaderMap::new();
        let fallback_origin = resolve_request_origin(&empty_headers, || {
            fallback_calls += 1;
            url::Url::parse("https://fallback.example/app").ok()
        });
        assert_eq!(fallback_origin.as_deref(), Some("https://fallback.example"));
        assert_eq!(fallback_calls, 1);
    }

    // RFC 7932 brotli compression of `compressible_json_fixture()` (15,336 bytes -> 616 bytes).
    const BROTLI_JSON_FIXTURE_B64: &str = "G+c7wC0LbGdbeKOppaMZJQ7xqHu5ESq9RfbCvkJWK6b8acR2kvmURmiqKJiYJEubax2Wrr4tEkeXp8LK4B/+FHw7mItBfV33FHlsm1N0j+Br+5E/MASTLtiN4GzpStaYMenb38n2vMxvQvy/ee/ru/AjwU2M4rqEj/E9UThn4bWXIhc+LerF307Lg38vTd693e91/R9eyYXo4jp9Ah8W/b4b9sXiQnyz5MzLD0sV2i+WPvPxm2UK6w/Lnvn5y3ITePTjG67bF7AfhC2wH4QNsB+ELbAfhA2wH4QtsB+EDbAfhC2wH4QNsB+EhvaDqCBfRA35IirIF1FDvogK8kXUkC+ignwRNeSLqCBfRA37Ii7YN3HDvokL9k3csG/ign0TN+ybuGDfxA37Ji7YN3EjvkkK8UPSiB+SQvyQNOKHpBA/JI34ISnED0kjfkgK8UPSKD+kCuUXqUb5RapQfpFqlF+kCuUXqUb5RapQfpFqlF+kCuUXqUb7RbrQfpNutN+kC+036Ub7TbrQfpNutN+kC+036Ub7TbrQfpNujN9kCuMPmcb4Q6Yw/pBpjD9kCuMPmcb4Q6Yw/pBpjD9kCuMPmcb6Q7aw/pJtrL9kC+sv2cb6S7aw/pJtrL9kC+sv2cb6S7aw/pJtnL/kCucfucb5R65w/pFrnH/kCucfucb5R65w/pFrnH/kCucfuRk8+rF+E3gOA+s3g+cwsH4TeA4D6zeD5zCwfhN4DgPrN4PnMLB+E3gOA+s3g+cwsH4TeA4DZ30NjgMDDfwMVPAz0MDPQAU/Aw38DFTwM9DAz0AFPwMN/AxUZL6xAw==";

    struct ObservedNegotiation {
        accept_encoding: Option<String>,
        wire_body_bytes: usize,
        encoded_on_wire: bool,
    }

    fn compressible_json_fixture() -> Vec<u8> {
        let mut json = String::from("{\"sessions\":[");
        for i in 0..120 {
            if i > 0 {
                json.push(',');
            }
            let active = if i % 2 == 0 { "true" } else { "false" };
            json.push_str(&format!(
                "{{\"id\":\"sess_{i:03}\",\"seq\":{},\"active\":{active},\"title\":\"Session item {i} with repeated metadata payload for compression verification\"}}",
                i + 1
            ));
        }
        json.push_str("]}");
        let bytes = json.into_bytes();
        assert_eq!(bytes.len(), 15_336);
        bytes
    }

    fn accept_encoding_allows(header_value: &str, encoding: &str) -> bool {
        header_value.split(',').any(|token| {
            let mut parts = token.split(';');
            let name = parts.next().unwrap_or("").trim();
            let zero_q = parts.any(|param| {
                let mut kv = param.splitn(2, '=');
                kv.next().map(str::trim).is_some_and(|key| key.eq_ignore_ascii_case("q"))
                    && kv.next().map(str::trim).and_then(|value| value.parse::<f32>().ok()) == Some(0.0)
            });
            name.eq_ignore_ascii_case(encoding) && !zero_q
        })
    }

    /// A one-connection HTTP/1.1 server that negotiates `preferred_encoding` from the incoming
    /// `Accept-Encoding` header and returns compressed or uncompressed bytes while recording the
    /// exact header and wire byte count observed.
    fn serve_negotiated(
        preferred_encoding: &'static str,
        raw_body: Vec<u8>,
        compressed_body: Vec<u8>,
    ) -> (String, std::thread::JoinHandle<ObservedNegotiation>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let url = format!("http://{}/negotiate", listener.local_addr().expect("addr"));
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut request = Vec::new();
            let mut buffer = [0_u8; 8192];
            loop {
                let read = stream.read(&mut buffer).expect("read");
                request.extend_from_slice(&buffer[..read]);
                if read == 0 || String::from_utf8_lossy(&request).contains("\r\n\r\n") {
                    break;
                }
            }
            let head_text = String::from_utf8_lossy(&request);
            let accept_encoding = head_text.lines().find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.trim().eq_ignore_ascii_case("accept-encoding").then(|| value.trim().to_owned())
            });
            let encoded_on_wire = accept_encoding
                .as_deref()
                .is_some_and(|value| accept_encoding_allows(value, preferred_encoding));
            let wire_body = if encoded_on_wire { &compressed_body } else { &raw_body };
            let mut response = if encoded_on_wire {
                format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-encoding: {preferred_encoding}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                    wire_body.len()
                )
            } else {
                format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                    wire_body.len()
                )
            }
            .into_bytes();
            response.extend_from_slice(wire_body);
            stream.write_all(&response).expect("write");
            ObservedNegotiation {
                accept_encoding,
                wire_body_bytes: wire_body.len(),
                encoded_on_wire,
            }
        });
        (url, handle)
    }

    fn read_full_response(
        http: &DesktopHttp,
        key: RequestKey,
        cfg: ClientConfig,
    ) -> (serde_json::Value, Vec<u8>) {
        let frame = tauri::async_runtime::block_on(http.fetch(key.clone(), None, cfg, None)).expect("fetch");
        let (head, body) = decode(&frame);
        if head["streamed"] == true {
            assert!(body.is_empty());
            let messages = Mutex::new(Vec::<Vec<u8>>::new());
            tauri::async_runtime::block_on(http.read_body(key, |message| {
                messages.lock().expect("messages").push(message);
                Ok(())
            }))
            .expect("read body");
            let messages = messages.into_inner().expect("messages");
            assert_eq!(messages.last(), Some(&vec![CHUNK_END]));
            let bytes: Vec<u8> = messages[..messages.len() - 1]
                .iter()
                .flat_map(|message| {
                    assert_eq!(message.last(), Some(&CHUNK_MORE));
                    message[..message.len() - 1].to_vec()
                })
                .collect();
            assert!(http.requests().is_empty());
            (head, bytes)
        } else {
            assert!(http.requests().is_empty());
            (head, body)
        }
    }

    fn response_header<'a>(head: &'a serde_json::Value, name: &str) -> Option<&'a str> {
        head["headers"].as_array()?.iter().find_map(|pair| {
            let header_name = pair[0].as_str()?;
            header_name.eq_ignore_ascii_case(name).then(|| pair[1].as_str()).flatten()
        })
    }

    #[test]
    fn requests_advertise_gzip_and_decompress_gzip_json_responses() {
        let raw = compressible_json_fixture();
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(&raw).expect("gzip write");
        let gzipped = encoder.finish().expect("gzip finish");

        let (url, server) = serve_negotiated("gzip", raw.clone(), gzipped.clone());
        let http = DesktopHttp::default();
        let cfg = ClientConfig {
            method: "GET".into(),
            url: url.parse().expect("url"),
            // Caller-forged Accept-Encoding is forbidden and must be ignored by the host.
            headers: vec![("accept-encoding".into(), "identity".into())],
            data: None,
            max_redirections: None,
        };
        let (head, body) = read_full_response(&http, ("main".into(), 101), cfg);
        let observed = server.join().expect("server");
        println!(
            "p5_gzip_probe: accept_encoding={:?} encoded_on_wire={} wire_body_bytes={} raw_body_bytes={} gzip_body_bytes={}",
            observed.accept_encoding,
            observed.encoded_on_wire,
            observed.wire_body_bytes,
            raw.len(),
            gzipped.len(),
        );

        assert!(
            observed.encoded_on_wire,
            "expected gzip wire transfer, got Accept-Encoding={:?}, wire_bytes={} (raw_bytes={}, gzip_bytes={})",
            observed.accept_encoding,
            observed.wire_body_bytes,
            raw.len(),
            gzipped.len(),
        );
        let accept = observed.accept_encoding.as_deref().expect("Accept-Encoding header");
        assert!(accept_encoding_allows(accept, "gzip"), "Accept-Encoding must advertise gzip, got: {accept}");
        assert!(accept_encoding_allows(accept, "br"), "Accept-Encoding must advertise br, got: {accept}");
        assert!(!accept_encoding_allows(accept, "deflate"), "Accept-Encoding must not advertise deflate, got: {accept}");
        assert!(!accept_encoding_allows(accept, "zstd"), "Accept-Encoding must not advertise zstd, got: {accept}");
        assert!(!accept_encoding_allows(accept, "identity"), "forged Accept-Encoding: identity must be stripped, got: {accept}");
        assert_eq!(observed.wire_body_bytes, gzipped.len());
        assert!(observed.wire_body_bytes < raw.len() / 5);
        assert_eq!(body, raw, "decoded gzip response body must match original JSON byte-for-byte");
        assert_eq!(response_header(&head, "content-type"), Some("application/json"));
        assert_eq!(response_header(&head, "content-encoding"), None, "decompressed response must strip content-encoding");
        assert_eq!(response_header(&head, "content-length"), None, "decompressed response must strip stale compressed content-length");
    }

    #[test]
    fn requests_advertise_brotli_and_decompress_brotli_json_responses() {
        use base64::Engine as _;

        let raw = compressible_json_fixture();
        let brotli_bytes = base64::engine::general_purpose::STANDARD
            .decode(BROTLI_JSON_FIXTURE_B64)
            .expect("decode brotli fixture");
        assert_eq!(brotli_bytes.len(), 616);

        let (url, server) = serve_negotiated("br", raw.clone(), brotli_bytes.clone());
        let http = DesktopHttp::default();
        let (head, body) = read_full_response(&http, ("main".into(), 102), config(&url));
        let observed = server.join().expect("server");
        println!(
            "p5_brotli_probe: accept_encoding={:?} encoded_on_wire={} wire_body_bytes={} raw_body_bytes={} brotli_body_bytes={}",
            observed.accept_encoding,
            observed.encoded_on_wire,
            observed.wire_body_bytes,
            raw.len(),
            brotli_bytes.len(),
        );

        assert!(
            observed.encoded_on_wire,
            "expected brotli wire transfer, got Accept-Encoding={:?}, wire_bytes={} (raw_bytes={}, brotli_bytes={})",
            observed.accept_encoding,
            observed.wire_body_bytes,
            raw.len(),
            brotli_bytes.len(),
        );
        let accept = observed.accept_encoding.as_deref().expect("Accept-Encoding header");
        assert!(accept_encoding_allows(accept, "br"), "Accept-Encoding must advertise br, got: {accept}");
        assert!(accept_encoding_allows(accept, "gzip"), "Accept-Encoding must advertise gzip, got: {accept}");
        assert_eq!(observed.wire_body_bytes, brotli_bytes.len());
        assert!(observed.wire_body_bytes < raw.len() / 10);
        assert_eq!(body, raw, "decoded brotli response body must match original JSON byte-for-byte");
        assert_eq!(response_header(&head, "content-type"), Some("application/json"));
        assert_eq!(response_header(&head, "content-encoding"), None, "decompressed response must strip content-encoding");
        assert_eq!(response_header(&head, "content-length"), None, "decompressed response must strip stale compressed content-length");
    }

    #[test]
    fn range_requests_preserve_identity_accept_encoding() {
        let raw = b"0123456789abcdef".to_vec();
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        encoder.write_all(&raw).expect("gzip write");
        let gzipped = encoder.finish().expect("gzip finish");

        let (url, server) = serve_negotiated("gzip", raw.clone(), gzipped);
        let http = DesktopHttp::default();
        let cfg = ClientConfig {
            method: "GET".into(),
            url: url.parse().expect("url"),
            headers: vec![("range".into(), "bytes=0-15".into())],
            data: None,
            max_redirections: None,
        };
        let (head, body) = read_full_response(&http, ("main".into(), 103), cfg);
        let observed = server.join().expect("server");

        assert_eq!(observed.accept_encoding.as_deref(), Some("identity"));
        assert!(!observed.encoded_on_wire);
        assert_eq!(observed.wire_body_bytes, raw.len());
        assert_eq!(head["streamed"], false);
        assert_eq!(body, raw);
    }

    #[test]
    fn head_response_with_content_encoding_succeeds_without_body() {
        let (url, server) = serve_once(
            b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-encoding: gzip\r\n\r\n".to_vec(),
        );
        let http = DesktopHttp::default();
        let cfg = ClientConfig {
            method: "HEAD".into(),
            url: url.parse().expect("url"),
            headers: vec![],
            data: None,
            max_redirections: None,
        };
        let frame = tauri::async_runtime::block_on(http.fetch(("main".into(), 104), None, cfg, None))
            .expect("HEAD fetch");
        let (head, body) = decode(&frame);
        assert_eq!(head["status"], 200);
        assert_eq!(head["streamed"], false);
        assert!(body.is_empty());
        assert!(http.requests().is_empty());
        server.join().expect("server");
    }

    #[test]
    fn close_window_retires_in_flight_and_unread_bodies_for_closed_window_only() {
        use std::io::Read as _;
        use std::net::TcpListener;
        use std::sync::{Arc, Condvar};

        // Hold an in-flight fetch open until the test confirms window-a's close cancels it.
        let slow_listener = TcpListener::bind("127.0.0.1:0").expect("bind slow");
        let slow_url = format!("http://{}/slow", slow_listener.local_addr().expect("addr"));
        let release_slow = Arc::new((Mutex::new(false), Condvar::new()));
        let release_slow_server = Arc::clone(&release_slow);
        let accepted = Arc::new((Mutex::new(false), Condvar::new()));
        let accepted_server = Arc::clone(&accepted);
        let slow_server = std::thread::spawn(move || {
            let (mut stream, _) = slow_listener.accept().expect("accept slow");
            let mut buf = [0u8; 256];
            let _ = stream.read(&mut buf);
            {
                let (lock, cv) = &*accepted_server;
                *lock.lock().expect("accepted") = true;
                cv.notify_all();
            }
            let (lock, cv) = &*release_slow_server;
            let mut done = lock.lock().expect("release");
            while !*done {
                done = cv.wait(done).expect("wait");
            }
        });

        let (unread_url, unread_server) =
            serve_once(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nabc\r\n".to_vec());
        let (other_url, other_server) =
            serve_once(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n4\r\nkeep\r\n0\r\n\r\n".to_vec());
        let (pool_url, pool_server) =
            serve_once(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok".to_vec());

        let http = Arc::new(DesktopHttp::default());
        // Exercise distinct webview vs parent window labels (matching HomeCertificates/HomeCertificateSockets).
        let key_a_unread: RequestKey = ("child-webview-a".into(), 1);
        let key_a_inflight: RequestKey = ("child-webview-a".into(), 2);
        let key_b_streamed: RequestKey = ("child-webview-b".into(), 1);

        // Window A opens a streamed body and never reads it.
        tauri::async_runtime::block_on(http.fetch_for_window(
            key_a_unread.clone(),
            "window-a".into(),
            None,
            config(&unread_url),
            None,
        ))
        .expect("window-a unread fetch");
        // Window B opens a streamed body that must survive Window A closing.
        tauri::async_runtime::block_on(http.fetch_for_window(
            key_b_streamed.clone(),
            "window-b".into(),
            None,
            config(&other_url),
            None,
        ))
        .expect("window-b streamed fetch");

        // Window A starts an in-flight fetch on a background task.
        let http_inflight = Arc::clone(&http);
        let inflight_url = slow_url.clone();
        let inflight_key = key_a_inflight.clone();
        let inflight_task = tauri::async_runtime::spawn(async move {
            http_inflight
                .fetch_for_window(inflight_key, "window-a".into(), None, config(&inflight_url), None)
                .await
        });
        {
            let (lock, cv) = &*accepted;
            let mut ready = lock.lock().expect("accepted wait");
            while !*ready {
                ready = cv.wait(ready).expect("wait accepted");
            }
        }

        // Destroy Window A: both its unread body and in-flight fetch must be retired.
        http.close_window("window-a");

        let inflight_outcome = tauri::async_runtime::block_on(inflight_task).expect("join inflight");
        assert_eq!(inflight_outcome.unwrap_err(), CANCELLED);
        assert!(tauri::async_runtime::block_on(http.read_body(key_a_unread, |_| Ok(()))).is_err());

        // Window B's opened body remains readable and untouched.
        let messages = Mutex::new(Vec::<Vec<u8>>::new());
        tauri::async_runtime::block_on(http.read_body(key_b_streamed, |msg| {
            messages.lock().expect("messages").push(msg);
            Ok(())
        }))
        .expect("window-b body survives window-a close");
        let messages = messages.into_inner().expect("messages");
        assert_eq!(messages.last(), Some(&vec![CHUNK_END]));
        let bytes: Vec<u8> = messages[..messages.len() - 1]
            .iter()
            .flat_map(|m| m[..m.len() - 1].to_vec())
            .collect();
        assert_eq!(bytes, b"keep");

        // Shared client pools remain alive for subsequent requests on Window B.
        let (_, body) = read_full_response(&http, ("window-b".into(), 2), config(&pool_url));
        assert_eq!(body, b"ok");
        assert!(http.requests().is_empty());

        {
            let (lock, cv) = &*release_slow;
            *lock.lock().expect("release") = true;
            cv.notify_all();
        }
        slow_server.join().expect("slow server");
        unread_server.join().expect("unread server");
        other_server.join().expect("other server");
        pool_server.join().expect("pool server");
    }

}
