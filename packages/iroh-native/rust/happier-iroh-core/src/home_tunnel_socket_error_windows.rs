//! Mio's Windows ERROR readiness covers connect failure, not TCP reset.
//! FD_CLOSE exposes abortive closure without reading queued request data.
use std::io;
use std::os::windows::io::{AsRawSocket, FromRawHandle, OwnedHandle};
use std::sync::Mutex;
use tokio::net::TcpStream;
use tokio::sync::oneshot;
use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE};
use windows_sys::Win32::Networking::WinSock::{
    WSACreateEvent, WSAEnumNetworkEvents, WSAEventSelect, WSAGetLastError,
    FD_CLOSE, FD_CLOSE_BIT, WSANETWORKEVENTS,
};
use windows_sys::Win32::System::Threading::{
    RegisterWaitForSingleObject, UnregisterWaitEx, INFINITE, WT_EXECUTEONLYONCE,
};

type Notification = Mutex<Option<oneshot::Sender<()>>>;

unsafe extern "system" fn notify(context: *mut std::ffi::c_void, _timed_out: bool) {
    // Registration retains this allocation until UnregisterWaitEx joins us.
    let notification = unsafe { &*context.cast::<Notification>() };
    if let Some(sender) = notification.lock().unwrap().take() {
        let _ = sender.send(());
    }
}

struct CloseEvent {
    socket: usize,
    event: OwnedHandle,
    wait: usize,
    notification: Box<Notification>,
}

impl Drop for CloseEvent {
    fn drop(&mut self) {
        unsafe {
            // Stop delivery and join any callback before freeing its context.
            if self.wait != 0 {
                UnregisterWaitEx(self.wait as HANDLE, INVALID_HANDLE_VALUE);
            }
            WSAEventSelect(self.socket, 0, 0);
        }
    }
}

impl CloseEvent {
    fn register(socket: &TcpStream, sender: oneshot::Sender<()>) -> io::Result<Self> {
        unsafe {
            let event = WSACreateEvent();
            if event == 0 { return Err(io::Error::from_raw_os_error(WSAGetLastError())); }
            let mut registration = Self {
                socket: socket.as_raw_socket() as usize,
                event: OwnedHandle::from_raw_handle(event as HANDLE),
                wait: 0,
                notification: Box::new(Mutex::new(Some(sender))),
            };
            use std::os::windows::io::AsRawHandle;
            if WSAEventSelect(registration.socket, event, FD_CLOSE as i32) != 0 {
                return Err(io::Error::from_raw_os_error(WSAGetLastError()));
            }
            let mut wait = std::ptr::null_mut();
            if RegisterWaitForSingleObject(
                &mut wait, registration.event.as_raw_handle(), Some(notify),
                (&mut *registration.notification as *mut Notification).cast(),
                INFINITE, WT_EXECUTEONLYONCE,
            ) == 0 { return Err(io::Error::last_os_error()); }
            registration.wait = wait as usize;
            Ok(registration)
        }
    }
}

pub(super) async fn wait_for_socket_error(socket: &TcpStream) {
    let (sender, receiver) = oneshot::channel();
    let Ok(registration) = CloseEvent::register(socket, sender) else { return };
    if receiver.await.is_err() { return; }
    let mut events: WSANETWORKEVENTS = unsafe { std::mem::zeroed() };
    use std::os::windows::io::AsRawHandle;
    let failed = unsafe {
        WSAEnumNetworkEvents(registration.socket, registration.event.as_raw_handle() as isize, &mut events)
    } != 0;
    if failed || events.iErrorCode[FD_CLOSE_BIT as usize] != 0 { return; }
    // Graceful FIN preserves the upload and response. Acquisition or lease
    // cancellation drops this observer and releases its OS registration.
    std::future::pending::<()>().await;
}
