use super::{
    contract::{
        acknowledge_paint, apply_input, register_shortcut, valid_bounds, valid_route, Input,
        PaintError, ShortcutError,
    },
    OverlayError,
};
use crate::desktop_panel;
use objc2_foundation::{NSPoint, NSRect, NSSize};
use std::sync::{Arc, Weak};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_nspanel::ManagerExt;
use tauri_plugin_global_shortcut::{GlobalShortcut, Shortcut, ShortcutState};
use tokio::sync::Mutex;

const LABEL: &str = "native_overlay";
const FOCUS_RELEASED: &str = "happier:desktop-native-overlay-focus-released";

#[derive(Default)]
pub(crate) struct OverlayState(Mutex<Option<Surface>>);

struct Surface {
    owner: String,
    window: Arc<WebviewWindow>,
    shortcut: Shortcut,
    ready: bool,
}

impl Surface {
    fn owned_by(&self, window: &WebviewWindow) -> bool {
        self.owner == window.label()
    }
}

fn on_main<T: Send + 'static>(
    app: &AppHandle,
    task: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, OverlayError> {
    desktop_panel::run_on_main_thread(app, task, "Native overlay main thread unavailable")
        .and_then(|result| result)
        .map_err(OverlayError::NativeFailure)
}

/// Screen bounds are logical AppKit points, with the origin at the lower left.
fn position(window: &WebviewWindow, [x, y, width, height]: [f64; 4]) -> Result<(), String> {
    let frame = NSRect::new(NSPoint::new(x, y), NSSize::new(width, height));
    let panel_frame = desktop_panel::set_content_frame(window, frame)?;
    let panel = desktop_panel::ensure_panel(window)?;
    if panel.as_panel().contentRectForFrameRect(panel_frame) != frame {
        return Err("The native panel adjusted the requested overlay bounds".into());
    }
    Ok(())
}

fn apply_native_input(window: &WebviewWindow, input: Input) -> Result<(), String> {
    let panel = desktop_panel::ensure_panel(window)?;
    apply_input(
        input,
        |ignore| {
            window
                .set_ignore_cursor_events(ignore)
                .map_err(|error| error.to_string())
        },
        |wanted| desktop_panel::set_keyboard_wanted(panel.as_panel(), wanted),
    )
}

fn mount(owner: &WebviewWindow, route: String, bounds: [f64; 4]) -> Result<WebviewWindow, String> {
    let app = owner.app_handle();
    let origin = owner.url().map_err(|error| error.to_string())?;
    let window = crate::web_resource_response::configure(WebviewWindowBuilder::new(
        app,
        LABEL,
        WebviewUrl::App(route.into()),
    ))
    .title("Happier Overlay")
    .visible(false)
    .focused(false)
    .accept_first_mouse(true)
    .transparent(true)
    .decorations(false)
    .resizable(false)
    .shadow(false)
    .skip_taskbar(true)
    .on_navigation(move |url| {
        url.scheme() == origin.scheme()
            && url.host() == origin.host()
            && url.port_or_known_default() == origin.port_or_known_default()
            && valid_route(url.path())
    })
    .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
    .build()
    .map_err(|error| error.to_string())?;

    let setup = (|| {
        desktop_panel::prepare_first_paint(&window)?;
        desktop_panel::apply(
            &window,
            desktop_panel::PanelOptions {
                shadow: false,
                opaque: false,
                movable: false,
                movable_by_window_background: false,
                accepts_mouse_moved_events: true,
                ignores_mouse_events: true,
                nonactivating: true,
                keyboard_on_request: true,
                level: Some(objc2_app_kit::NSFloatingWindowLevel as i64),
                collection_behavior: tauri_nspanel::CollectionBehavior::new()
                    .full_screen_auxiliary(),
            },
        )?;
        window
            .set_content_protected(true)
            .map_err(|error| error.to_string())?;
        position(&window, bounds)
    })();
    if let Err(error) = setup {
        log_cleanup(destroy(&window));
        return Err(error);
    }
    Ok(window)
}

fn destroy(window: &WebviewWindow) -> Result<(), String> {
    if let Some(panel) = window.app_handle().remove_webview_panel(LABEL) {
        panel.as_panel().setIgnoresMouseEvents(true);
        desktop_panel::set_keyboard_wanted(panel.as_panel(), false);
        panel.hide();
    }
    window.destroy().map_err(|error| error.to_string())
}

fn log_cleanup<E: std::fmt::Debug>(result: Result<(), E>) {
    if let Err(error) = result {
        log::warn!("Native overlay cleanup failed: {error:?}");
    }
}

pub(super) async fn open(
    owner: WebviewWindow,
    route: String,
    bounds: [f64; 4],
    release_shortcut: String,
) -> Result<(), OverlayError> {
    if !valid_bounds(bounds) {
        return Err(OverlayError::InvalidBounds);
    }
    if !valid_route(&route) {
        return Err(OverlayError::InvalidRoute);
    }

    let app = owner.app_handle().clone();
    let state = app.state::<OverlayState>();
    let mut surface = state.0.lock().await;
    if surface.is_some() {
        return Err(OverlayError::AlreadyOpen);
    }
    if app.try_state::<GlobalShortcut<tauri::Wry>>().is_none() {
        return Err(OverlayError::ShortcutUnavailable);
    }

    let owner_label = owner.label().to_owned();
    let window = Arc::new(on_main(&app, move || mount(&owner, route, bounds))?);
    let watch = Arc::downgrade(&window);
    let observe_app = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            let app = observe_app.clone();
            let watch = watch.clone();
            tauri::async_runtime::spawn(async move {
                let state = app.state::<OverlayState>();
                let mut surface = state.0.lock().await;
                if surface
                    .as_ref()
                    .is_some_and(|active| same_window(active, &watch))
                {
                    log_cleanup(retire(&app, surface.take().unwrap(), false).await);
                }
            });
        }
    });

    let registration_app = app.clone();
    let watch = Arc::downgrade(&window);
    let registration = tauri::async_runtime::spawn_blocking(move || {
        let shortcuts = registration_app.state::<GlobalShortcut<tauri::Wry>>();
        register_shortcut(
            &release_shortcut,
            |chord| chord.parse::<Shortcut>().map_err(|_| ()),
            |chord| {
                shortcuts.on_shortcut(*chord, move |app, _, event| {
                    if event.state == ShortcutState::Pressed {
                        relay_focus_release(app, watch.clone());
                    }
                })
            },
        )
        .map_err(|error| match error {
            ShortcutError::Invalid => OverlayError::InvalidShortcut,
            ShortcutError::Registration(error) => {
                OverlayError::ShortcutRegistrationFailed(error.to_string())
            }
        })
    })
    .await
    .map_err(|error| OverlayError::NativeFailure(error.to_string()))
    .and_then(|result| result);

    let shortcut = match registration {
        Ok(shortcut) => shortcut,
        Err(error) => {
            log_cleanup(on_main(&app, move || destroy(&window)));
            return Err(error);
        }
    };
    let active = Surface {
        owner: owner_label,
        window,
        shortcut,
        ready: false,
    };
    let window = active.window.clone();
    if let Err(error) = on_main(&app, move || {
        desktop_panel::show_without_activation(&window)
    }) {
        log_cleanup(retire(&app, active, true).await);
        return Err(error);
    }
    *surface = Some(active);
    Ok(())
}

fn same_window(surface: &Surface, window: &Weak<WebviewWindow>) -> bool {
    Weak::ptr_eq(&Arc::downgrade(&surface.window), window)
}

fn relay_focus_release(app: &AppHandle, window: Weak<WebviewWindow>) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<OverlayState>();
        let mut surface = state.0.lock().await;
        let Some(active) = surface
            .as_ref()
            .filter(|active| same_window(active, &window))
        else {
            return;
        };
        let window = active.window.clone();
        let owner = active.owner.clone();
        if let Err(error) = on_main(&app, move || {
            apply_native_input(&window, Input::PassThrough)
        }) {
            log::warn!("Native overlay could not release input: {error:?}");
            log_cleanup(retire(&app, surface.take().unwrap(), true).await);
            return;
        }
        log_cleanup(app.emit_to(owner, FOCUS_RELEASED, ()));
        log_cleanup(app.emit_to(LABEL, FOCUS_RELEASED, ()));
    });
}

pub(super) async fn set_bounds(owner: WebviewWindow, bounds: [f64; 4]) -> Result<(), OverlayError> {
    if !valid_bounds(bounds) {
        return Err(OverlayError::InvalidBounds);
    }
    let app = owner.app_handle();
    let state = app.state::<OverlayState>();
    let mut surface = state.0.lock().await;
    let active = surface
        .as_ref()
        .filter(|active| active.owned_by(&owner))
        .ok_or(OverlayError::SurfaceUnavailable)?;
    let window = active.window.clone();
    let result = on_main(app, move || position(&window, bounds));
    if result.is_err() {
        log_cleanup(retire(app, surface.take().unwrap(), true).await);
    }
    result
}

pub(super) async fn ready(window: WebviewWindow) -> Result<(), OverlayError> {
    let app = window.app_handle().clone();
    let state = app.state::<OverlayState>();
    let mut surface = state.0.lock().await;
    let active = surface.as_mut().ok_or(OverlayError::SurfaceUnavailable)?;
    let active_window = active.window.clone();
    let already_ready = active.ready;
    let result = on_main(&app, move || {
        // Tauri window equality uses labels. Resolve both native handles on main.
        Ok(acknowledge_paint(
            &window,
            active_window.as_ref(),
            |window| window.ns_window().ok(),
            |window| {
                if already_ready {
                    Ok(())
                } else {
                    desktop_panel::reveal_after_paint(window)
                }
            },
        ))
    })?;
    match result {
        Ok(()) => {
            active.ready = true;
            Ok(())
        }
        Err(PaintError::SurfaceUnavailable) => Err(OverlayError::SurfaceUnavailable),
        Err(PaintError::Reveal(error)) => {
            log_cleanup(retire(&app, surface.take().unwrap(), true).await);
            Err(OverlayError::NativeFailure(error))
        }
    }
}

pub(super) async fn set_input(owner: WebviewWindow, input: String) -> Result<(), OverlayError> {
    let input = match input.as_str() {
        "pass_through" => Input::PassThrough,
        "pointer" => Input::Pointer,
        "keyboard" => Input::Keyboard,
        _ => return Err(OverlayError::InvalidInput),
    };
    let app = owner.app_handle();
    let state = app.state::<OverlayState>();
    let mut surface = state.0.lock().await;
    let active = surface
        .as_ref()
        .filter(|active| active.owned_by(&owner))
        .ok_or(OverlayError::SurfaceUnavailable)?;
    if !active.ready && input != Input::PassThrough {
        return Err(OverlayError::NotReady);
    }
    let window = active.window.clone();
    let result = on_main(app, move || apply_native_input(&window, input));
    if result.is_err() {
        log_cleanup(retire(app, surface.take().unwrap(), true).await);
    }
    result
}

pub(super) async fn close(owner: WebviewWindow) -> Result<(), OverlayError> {
    let app = owner.app_handle();
    let state = app.state::<OverlayState>();
    let mut surface = state.0.lock().await;
    match surface.as_ref() {
        Some(active) if active.owned_by(&owner) => retire(app, surface.take().unwrap(), true).await,
        Some(_) => Err(OverlayError::SurfaceUnavailable),
        None => Ok(()),
    }
}

async fn retire(
    app: &AppHandle,
    surface: Surface,
    destroy_window: bool,
) -> Result<(), OverlayError> {
    let Surface {
        window, shortcut, ..
    } = surface;
    let cleanup = on_main(app, move || {
        if destroy_window {
            destroy(&window)
        } else {
            window.app_handle().remove_webview_panel(LABEL);
            Ok(())
        }
    });
    let app = app.clone();
    let unregister = tauri::async_runtime::spawn_blocking(move || {
        app.state::<GlobalShortcut<tauri::Wry>>()
            .unregister(shortcut)
            .map_err(|error| OverlayError::ShortcutRemovalFailed(error.to_string()))
    })
    .await
    .map_err(|error| OverlayError::ShortcutRemovalFailed(error.to_string()))
    .and_then(|result| result);
    if cleanup.is_err() {
        log_cleanup(unregister);
        cleanup
    } else {
        unregister
    }
}

pub(crate) fn owner_destroyed(app: &AppHandle, label: &str) {
    if label == LABEL {
        return;
    }
    let app = app.clone();
    let label = label.to_owned();
    tauri::async_runtime::spawn(async move {
        let state = app.state::<OverlayState>();
        let mut surface = state.0.lock().await;
        if surface.as_ref().is_some_and(|active| active.owner == label) {
            log_cleanup(retire(&app, surface.take().unwrap(), true).await);
        }
    });
}
