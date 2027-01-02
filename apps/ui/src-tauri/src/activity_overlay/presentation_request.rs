//! Requests are inputs for the renderer's presentation reducer, never native presentation decisions.
use super::{ActivityOverlayState, OVERLAY_WINDOW_LABEL};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum RequestedState { Rest, Open, Pinned }
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentationRequest {
    state: RequestedState,
    focus: bool,
    preserve_pin: bool,
}

#[tauri::command]
pub fn desktop_activity_overlay_request_presentation<R: Runtime>(app: AppHandle<R>, state: State<'_, ActivityOverlayState>,
    requested_state: RequestedState) -> Result<(), String> {
    request_presentation(&app, state.inner(), PresentationRequest {
        state: requested_state, focus: requested_state != RequestedState::Rest, preserve_pin: false,
    })
}

pub(crate) fn open_from_shortcut(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<ActivityOverlayState>();
        if let Err(error) = request_presentation(&app, state.inner(), PresentationRequest {
            state: RequestedState::Open, focus: true, preserve_pin: true,
        }) {
            log::warn!("Could not open notch from shortcut: {error}");
        }
    });
}

fn request_presentation<R: Runtime>(
    app: &AppHandle<R>, state: &ActivityOverlayState, request: PresentationRequest,
) -> Result<(), String> {
    // The hidden webview can still be opening or loading when an Action first asks for it. Its
    // listener drains the same pending input on startup, so the first request is not lost.
    let (always_on_top, already_open) = {
        let mut guard = state.0.lock().map_err(|_| "Overlay state poisoned")?;
        if crate::menu_bar::is_active(app)
            || guard.last_sync_payload.as_ref().is_some_and(|payload| !payload.policy.enabled) {
            return Ok(());
        }
        guard.presentation_request = Some(request);
        guard.presentation_keyboard_pending = request.focus;
        (guard.last_sync_payload.as_ref().map(|payload| payload.policy.always_on_top).unwrap_or(true),
            guard.native_visible && guard.present.is_some_and(|present| present.surface.is_open()))
    };
    let window = super::window_lifecycle::ensure_overlay_window(app, state, always_on_top)?;
    if already_open {
        if let Some(window) = window.as_ref() {
            let pending = {
                let mut guard = state.0.lock().map_err(|_| "Overlay state poisoned")?;
                std::mem::take(&mut guard.presentation_keyboard_pending)
            };
            if pending {
                super::window_lifecycle::focus_presentation(window);
            }
        }
    }
    app.emit_to(OVERLAY_WINDOW_LABEL, "activityOverlay://presentation", request).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn desktop_activity_overlay_take_presentation_request(state: State<'_, ActivityOverlayState>) -> Result<Option<PresentationRequest>, String> {
    Ok(state.0.lock().map_err(|_| "Overlay state poisoned")?.presentation_request.take())
}

#[tauri::command]
pub fn desktop_activity_overlay_set_keyboard_wanted<R: Runtime>(app: AppHandle<R>, wanted: bool) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        super::window_lifecycle::set_keyboard_wanted(&window, wanted)?;
    }
    Ok(())
}
