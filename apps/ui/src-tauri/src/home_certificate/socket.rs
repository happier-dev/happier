//! A Tauri channel adapts a native WebSocket to Engine.IO's managed transport.

use std::collections::{hash_map::Entry, HashMap};
use std::sync::{Arc, Mutex};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::{ipc::Channel, Runtime, State, Webview};
use tokio::{
    net::TcpStream,
    sync::{mpsc, oneshot},
};
use tokio_tungstenite::{
    client_async,
    tungstenite::{client::IntoClientRequest, Error, Message},
};
use url::Url;

use crate::home_certificate::{HomeCertificates, ADMISSION_HEADER, UNAVAILABLE};

const FAILURE_HEADER: &str = "x-happier-home-client-certificate-failure";

type SocketKey = (String, String);

#[derive(Deserialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub(crate) enum SocketWrite {
    Text(String),
    Binary(Vec<u8>),
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub(crate) enum SocketEvent {
    Open,
    Text { data: String },
    Binary { data: Vec<u8> },
    Error { status: u16, code: Option<String> },
    Close,
}

struct OpenSocket {
    window: String,
    write: mpsc::Sender<SocketWrite>,
    _close: oneshot::Sender<()>,
}

#[derive(Default)]
pub(crate) struct HomeCertificateSockets {
    sockets: Arc<Mutex<HashMap<SocketKey, OpenSocket>>>,
}

impl HomeCertificateSockets {
    pub(crate) fn close_window(&self, window: &str) {
        if let Ok(mut sockets) = self.sockets.lock() {
            sockets.retain(|_, socket| socket.window != window);
        }
    }
}

fn handshake_failure(error: Error) -> SocketEvent {
    if let Error::Http(response) = error {
        let status = response.status().as_u16();
        let code = (status == 502)
            .then(|| {
                response
                    .headers()
                    .get(FAILURE_HEADER)
                    .and_then(|value| value.to_str().ok())
                    .map(str::to_owned)
            })
            .flatten();
        SocketEvent::Error { status, code }
    } else {
        SocketEvent::Error {
            status: 0,
            code: None,
        }
    }
}

async fn run_socket(
    certificates: &HomeCertificates,
    webview: &str,
    handle: &str,
    mut url: Url,
    headers: Vec<(String, String)>,
    mut writes: mpsc::Receiver<SocketWrite>,
    mut close: oneshot::Receiver<()>,
    channel: &Channel<SocketEvent>,
) -> Result<(), SocketEvent> {
    let unavailable = || SocketEvent::Error {
        status: 0,
        code: Some(UNAVAILABLE.to_owned()),
    };
    if url.scheme() != "wss" || url.set_scheme("https").is_err() {
        return Err(unavailable());
    }
    let connect = async {
        let dial = certificates
            .dial(webview, handle, &url)
            .await
            .map_err(|code| SocketEvent::Error {
                status: 0,
                code: Some(code.to_owned()),
            })?;
        let port = dial.url.port().ok_or_else(unavailable)?;
        let mut ws_url = dial.url;
        ws_url.set_scheme("ws").map_err(|_| unavailable())?;
        let mut request = ws_url
            .as_str()
            .into_client_request()
            .map_err(handshake_failure)?;
        request.headers_mut().extend(
            crate::desktop_http::request_headers(
                headers,
                &tauri_plugin_http::reqwest::Method::GET,
                false,
                None,
            )
            .map_err(|_| unavailable())?,
        );
        let mut capability: tauri::http::HeaderValue =
            dial.capability.parse().map_err(|_| unavailable())?;
        capability.set_sensitive(true);
        request.headers_mut().insert(ADMISSION_HEADER, capability);
        let stream = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port))
            .await
            .map_err(|_| unavailable())?;
        stream.set_nodelay(true).map_err(|_| unavailable())?;
        client_async(request, stream)
            .await
            .map_err(handshake_failure)
            .map(|(socket, _)| socket)
    };
    let mut socket = tokio::select! {
        result = connect => result?,
        _ = &mut close => return Ok(()),
    };
    if channel.send(SocketEvent::Open).is_err() {
        return Ok(());
    }
    loop {
        tokio::select! {
            _ = &mut close => return Ok(()),
            write = writes.recv() => {
                let Some(write) = write else { return Ok(()) };
                let frame = match write {
                    SocketWrite::Text(data) => Message::Text(data.into()),
                    SocketWrite::Binary(data) => Message::Binary(data.into()),
                };
                tokio::select! {
                    written = socket.send(frame) => written.map_err(handshake_failure)?,
                    _ = &mut close => return Ok(()),
                }
            }
            result = socket.next() => {
                let Some(frame) = result else { return Ok(()) };
                let message = match frame.map_err(handshake_failure)? {
                    Message::Text(data) => SocketEvent::Text { data: data.to_string() },
                    Message::Binary(data) => SocketEvent::Binary { data: data.to_vec() },
                    Message::Close(_) => return Ok(()),
                    Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => continue,
                };
                if channel.send(message).is_err() { return Ok(()); }
            }
        }
    }
}

#[tauri::command]
pub(crate) fn desktop_home_certificate_socket_open<R: Runtime>(
    webview: Webview<R>,
    certificates: State<'_, HomeCertificates>,
    sockets: State<'_, HomeCertificateSockets>,
    socket_id: String,
    handle: String,
    url: Url,
    headers: Vec<(String, String)>,
    channel: Channel<SocketEvent>,
) -> Result<(), &'static str> {
    // The single write at a time from the renderer gets backpressure from the selected socket.
    let (writer, writes) = mpsc::channel(1);
    let (closer, close) = oneshot::channel();
    let key = (webview.label().to_owned(), socket_id);
    {
        let mut active = sockets.sockets.lock().map_err(|_| UNAVAILABLE)?;
        let Entry::Vacant(slot) = active.entry(key.clone()) else {
            return Err(UNAVAILABLE);
        };
        slot.insert(OpenSocket {
            window: webview.window().label().to_owned(),
            write: writer,
            _close: closer,
        });
    }
    let sockets = sockets.sockets.clone();
    let certificates = certificates.inner().clone();
    tauri::async_runtime::spawn(async move {
        let result = run_socket(
            &certificates,
            &key.0,
            &handle,
            url,
            headers,
            writes,
            close,
            &channel,
        )
        .await;
        if let Ok(mut active) = sockets.lock() {
            active.remove(&key);
        }
        if let Err(event) = result {
            let _ = channel.send(event);
        }
        let _ = channel.send(SocketEvent::Close);
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn desktop_home_certificate_socket_send<R: Runtime>(
    webview: Webview<R>,
    sockets: State<'_, HomeCertificateSockets>,
    socket_id: String,
    write: SocketWrite,
) -> Result<(), &'static str> {
    let key = (webview.label().to_owned(), socket_id);
    let writer = sockets
        .sockets
        .lock()
        .map_err(|_| UNAVAILABLE)?
        .get(&key)
        .map(|socket| socket.write.clone())
        .ok_or(UNAVAILABLE)?;
    writer.send(write).await.map_err(|_| UNAVAILABLE)
}

#[tauri::command]
pub(crate) fn desktop_home_certificate_socket_close<R: Runtime>(
    webview: Webview<R>,
    sockets: State<'_, HomeCertificateSockets>,
    socket_id: String,
) -> Result<(), &'static str> {
    sockets
        .sockets
        .lock()
        .map_err(|_| UNAVAILABLE)?
        .remove(&(webview.label().to_owned(), socket_id));
    Ok(())
}
