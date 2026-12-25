//! Opens an overlay's webview away from the native event loop.
//!
//! On Windows, building a webview window while the event loop runs a command can hang the app. The
//! window is built on another thread; commands keep recording the newest state on the event loop,
//! in the order they arrive, and the overlay applies that state once its window exists.

use std::sync::{Arc, Mutex, PoisonError};
use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

#[derive(Default)]
pub(crate) struct OverlayWindowOpener {
    opening: Mutex<bool>,
}

impl OverlayWindowOpener {
    /// The overlay's window, or `None` while it is being built. `opened` then runs on the event
    /// loop with the outcome, unless menu-bar mode released every window in the meantime.
    pub(crate) fn window_or_open<R: Runtime>(
        self: &Arc<Self>,
        app: &AppHandle<R>,
        label: &str,
        build: impl FnOnce(&AppHandle<R>) -> Result<WebviewWindow<R>, String> + Send + 'static,
        opened: impl FnOnce(&AppHandle<R>, Result<(), String>) + Send + 'static,
    ) -> Option<WebviewWindow<R>> {
        {
            let mut opening = self.opening.lock().unwrap_or_else(PoisonError::into_inner);
            if *opening {
                return None;
            }
            if let Some(window) = app.get_webview_window(label) {
                return Some(window);
            }
            *opening = true;
        }
        let opener = self.clone();
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let built = build(&app);
            let handle = app.clone();
            let settled = app.run_on_main_thread(move || {
                *opener.opening.lock().unwrap_or_else(PoisonError::into_inner) = false;
                if crate::menu_bar::is_active(&handle) {
                    if let Ok(window) = built {
                        if let Err(error) = window.destroy() {
                            log::warn!("failed to release an overlay window for menu-bar mode: {error}");
                        }
                    }
                    return;
                }
                opened(&handle, built.map(|_| ()));
            });
            if let Err(error) = settled {
                log::warn!("an opened overlay window could not be applied: {error}");
            }
        });
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{channel, Receiver};
    use std::time::Duration;
    use tauri::test::MockRuntime;

    const LABEL: &str = "overlay";

    fn app() -> tauri::App<MockRuntime> {
        tauri::test::mock_builder()
            .manage(crate::menu_bar::MenuBarState::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap()
    }

    fn build(app: &AppHandle<MockRuntime>) -> Result<WebviewWindow<MockRuntime>, String> {
        tauri::WebviewWindowBuilder::new(app, LABEL, Default::default())
            .build()
            .map_err(|error| error.to_string())
    }

    fn next<T>(receiver: &Receiver<T>) -> T {
        receiver.recv_timeout(Duration::from_secs(30)).unwrap()
    }

    #[test]
    fn a_missing_window_is_built_once_away_from_the_calling_thread() {
        let app = app();
        let opener = Arc::new(OverlayWindowOpener::default());
        let (thread, built_on) = channel();
        let (release, released) = channel::<()>();
        let (opened, outcome) = channel();
        assert!(opener.window_or_open(app.handle(), LABEL, move |app| {
            thread.send(std::thread::current().id()).unwrap();
            let _ = released.recv_timeout(Duration::from_secs(5));
            build(app)
        }, move |_, result| opened.send(result).unwrap()).is_none());
        assert_ne!(next(&built_on), std::thread::current().id());

        assert!(opener.window_or_open(app.handle(), LABEL,
            |_| panic!("one window is already being built"), |_, _| {}).is_none());
        release.send(()).unwrap();
        assert_eq!(next(&outcome), Ok(()));
        assert!(opener.window_or_open(app.handle(), LABEL,
            |_| panic!("the window already exists"), |_, _| {}).is_some());
    }

    #[test]
    fn menu_bar_mode_entered_while_opening_releases_the_window() {
        let app = app();
        let opener = Arc::new(OverlayWindowOpener::default());
        let (opened, outcome) = channel::<()>();
        assert!(opener.window_or_open(app.handle(), LABEL, |app| {
            crate::menu_bar::activate_for_test(app);
            build(app)
        }, move |_, _| opened.send(()).unwrap()).is_none());
        // The unused callback is dropped once the opening settled.
        assert_eq!(outcome.recv_timeout(Duration::from_secs(30)),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected));
    }

    #[test]
    fn a_failed_build_is_reported_and_the_next_request_builds_again() {
        let app = app();
        let opener = Arc::new(OverlayWindowOpener::default());
        for expected in [Err("no webview".to_string()), Ok(())] {
            let (opened, outcome) = channel();
            let fails = expected.clone();
            assert!(opener.window_or_open(app.handle(), LABEL,
                move |app| fails.and_then(|()| build(app)),
                move |_, result| opened.send(result).unwrap()).is_none());
            assert_eq!(next(&outcome), expected);
        }
    }
}
