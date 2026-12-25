use super::{PET_OVERLAY_WINDOW_LABEL, PET_OVERLAY_WINDOW_ROUTE};
use crate::pet_overlay::placement::{
    resolve_pet_overlay_parking_position, DesktopPetOverlayMonitorRect, DesktopPetOverlayPosition,
    Rect,
};
use tauri::utils::config::Color;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, Runtime, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DesktopPetOverlayMacMouseSettings {
    pub(crate) accept_first_mouse: bool,
    pub(crate) accepts_mouse_moved_events: bool,
}

pub(crate) fn resolve_pet_overlay_macos_mouse_settings(
    is_macos: bool,
) -> Option<DesktopPetOverlayMacMouseSettings> {
    if !is_macos {
        return None;
    }

    Some(DesktopPetOverlayMacMouseSettings {
        accept_first_mouse: true,
        accepts_mouse_moved_events: true,
    })
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct DesktopPetOverlayWindowSpec {
    pub label: &'static str,
    pub route: &'static str,
    pub title: &'static str,
    pub transparent: bool,
    pub visible: bool,
    pub decorations: bool,
    pub resizable: bool,
    pub skip_taskbar: bool,
    pub always_on_top: bool,
    pub background_color: Option<Color>,
}

pub(crate) fn build_pet_overlay_window_spec(always_on_top: bool) -> DesktopPetOverlayWindowSpec {
    DesktopPetOverlayWindowSpec {
        label: PET_OVERLAY_WINDOW_LABEL,
        route: PET_OVERLAY_WINDOW_ROUTE,
        title: "Happier Pet Overlay",
        transparent: true,
        visible: false,
        decorations: false,
        resizable: false,
        skip_taskbar: true,
        always_on_top,
        background_color: Some(Color(0, 0, 0, 0)),
    }
}

pub(crate) fn resolve_pet_overlay_ignore_cursor_events(input_locked: bool) -> bool {
    input_locked
}

fn monitor_logical_geometry(monitor: &tauri::Monitor, fallback_scale_factor: f64) -> (Rect, f64) {
    let scale_factor = if monitor.scale_factor().is_finite() && monitor.scale_factor() > 0.000_1 {
        monitor.scale_factor()
    } else {
        fallback_scale_factor.max(0.000_1)
    };
    let rect = Rect {
        x: monitor.position().x as f64 / scale_factor,
        y: monitor.position().y as f64 / scale_factor,
        width: monitor.size().width as f64 / scale_factor,
        height: monitor.size().height as f64 / scale_factor,
    };
    (rect, scale_factor)
}

fn resolve_pet_overlay_monitor_id(monitor: &tauri::Monitor) -> String {
    let name = monitor
        .name()
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or("display");
    format!(
        "{}@{},{}:{}x{}:{:.4}",
        name,
        monitor.position().x,
        monitor.position().y,
        monitor.size().width,
        monitor.size().height,
        monitor.scale_factor(),
    )
}

fn monitor_to_overlay_monitor_rect(
    monitor: &tauri::Monitor,
    fallback_scale_factor: f64,
) -> DesktopPetOverlayMonitorRect {
    let (rect, scale) = monitor_logical_geometry(monitor, fallback_scale_factor);
    DesktopPetOverlayMonitorRect {
        id: resolve_pet_overlay_monitor_id(monitor),
        rect,
        scale,
    }
}

pub(crate) fn resolve_pet_overlay_available_monitor_rects<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
) -> Vec<DesktopPetOverlayMonitorRect> {
    let overlay_scale_factor = overlay_window.scale_factor().unwrap_or(1.0).max(0.000_1);
    let monitors = overlay_window
        .available_monitors()
        .or_else(|_| app.available_monitors())
        .unwrap_or_default();

    monitors
        .into_iter()
        .map(|monitor| monitor_to_overlay_monitor_rect(&monitor, overlay_scale_factor))
        .collect()
}

pub(crate) fn resolve_pet_overlay_monitor_rect_with_id<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
    preferred_monitor_id: Option<&str>,
) -> DesktopPetOverlayMonitorRect {
    let available = resolve_pet_overlay_available_monitor_rects(app, overlay_window);
    if let Some(preferred_monitor_id) = preferred_monitor_id {
        if let Some(monitor) = available
            .iter()
            .find(|monitor| monitor.id == preferred_monitor_id)
        {
            return monitor.clone();
        }
    }

    let (rect, scale) = resolve_pet_overlay_monitor_geometry(app, overlay_window);
    DesktopPetOverlayMonitorRect {
        id: "current".to_string(),
        rect,
        scale,
    }
}

fn resolve_pet_overlay_monitor_geometry<R: Runtime>(
    app: &AppHandle<R>,
    overlay_window: &WebviewWindow<R>,
) -> (Rect, f64) {
    let overlay_scale_factor = overlay_window.scale_factor().unwrap_or(1.0).max(0.000_1);
    let from_overlay_current = overlay_window
        .current_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor_logical_geometry(&monitor, overlay_scale_factor));
    let from_overlay_primary = overlay_window
        .primary_monitor()
        .ok()
        .flatten()
        .map(|monitor| monitor_logical_geometry(&monitor, overlay_scale_factor));

    let from_main = app.get_webview_window("main").and_then(|main| {
        let main_scale_factor = main
            .scale_factor()
            .unwrap_or(overlay_scale_factor)
            .max(0.000_1);
        main.current_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor_logical_geometry(&monitor, main_scale_factor))
    });
    let from_main_primary = app.get_webview_window("main").and_then(|main| {
        let main_scale_factor = main
            .scale_factor()
            .unwrap_or(overlay_scale_factor)
            .max(0.000_1);
        main.primary_monitor()
            .ok()
            .flatten()
            .map(|monitor| monitor_logical_geometry(&monitor, main_scale_factor))
    });

    from_overlay_current
        .or(from_main)
        .or(from_overlay_primary)
        .or(from_main_primary)
        .unwrap_or((Rect {
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
        }, overlay_scale_factor))
}

/// `None` while the window is still opening; the newest state is applied once it exists.
pub(crate) fn ensure_pet_overlay_window<R: Runtime>(
    app: &AppHandle<R>,
    always_on_top: bool,
) -> Result<Option<WebviewWindow<R>>, String> {
    let state = app.state::<super::DesktopPetOverlayState>().inner().clone();
    let window = state.0.window.clone().window_or_open(
        app,
        PET_OVERLAY_WINDOW_LABEL,
        move |app| build_pet_overlay_window(app, always_on_top),
        move |app, opened| {
            if let Err(error) = opened.and_then(|()| super::apply_latest_pet_overlay_state(app, &state)) {
                log::warn!("Pet overlay window could not open: {error}");
            }
        },
    );
    let Some(window) = window else {
        return Ok(None);
    };
    let _ = window.set_always_on_top(always_on_top);
    let _ = window.set_visible_on_all_workspaces(true);
    apply_pet_overlay_macos_mouse_settings(&window)?;
    // The route is supplied during creation. Avoid reading WKWebView.URL()
    // while the hidden webview may still be loading its initial document.
    Ok(Some(window))
}

fn build_pet_overlay_window<R: Runtime>(
    app: &AppHandle<R>,
    always_on_top: bool,
) -> Result<WebviewWindow<R>, String> {
    let spec = build_pet_overlay_window_spec(always_on_top);
    let builder = crate::web_resource_response::configure(WebviewWindowBuilder::new(app, spec.label, WebviewUrl::App(spec.route.into())))
        .title(spec.title)
        .decorations(spec.decorations)
        .resizable(spec.resizable)
        .always_on_top(spec.always_on_top)
        .visible_on_all_workspaces(true)
        .transparent(spec.transparent)
        .visible(spec.visible)
        .skip_taskbar(spec.skip_taskbar);

    #[cfg(target_os = "macos")]
    let builder = if let Some(settings) = resolve_pet_overlay_macos_mouse_settings(true) {
        builder.accept_first_mouse(settings.accept_first_mouse)
    } else {
        builder
    };

    let window = builder.build().map_err(|error| error.to_string())?;

    window
        .set_background_color(spec.background_color)
        .map_err(|error| error.to_string())?;
    Ok(window)
}

#[cfg(target_os = "macos")]
fn apply_pet_overlay_macos_mouse_settings<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let Some(settings) = resolve_pet_overlay_macos_mouse_settings(true) else {
        return Ok(());
    };
    let ns_window_ptr = window.ns_window().map_err(|error| error.to_string())?;
    let ns_window: &objc2_app_kit::NSWindow = unsafe { &*ns_window_ptr.cast() };
    ns_window.setAcceptsMouseMovedEvents(settings.accepts_mouse_moved_events);
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn apply_pet_overlay_macos_mouse_settings<R: Runtime>(
    _window: &WebviewWindow<R>,
) -> Result<(), String> {
    Ok(())
}

pub(crate) fn park_pet_overlay_window_offscreen<R: Runtime>(
    app: &AppHandle<R>,
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let (monitor, scale) = resolve_pet_overlay_monitor_geometry(app, window);
    let parking = resolve_pet_overlay_parking_position(monitor);
    set_pet_overlay_window_frame(window, parking, 1.0, 1.0, scale)?;
    show_pet_overlay_window_if_hidden(window)
}

pub(crate) fn show_pet_overlay_window_if_hidden<R: Runtime>(
    window: &WebviewWindow<R>,
) -> Result<(), String> {
    let is_visible = window.is_visible().map_err(|error| error.to_string())?;
    if should_show_pet_overlay_window(is_visible) {
        crate::desktop_panel::show_without_activation(window)?;
    }
    Ok(())
}

fn should_show_pet_overlay_window(is_visible: bool) -> bool {
    !is_visible
}

/// What an existing pet window does while the pet is not on screen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum InactivePetOverlayWindowAction {
    /// Pet still enabled but momentarily not shown: keep the loaded webview parked.
    Park,
    /// Pet turned off: nobody consumes the full-bundle webview, so unload it.
    Close,
}

pub(crate) fn resolve_inactive_pet_overlay_window_action(
    enabled: bool,
) -> InactivePetOverlayWindowAction {
    if enabled {
        InactivePetOverlayWindowAction::Park
    } else {
        InactivePetOverlayWindowAction::Close
    }
}

pub(crate) fn set_pet_overlay_window_frame<R: Runtime>(
    window: &WebviewWindow<R>,
    position: DesktopPetOverlayPosition,
    width: f64,
    height: f64,
    monitor_scale: f64,
) -> Result<(), String> {
    let position = LogicalPosition::new(position.x, position.y);
    let size = LogicalSize::new(width.max(1.0), height.max(1.0));
    // The retained Windows host may still have the previous monitor's DPI.
    #[cfg(target_os = "windows")]
    let (position, size) = (
        position.to_physical::<i32>(monitor_scale),
        size.to_physical::<u32>(monitor_scale),
    );
    #[cfg(target_os = "windows")]
    {
        window.set_position(position).map_err(|error| error.to_string())?;
        window.set_size(size).map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = monitor_scale;
        window.set_size(size).map_err(|error| error.to_string())?;
        window.set_position(position).map_err(|error| error.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::PathBuf};

    #[test]
    fn pet_overlay_window_spec_is_hidden_transparent_and_taskbarless() {
        let spec = build_pet_overlay_window_spec(true);

        assert_eq!(spec.label, "pet_overlay");
        assert_eq!(spec.route, "/desktop/pet-overlay?desktopPetOverlayWindow=1",);
        assert!(spec.transparent);
        assert!(!spec.visible);
        assert!(!spec.decorations);
        assert!(!spec.resizable);
        assert!(spec.skip_taskbar);
        assert!(spec.always_on_top);
        assert_eq!(spec.background_color, Some(Color(0, 0, 0, 0)));
    }

    #[test]
    fn pet_overlay_window_joins_all_macos_spaces_when_visible() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay")
            .join("window_lifecycle.rs");
        let source = fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read monitor lifecycle source {}: {error}",
                source_path.display()
            )
        });

        let production_source = source
            .split("#[cfg(test)]")
            .next()
            .expect("source should contain production code before tests");

        assert!(
            production_source.contains(".visible_on_all_workspaces(true)"),
            "new pet overlay windows should join all macOS Spaces",
        );
        assert!(
            production_source.contains("set_visible_on_all_workspaces(true)"),
            "reused pet overlay windows should re-assert all-Spaces visibility",
        );
    }

    #[test]
    fn input_locked_overlay_ignores_cursor_events_for_click_through() {
        assert!(resolve_pet_overlay_ignore_cursor_events(true));
        assert!(!resolve_pet_overlay_ignore_cursor_events(false));
    }

    #[test]
    fn turned_off_pet_unloads_its_window_while_a_hidden_enabled_pet_stays_parked() {
        assert_eq!(
            resolve_inactive_pet_overlay_window_action(false),
            InactivePetOverlayWindowAction::Close,
        );
        assert_eq!(
            resolve_inactive_pet_overlay_window_action(true),
            InactivePetOverlayWindowAction::Park,
        );
    }

    #[test]
    fn macos_pet_overlay_accepts_first_mouse_and_mouse_moved_events() {
        assert_eq!(
            resolve_pet_overlay_macos_mouse_settings(true),
            Some(DesktopPetOverlayMacMouseSettings {
                accept_first_mouse: true,
                accepts_mouse_moved_events: true,
            }),
        );
        assert_eq!(resolve_pet_overlay_macos_mouse_settings(false), None);
    }

    #[test]
    fn monitor_resolution_prefers_current_monitor_before_primary_monitor_fallback() {
        let source_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("src")
            .join("pet_overlay")
            .join("window_lifecycle.rs");
        let source = fs::read_to_string(&source_path).unwrap_or_else(|error| {
            panic!(
                "failed to read monitor lifecycle source {}: {error}",
                source_path.display()
            )
        });

        let overlay_current = source
            .find("overlay_window\n        .current_monitor()")
            .expect("overlay current monitor lookup should exist");
        let main_current = source
            .find("main.current_monitor()")
            .expect("main current monitor lookup should exist");
        let overlay_primary = source
            .find("overlay_window.primary_monitor()")
            .expect("overlay primary monitor fallback should exist");
        let main_primary = source
            .find("main.primary_monitor()")
            .expect("main primary monitor fallback should exist");

        assert!(
            overlay_current < overlay_primary,
            "overlay current monitor should be consulted before overlay primary monitor fallback",
        );
        assert!(
            main_current < main_primary,
            "main current monitor should be consulted before main primary monitor fallback",
        );
        assert!(
            overlay_current < main_primary,
            "overlay current monitor should be part of the first resolution tier before primary fallback",
        );
    }
}
