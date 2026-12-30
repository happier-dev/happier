//! The tray: the Happier mark in the menu bar / notification area, and its native menu.
//!
//! One menu builder for every source (R16 c). The web UI pushes its facts while it runs
//! (`desktop_set_tray_state`); in menu-bar mode `crate::menu_bar` reads the background services
//! natively through the existing status system task. Both only update the one [`TrayMenuModel`];
//! [`rebuild_menu`] renders it from [`model::build_menu_entries`].

#[cfg(desktop)]
pub(crate) mod model;
#[cfg(desktop)]
mod recording;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(desktop)]
pub(crate) use recording::{recording_changed, recording_control};

#[cfg(desktop)]
use std::path::PathBuf;
#[cfg(desktop)]
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};

#[cfg(desktop)]
use serde::Deserialize;
#[cfg(desktop)]
use serde_json::Value;
#[cfg(desktop)]
use tauri::{
    image::Image,
    menu::{
        CheckMenuItemBuilder, IconMenuItemBuilder, IsMenuItem, Menu, MenuItemBuilder, MenuItemKind,
        PredefinedMenuItem, Submenu,
    },
    tray::{MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Manager,
};

#[cfg(desktop)]
use crate::menu_bar::policy::{parse_persisted_tray_state, PersistedTrayState};
#[cfg(desktop)]
use model::{
    build_menu_entries, status_dot_rgba, AutostartMode, MenuEntry, MenuPlatform, ServiceList,
    ServiceRow, ServiceState, TrayLabels, TrayMenuModel, UpdatesItem, STATUS_DOT_IMAGE_PX,
};

#[cfg(desktop)]
const TRAY_ICON_ID: &str = "main";
/// The tray shows only the Happier mark; status lives in the menu it opens, so the icon never
/// grows a title except for the active recording timer. macOS gets a template image the menu bar tints for light and dark bars
/// (tray-icon draws it 18pt tall; 36px is its @2x). Windows and Linux get 32px images picked by the
/// tray's own theme: the full-colour mark on a light tray, a white silhouette on a dark one, where
/// the dark bag would vanish. All are rendered from `icons/AppIcon.icon/Assets/*.svg` by
/// `node scripts/generateDesktopIcons.mjs`.
#[cfg(target_os = "macos")]
const TRAY_ICON: Image<'static> = tauri::include_image!("./icons/tray/tray-template.png");
#[cfg(all(desktop, not(target_os = "macos")))]
const TRAY_ICON_FOR_LIGHT_TRAY: Image<'static> = tauri::include_image!("./icons/tray/tray.png");
#[cfg(all(desktop, not(target_os = "macos")))]
const TRAY_ICON_FOR_DARK_TRAY: Image<'static> = tauri::include_image!("./icons/tray/tray-dark.png");
#[cfg(desktop)]
const TRAY_TOOLTIP: &str = "Happier";
/// What the web UI last told the native side (labels, task params, Updates item, relay names).
#[cfg(desktop)]
const PERSISTED_TRAY_STATE_FILE: &str = "tray-state.json";

/// The one tray model and what the web UI persisted for native use.
/// Field `.0` guards in-memory state only (never held across disk I/O);
/// field `.1` serializes disk persistence of `tray-state.json` (lock order: `.1` -> `.0`);
/// field `.2` coalesces background persistence flushes onto one `spawn_blocking` drain;
/// field `.3` coalesces native menu rebuild requests so bursts rebuild the OS menu once.
#[cfg(desktop)]
pub struct TrayState(Mutex<TrayStateInner>, Mutex<()>, AtomicBool, AtomicBool);

#[cfg(desktop)]
struct TrayStateInner {
    model: TrayMenuModel,
    persisted: PersistedTrayState,
    persisted_path: Option<PathBuf>,
    persisted_revision: u64,
    written_revision: u64,
    recording_clock: Option<recording::RecordingClock>,
    recording_elapsed: Option<tauri::menu::MenuItem<tauri::Wry>>,
}

#[cfg(desktop)]
impl TrayState {
    fn load(app: &AppHandle) -> Self {
        let persisted_path = app
            .path()
            .app_data_dir()
            .ok()
            .map(|dir| dir.join(PERSISTED_TRAY_STATE_FILE));
        let bytes = persisted_path
            .as_ref()
            .and_then(|path| std::fs::read(path).ok());
        let persisted = parse_persisted_tray_state(bytes.as_deref());
        let mut model = TrayMenuModel::new(MenuPlatform::current());
        model.labels = persisted.labels.clone();
        model.updates = persisted.updates.clone();
        model.start_at_login = persisted
            .service_autostart
            .map(|mode| mode == AutostartMode::AtLogin);
        Self(
            Mutex::new(TrayStateInner {
                model,
                persisted,
                persisted_path,
                persisted_revision: 0,
                written_revision: 0,
                recording_clock: None,
                recording_elapsed: None,
            }),
            Mutex::new(()),
            AtomicBool::new(false),
            AtomicBool::new(false),
        )
    }

    fn has_pending_persisted_write(&self) -> bool {
        self.0
            .lock()
            .map(|inner| inner.written_revision != inner.persisted_revision)
            .unwrap_or(false)
    }

    fn claim_persisted_flush(&self) -> bool {
        self.2
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_ok()
    }

    fn release_persisted_flush(&self) {
        self.2.store(false, Ordering::Release);
    }

    fn claim_menu_rebuild(&self) -> bool {
        !self.3.swap(true, Ordering::AcqRel)
    }

    fn clear_menu_rebuild_pending(&self) {
        self.3.store(false, Ordering::Release);
    }

    fn flush_persisted_with(
        &self,
        mut write: impl FnMut(&std::path::Path, &PersistedTrayState) -> bool,
    ) {
        let Ok(_io_guard) = self.1.lock() else {
            return;
        };
        loop {
            let pending = {
                let Ok(inner) = self.0.lock() else {
                    return;
                };
                if inner.written_revision == inner.persisted_revision {
                    return;
                }
                let Some(path) = inner.persisted_path.clone() else {
                    return;
                };
                (path, inner.persisted.clone(), inner.persisted_revision)
            };
            let (path, snapshot, revision) = pending;
            if !write(&path, &snapshot) {
                return;
            }
            let Ok(mut inner) = self.0.lock() else {
                return;
            };
            inner.written_revision = inner.written_revision.max(revision);
            if inner.written_revision == inner.persisted_revision {
                return;
            }
        }
    }
}

/// The status task's params as the web UI builds them, once it has run (else `None`).
#[cfg(desktop)]
pub(crate) fn native_task_params(app: &AppHandle) -> Option<Value> {
    let state = app.try_state::<TrayState>()?;
    let inner = state.0.lock().ok()?;
    inner.persisted.task_params.clone()
}

/// Last proven login mode, also available before a rebuilt webview has read status.
#[cfg(desktop)]
pub(crate) fn persisted_service_autostart(app: &AppHandle) -> Option<AutostartMode> {
    let state = app.try_state::<TrayState>()?;
    let inner = state.0.lock().ok()?;
    inner.persisted.service_autostart
}

#[cfg(desktop)]
fn schedule_persisted_flush_with(
    state: &TrayState,
    spawn: impl FnOnce(),
) -> bool {
    if !state.has_pending_persisted_write() || !state.claim_persisted_flush() {
        return false;
    }
    spawn();
    true
}

#[cfg(desktop)]
fn drain_persisted_flush_with(
    state: &TrayState,
    mut write: impl FnMut(&std::path::Path, &PersistedTrayState) -> bool,
) {
    loop {
        state.flush_persisted_with(&mut write);
        state.release_persisted_flush();
        // Close the check-then-clear race: if a new revision landed after flush exited
        // and before release, reclaim and drain it rather than leaving it unwritten.
        if !state.has_pending_persisted_write() || !state.claim_persisted_flush() {
            return;
        }
    }
}

#[cfg(desktop)]
fn schedule_persisted_flush(app: &AppHandle) {
    let Some(state) = app.try_state::<TrayState>() else {
        return;
    };
    let handle = app.clone();
    schedule_persisted_flush_with(&state, move || {
        tauri::async_runtime::spawn_blocking(move || {
            let Some(state) = handle.try_state::<TrayState>() else {
                return;
            };
            drain_persisted_flush_with(&state, write_persisted_state);
        });
    });
}

#[cfg(desktop)]
fn mark_service_autostart_dirty(state: &TrayState, mode: Option<AutostartMode>) -> bool {
    let Ok(mut inner) = state.0.lock() else {
        return false;
    };
    let mut persisted = inner.persisted.clone();
    persisted.observe_service_autostart(mode);
    if persisted != inner.persisted {
        inner.persisted = persisted;
        inner.persisted_revision = inner.persisted_revision.wrapping_add(1);
        true
    } else {
        false
    }
}

#[cfg(desktop)]
fn persist_service_autostart_with(
    state: &TrayState,
    mode: Option<AutostartMode>,
    write: impl FnMut(&std::path::Path, &PersistedTrayState) -> bool,
) {
    if mark_service_autostart_dirty(state, mode) {
        state.flush_persisted_with(write);
    }
}

#[cfg(desktop)]
pub(crate) fn persist_service_autostart(app: &AppHandle, mode: Option<AutostartMode>) {
    let Some(state) = app.try_state::<TrayState>() else {
        return;
    };
    if mark_service_autostart_dirty(&state, mode) {
        schedule_persisted_flush(app);
    }
}

#[cfg(desktop)]
pub(crate) fn labels(app: &AppHandle) -> TrayLabels {
    app.try_state::<TrayState>()
        .and_then(|state| state.0.lock().ok().map(|inner| inner.model.labels.clone()))
        .unwrap_or_default()
}

/// The login-start setting as the tray last knew it (`None` = unknown).
#[cfg(desktop)]
pub(crate) fn start_at_login(app: &AppHandle) -> Option<bool> {
    let state = app.try_state::<TrayState>()?;
    let inner = state.0.lock().ok()?;
    inner.model.start_at_login
}

/// Whether some service the app manages is known to run (`None` = unknown).
#[cfg(desktop)]
pub(crate) fn app_managed_service_running(app: &AppHandle) -> Option<bool> {
    let state = app.try_state::<TrayState>()?;
    let inner = state.0.lock().ok()?;
    inner.model.app_managed_service_running()
}

#[cfg(desktop)]
pub(crate) fn service_server_id(app: &AppHandle, relay_url: &str) -> Option<String> {
    let state = app.try_state::<TrayState>()?;
    let inner = state.0.lock().ok()?;
    let ServiceList::Listed { rows, .. } = &inner.model.services else {
        return None;
    };
    rows.iter()
        .find(|row| row.relay_url == relay_url)
        .and_then(|row| row.service_server_id.clone())
}

/// The relay's display name: the web UI's, else its host.
#[cfg(desktop)]
pub(crate) fn relay_display_name(app: &AppHandle, relay_url: &str) -> String {
    app.try_state::<TrayState>()
        .and_then(|state| {
            state
                .0
                .lock()
                .ok()
                .and_then(|inner| inner.persisted.relay_names.get(relay_url).cloned())
        })
        .unwrap_or_else(|| model::relay_host(relay_url))
}

/// Updates the one model and re-renders the menu.
#[cfg(desktop)]
pub(crate) fn set_capture_shortcuts(app: &AppHandle, capture: Option<String>, recording: Option<String>) {
    let Some(state) = app.try_state::<TrayState>() else { return; };
    {
        let Ok(mut inner) = state.0.lock() else { return; };
        if !inner.model.set_capture_shortcuts(capture, recording) { return; }
    }
    request_menu_rebuild(app);
}

#[cfg(desktop)]
fn update_model_with(
    state: &TrayState,
    change: impl FnOnce(&mut TrayMenuModel),
    mut on_rebuild: impl FnMut(),
) {
    let changed = {
        let Ok(mut inner) = state.0.lock() else {
            return;
        };
        let inner = &mut *inner;
        let previous = inner.model.clone();
        change(&mut inner.model);
        name_rows(&mut inner.model.services, &inner.persisted.relay_names);
        inner.model != previous
    };
    if changed {
        on_rebuild();
    }
}

#[cfg(desktop)]
pub(crate) fn update_model(app: &AppHandle, change: impl FnOnce(&mut TrayMenuModel)) {
    let Some(state) = app.try_state::<TrayState>() else {
        return;
    };
    update_model_with(&state, change, || request_menu_rebuild(app));
}

/// Rows a native read produced carry no name; the web UI's last one stands in.
#[cfg(desktop)]
fn name_rows(services: &mut ServiceList, names: &std::collections::BTreeMap<String, String>) {
    if let ServiceList::Listed { rows, .. } = services {
        for row in rows.iter_mut() {
            if row.name.is_none() {
                row.name = names.get(&row.relay_url).cloned();
            }
        }
    }
}

#[cfg(desktop)]
#[allow(dead_code)]
pub fn register(app: &mut App) -> tauri::Result<()> {
    register_handle(app.handle())
}

#[cfg(desktop)]
pub fn register_handle(app: &AppHandle) -> tauri::Result<()> {
    let state = TrayState::load(app);
    let initial_model = state
        .0
        .lock()
        .map(|inner| inner.model.clone())
        .unwrap_or_else(|_| TrayMenuModel::new(MenuPlatform::current()));
    app.manage(state);

    #[cfg(target_os = "macos")]
    let icon = TRAY_ICON;
    #[cfg(target_os = "windows")]
    let icon = tray_icon_for(windows_tray_theme());
    // The portal answers asynchronously; until it does the theme is unknown.
    #[cfg(target_os = "linux")]
    let icon = tray_icon_for(TrayThemeSignal::FreedesktopColorScheme(None));

    // Every platform opens the menu on click (Linux can only ever do that). The pointer reaching
    // or pressing the icon is the closest macOS and Windows come to "the menu is opening", so in
    // menu-bar mode it refreshes the services (throttled); AppIndicator reports neither.
    TrayIconBuilder::with_id(TRAY_ICON_ID)
        .icon(icon)
        .icon_as_template(true)
        .tooltip(TRAY_TOOLTIP)
        .menu(&build_native_menu(app, &initial_model)?)
        .show_menu_on_left_click(true)
        .on_tray_icon_event(|tray, event| {
            if matches!(event, TrayIconEvent::Click {
                button: tauri::tray::MouseButton::Left, button_state: MouseButtonState::Up, ..
            }) {
                let recording = tray.app_handle().try_state::<TrayState>()
                    .and_then(|state| state.0.lock().ok().and_then(|inner| inner.model.recording));
                if recording.is_some_and(|recording| recording.can_stop()) {
                    if let Some(action) = crate::menu::ids::resolve_desktop_menu_action(crate::menu::ids::RECORDING_ELAPSED_MENU_ID) {
                        recording::recording_control(tray.app_handle(), action);
                    }
                    return;
                }
            }
            let pointer = matches!(event, TrayIconEvent::Enter { .. })
                || matches!(
                    event,
                    TrayIconEvent::Click {
                        button_state: MouseButtonState::Down,
                        ..
                    }
                );
            if pointer {
                crate::menu_bar::on_tray_pointer(tray.app_handle());
            }
        })
        .build(app)?;

    // Windows follows the taskbar theme through the main window's events, hooked by
    // `window_chrome::configure_main_window` each time that window is created.
    #[cfg(target_os = "linux")]
    follow_tray_theme(app);

    Ok(())
}

#[cfg(all(desktop, not(target_os = "macos")))]
use model::{tray_is_light, TrayThemeSignal};

#[cfg(all(desktop, not(target_os = "macos")))]
fn tray_icon_for(signal: TrayThemeSignal) -> Image<'static> {
    if tray_is_light(signal) {
        TRAY_ICON_FOR_LIGHT_TRAY
    } else {
        TRAY_ICON_FOR_DARK_TRAY
    }
}

#[cfg(all(desktop, not(target_os = "macos")))]
fn set_tray_icon_for(app: &AppHandle, signal: TrayThemeSignal) {
    let Some(tray) = app.tray_by_id(TRAY_ICON_ID) else {
        return;
    };
    if let Err(error) = tray.set_icon(Some(tray_icon_for(signal))) {
        log::warn!("failed to switch the tray icon to the tray theme: {error}");
    }
}

#[cfg(target_os = "windows")]
fn windows_tray_theme() -> TrayThemeSignal {
    let value = windows_registry::CURRENT_USER
        .open(r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize")
        .and_then(|key| key.get_u32("SystemUsesLightTheme"))
        .inspect_err(|error| log::info!("tray theme unknown, using the dark-tray icon: {error}"))
        .ok();
    TrayThemeSignal::WindowsSystemUsesLightTheme(value)
}

/// With no main webview, existing pointer demand replaces the absent window theme observer.
#[cfg(target_os = "windows")]
pub(crate) fn refresh_tray_theme_on_pointer(app: &AppHandle, main_webview_exists: bool) {
    if let Some(signal) = model::sample_tray_theme_on_pointer(
        MenuPlatform::current(),
        main_webview_exists,
        windows_tray_theme,
    ) {
        set_tray_icon_for(app, signal);
    }
}

/// Re-reads taskbar mode on main-window ThemeChanged. Tray-only pointer demand samples it too.
#[cfg(target_os = "windows")]
pub(crate) fn follow_tray_theme_from_window(app: &AppHandle, window: &tauri::WebviewWindow) {
    let handle = app.clone();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::ThemeChanged(_)) {
            set_tray_icon_for(&handle, windows_tray_theme());
        }
    });
}

/// Reads the portal's `color-scheme` once and follows its `SettingChanged` signal, both on the
/// GTK main context (no thread, no polling). Uses `Read` rather than `ReadOne` (portal v2) so
/// older portals answer too; `Read` wraps the value in an extra variant, hence the unwrap loop.
#[cfg(target_os = "linux")]
fn follow_tray_theme(app: &AppHandle) {
    use gtk::{gio, glib, glib::ToVariant};

    const PORTAL: &str = "org.freedesktop.portal.Desktop";
    const PORTAL_PATH: &str = "/org/freedesktop/portal/desktop";
    const SETTINGS: &str = "org.freedesktop.portal.Settings";
    const APPEARANCE: &str = "org.freedesktop.appearance";
    const COLOR_SCHEME: &str = "color-scheme";

    fn color_scheme(mut value: glib::Variant) -> Option<u32> {
        while value.type_() == glib::VariantTy::VARIANT {
            value = value.as_variant()?;
        }
        value.get::<u32>()
    }

    let handle = app.clone();
    gio::bus_get(gio::BusType::Session, gio::Cancellable::NONE, move |bus| {
        let bus = match bus {
            Ok(bus) => bus,
            Err(error) => {
                log::info!("tray theme unknown (no session bus): {error}");
                return;
            }
        };

        let on_change = handle.clone();
        // The closure owns a connection clone, which keeps the shared session bus alive for as
        // long as the subscription (the app's lifetime).
        let kept_bus = bus.clone();
        bus.signal_subscribe(
            Some(PORTAL),
            Some(SETTINGS),
            Some("SettingChanged"),
            Some(PORTAL_PATH),
            Some(APPEARANCE),
            gio::DBusSignalFlags::NONE,
            move |_, _, _, _, _, parameters| {
                let _keep_alive = &kept_bus;
                if let Some((_, key, value)) = parameters.get::<(String, String, glib::Variant)>() {
                    if key == COLOR_SCHEME {
                        let signal = TrayThemeSignal::FreedesktopColorScheme(color_scheme(value));
                        set_tray_icon_for(&on_change, signal);
                    }
                }
            },
        );

        bus.call(
            Some(PORTAL),
            PORTAL_PATH,
            SETTINGS,
            "Read",
            Some(&(APPEARANCE, COLOR_SCHEME).to_variant()),
            glib::VariantTy::new("(v)").ok(),
            gio::DBusCallFlags::NONE,
            -1,
            gio::Cancellable::NONE,
            move |reply| {
                let value = match reply {
                    Ok(reply) => color_scheme(reply.child_value(0)),
                    Err(error) => {
                        log::info!("tray theme unknown (no settings portal): {error}");
                        None
                    }
                };
                set_tray_icon_for(&handle, TrayThemeSignal::FreedesktopColorScheme(value));
            },
        );
    });
}

/// One service row as the web UI projects it (`listThisComputerRelayRows`).
#[cfg(desktop)]
#[derive(Clone, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum DesktopTrayServices {
    /// The web UI has not read this computer's services yet.
    Pending,
    Failed,
    Listed {
        rows: Vec<ServiceRow>,
        complete: bool,
    },
}

#[cfg(desktop)]
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopTrayStatePayload {
    /// The menu's connection status line, "label · detail". Unknown fields are ignored.
    pub label: String,
    pub detail: String,
    /// Every tray string, localized by the app (U14) and persisted for menu-bar mode.
    #[serde(default)]
    pub labels: Option<TrayLabels>,
    /// "Updates available (3)…" — present only while there is an update to act on.
    #[serde(default)]
    pub updates_label: Option<String>,
    /// `false` while the item only reports ("Updating…"). Absent = enabled.
    #[serde(default)]
    pub updates_enabled: Option<bool>,
    /// Present while the webview has an applied stylesheet. This label is kept in memory.
    #[serde(default)]
    pub reload_without_css_label: Option<String>,
    #[serde(default)]
    pub services: Option<DesktopTrayServices>,
    /// Full-inventory running count; relay rows can hide another managed service.
    #[serde(default)]
    pub running_managed_service_count: Option<u64>,
    /// The login-start setting as the web UI read it; absent/null = unknown.
    #[serde(default)]
    pub service_autostart: Option<AutostartMode>,
    /// `daemon.service.status.v1`'s params from the web UI's one spec builder.
    #[serde(default)]
    pub task_params: Option<Value>,
}

/// The web UI's push. Returns the screen a tray item asked for while the window was being
/// recreated (`"updates"` / `"settings"`), exactly once, so the fresh web UI can open it.
#[cfg(desktop)]
#[tauri::command]
pub async fn desktop_set_tray_state(
    app: AppHandle,
    state: DesktopTrayStatePayload,
) -> Result<Option<crate::menu_bar::PendingDestination>, String> {
    crate::desktop_startup::ensure_deferred_ready(&app).await;
    apply_web_state(&app, state);
    Ok(crate::menu_bar::take_pending_destination(&app))
}

/// Diffs incoming tray state in place against `inner.persisted` and `inner.model`, avoiding
/// unconditional full-struct deep clones on unchanged pushes.
#[cfg(desktop)]
fn apply_web_state_to_inner(
    inner: &mut TrayStateInner,
    payload: DesktopTrayStatePayload,
) -> (bool, bool, Option<AutostartMode>) {
    let labels = payload.labels.map(TrayLabels::with_fallbacks);
    let updates = payload
        .updates_label
        .as_deref()
        .map(str::trim)
        .filter(|label| !label.is_empty())
        .map(|label| UpdatesItem {
            label: label.to_string(),
            enabled: payload.updates_enabled.unwrap_or(true),
        });
    let reload_without_css_label = payload
        .reload_without_css_label
        .map(|label| label.trim().to_owned())
        .filter(|label| !label.is_empty());
    let mut services = match payload.services {
        Some(DesktopTrayServices::Listed { rows, complete }) => {
            Some(ServiceList::Listed { rows, complete })
        }
        Some(DesktopTrayServices::Failed) => Some(ServiceList::Failed),
        Some(DesktopTrayServices::Pending) | None => None,
    };
    let status_line = format!("{} · {}", payload.label, payload.detail);

    let mut persisted_changed = false;
    if let Some(mode) = payload.service_autostart {
        if inner.persisted.service_autostart != Some(mode) {
            inner.persisted.service_autostart = Some(mode);
            persisted_changed = true;
        }
    }
    if let Some(labels) = &labels {
        if inner.persisted.labels != *labels {
            inner.persisted.labels = labels.clone();
            persisted_changed = true;
        }
    }
    if inner.persisted.updates != updates {
        inner.persisted.updates = updates.clone();
        persisted_changed = true;
    }
    if let Some(params) = payload.task_params.filter(Value::is_object) {
        if inner.persisted.task_params.as_ref() != Some(&params) {
            inner.persisted.task_params = Some(params);
            persisted_changed = true;
        }
    }
    if let Some(ServiceList::Listed { rows, .. }) = &services {
        for row in rows {
            if let Some(name) = row.name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
                if inner.persisted.relay_names.get(&row.relay_url).map(String::as_str) != Some(name) {
                    inner
                        .persisted
                        .relay_names
                        .insert(row.relay_url.clone(), name.to_string());
                    persisted_changed = true;
                }
            }
        }
    }
    if persisted_changed {
        inner.persisted_revision = inner.persisted_revision.wrapping_add(1);
    }

    let mut model_changed = false;
    if let Some(labels) = labels {
        if inner.model.labels != labels {
            inner.model.labels = labels;
            model_changed = true;
        }
    }
    if inner.model.status_line.as_deref() != Some(status_line.as_str()) {
        inner.model.status_line = Some(status_line);
        model_changed = true;
    }
    if inner.model.updates != updates {
        inner.model.updates = updates;
        model_changed = true;
    }
    if inner.model.reload_without_css_label != reload_without_css_label {
        inner.model.reload_without_css_label = reload_without_css_label;
        model_changed = true;
    }
    if let Some(ref mut incoming_services) = services {
        name_rows(incoming_services, &inner.persisted.relay_names);
        if inner.model.services != *incoming_services {
            inner.model.services = services.unwrap();
            model_changed = true;
        }
    } else if persisted_changed {
        // Relay names may have been filled for existing unnamed rows.
        if let ServiceList::Listed { rows, .. } = &mut inner.model.services {
            for row in rows.iter_mut() {
                if row.name.is_none() {
                    if let Some(name) = inner.persisted.relay_names.get(&row.relay_url) {
                        row.name = Some(name.clone());
                        model_changed = true;
                    }
                }
            }
        }
    }
    if inner.model.running_managed_service_count != payload.running_managed_service_count {
        inner.model.running_managed_service_count = payload.running_managed_service_count;
        model_changed = true;
    }
    let next_start_at_login = payload
        .service_autostart
        .map(|mode| mode == AutostartMode::AtLogin);
    if inner.model.start_at_login != next_start_at_login {
        inner.model.start_at_login = next_start_at_login;
        model_changed = true;
    }

    (persisted_changed, model_changed, payload.service_autostart)
}

#[cfg(desktop)]
fn apply_web_state(app: &AppHandle, payload: DesktopTrayStatePayload) {
    let Some(tray_state) = app.try_state::<TrayState>() else {
        return;
    };
    let (persisted_changed, model_changed, service_autostart) = {
        let Ok(mut inner) = tray_state.0.lock() else {
            return;
        };
        apply_web_state_to_inner(&mut inner, payload)
    };

    if persisted_changed {
        schedule_persisted_flush(app);
    }
    if model_changed {
        request_menu_rebuild(app);
    }
    if let Some(mode) = service_autostart {
        crate::autostart::follow_login_start_setting(app, Some(mode));
    }
}

/// Written only when it changed. A write that fails costs the next login start its localized
/// labels (English stands in) and its status reads until the web UI runs again — logged, never
/// fatal.
#[cfg(desktop)]
fn write_persisted_state(path: &std::path::Path, state: &PersistedTrayState) -> bool {
    let result = path
        .parent()
        .map(std::fs::create_dir_all)
        .transpose()
        .and_then(|_| {
            serde_json::to_vec_pretty(state)
                .map_err(std::io::Error::other)
                .and_then(|bytes| std::fs::write(path, bytes))
        });
    if let Err(error) = result {
        log::warn!("failed to persist the tray state for menu-bar mode: {error}");
        return false;
    }
    true
}

#[cfg(desktop)]
fn coalesce_menu_rebuild_with(state: &TrayState, schedule: impl FnOnce() -> bool) -> bool {
    if !state.claim_menu_rebuild() {
        return false;
    }
    if !schedule() {
        state.clear_menu_rebuild_pending();
        return false;
    }
    true
}

#[cfg(desktop)]
fn request_menu_rebuild(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    {
        let Some(state) = app.try_state::<TrayState>() else {
            return;
        };
        coalesce_menu_rebuild_with(&state, || {
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || {
                let rebuild_handle = handle.clone();
                macos::schedule_menu_rebuild(
                    &objc2_foundation::NSRunLoop::currentRunLoop(),
                    move || {
                        if let Err(error) = rebuild_menu(&rebuild_handle) {
                            log::warn!("failed to rebuild the tray menu: {error}");
                        }
                    },
                );
            }) {
                log::warn!("failed to schedule the tray menu rebuild: {error}");
                return false;
            }
            true
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let Some(state) = app.try_state::<TrayState>() else {
            return;
        };
        coalesce_menu_rebuild_with(&state, || {
            let handle = app.clone();
            if let Err(error) = app.run_on_main_thread(move || {
                if let Err(error) = rebuild_menu(&handle) {
                    log::warn!("failed to rebuild the tray menu: {error}");
                }
            }) {
                log::warn!("failed to schedule the tray menu rebuild: {error}");
                return false;
            }
            true
        });
    }
}

#[cfg(desktop)]
fn rebuild_menu(app: &AppHandle) -> tauri::Result<()> {
    // Clear the coalescing flag BEFORE reading the latest model so any concurrent update
    // arriving after this snapshot schedules one follow-up rebuild instead of being dropped.
    let model = {
        let state = app.state::<TrayState>();
        state.clear_menu_rebuild_pending();
        let Ok(inner) = state.0.lock() else { return Ok(()); };
        inner.model.clone()
    };
    let tray = app
        .tray_by_id(TRAY_ICON_ID)
        .ok_or_else(|| tauri::Error::AssetNotFound("tray icon".into()))?;
    tray.set_menu(Some(build_native_menu(app, &model)?))?;
    tray.set_show_menu_on_left_click(!model.recording.is_some_and(|recording| recording.can_stop()))?;
    update_recording_title(app, model.recording, &model.labels)?;
    Ok(())
}

/// Menu and title consume the same native timing anchor and the existing recording clock.
#[cfg(desktop)]
fn update_recording_title(app: &AppHandle, recording: Option<model::RecordingMenu>, labels: &TrayLabels) -> tauri::Result<()> {
    let Some(tray) = app.tray_by_id(TRAY_ICON_ID) else { return Ok(()); };
    let title = recording.map(|recording| recording.label(labels, model::epoch_ms()));
    tray.set_title(title.as_deref())?;
    Ok(())
}

#[cfg(desktop)]
fn status_dot(state: ServiceState) -> Image<'static> {
    static CONNECTED_RGBA: OnceLock<Vec<u8>> = OnceLock::new();
    static OFFLINE_RGBA: OnceLock<Vec<u8>> = OnceLock::new();
    static NEEDS_ATTENTION_RGBA: OnceLock<Vec<u8>> = OnceLock::new();
    let rgba = match state {
        ServiceState::Connected => {
            CONNECTED_RGBA.get_or_init(|| status_dot_rgba(ServiceState::Connected, STATUS_DOT_IMAGE_PX))
        }
        ServiceState::Offline => {
            OFFLINE_RGBA.get_or_init(|| status_dot_rgba(ServiceState::Offline, STATUS_DOT_IMAGE_PX))
        }
        ServiceState::NeedsAttention => NEEDS_ATTENTION_RGBA
            .get_or_init(|| status_dot_rgba(ServiceState::NeedsAttention, STATUS_DOT_IMAGE_PX)),
    };
    Image::new(rgba.as_slice(), STATUS_DOT_IMAGE_PX, STATUS_DOT_IMAGE_PX)
}

/// The one native builder: [`build_menu_entries`] rendered item by item.
#[cfg(desktop)]
fn build_native_menu(app: &AppHandle, model: &TrayMenuModel) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::new(app)?;
    for entry in build_menu_entries(model) {
        let item = build_native_item(app, &entry)?;
        menu.append(&item)?;
    }
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut inner) = state.0.lock() {
            inner.recording_elapsed = match menu.get(crate::menu::ids::RECORDING_ELAPSED_MENU_ID) {
                Some(MenuItemKind::MenuItem(item)) => Some(item),
                _ => None,
            };
        }
    }
    Ok(menu)
}

#[cfg(desktop)]
fn build_native_item(
    app: &AppHandle,
    entry: &MenuEntry,
) -> tauri::Result<MenuItemKind<tauri::Wry>> {
    Ok(match entry {
        MenuEntry::Separator => MenuItemKind::Predefined(PredefinedMenuItem::separator(app)?),
        MenuEntry::Check {
            id,
            text,
            checked,
            enabled,
        } => MenuItemKind::Check(
            CheckMenuItemBuilder::with_id(id.as_str(), text)
                .checked(*checked)
                .enabled(*enabled)
                .build(app)?,
        ),
        MenuEntry::Item {
            id,
            text,
            enabled,
            accelerator,
            dot: Some(state),
        } => {
            let mut builder = match id {
                Some(id) => IconMenuItemBuilder::with_id(id.as_str(), text),
                None => IconMenuItemBuilder::new(text),
            }
            .icon(status_dot(*state))
            .enabled(*enabled);
            if let Some(accelerator) = accelerator {
                builder = builder.accelerator(*accelerator);
            }
            MenuItemKind::Icon(builder.build(app)?)
        }
        MenuEntry::Item {
            id,
            text,
            enabled,
            accelerator,
            dot: None,
        } => {
            let mut builder = match id {
                Some(id) => MenuItemBuilder::with_id(id.as_str(), text),
                None => MenuItemBuilder::new(text),
            }
            .enabled(*enabled);
            if let Some(accelerator) = accelerator {
                builder = builder.accelerator(*accelerator);
            }
            MenuItemKind::MenuItem(builder.build(app)?)
        }
        MenuEntry::Submenu {
            text,
            enabled,
            dot,
            items,
        } => {
            let children = items
                .iter()
                .map(|item| build_native_item(app, item))
                .collect::<tauri::Result<Vec<_>>>()?;
            let refs: Vec<&dyn IsMenuItem<tauri::Wry>> = children
                .iter()
                .map(|item| item as &dyn IsMenuItem<tauri::Wry>)
                .collect();
            let submenu = Submenu::with_items(app, text, *enabled, &refs)?;
            if let Some(state) = dot {
                submenu.set_icon(Some(status_dot(*state)))?;
            }
            MenuItemKind::Submenu(submenu)
        }
    })
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;

    #[test]
    fn the_web_ui_push_parses_its_rows_labels_and_setting_and_defaults_the_rest() {
        let pushed: DesktopTrayStatePayload = serde_json::from_str(
            r#"{"label":"Verbunden","detail":"Online","labels":{"quit":"Happier beenden"},
                "services":{"status":"listed","complete":true,"rows":[{"relayUrl":"https://a.example.com","name":"Work","state":"offline","appManaged":true}]},
                "runningManagedServiceCount":1,"serviceAutostart":"at-login","taskParams":{"target":{"kind":"local"}}}"#,
        )
        .expect("payload parses");
        assert_eq!(
            pushed.labels.unwrap().with_fallbacks().quit,
            "Happier beenden"
        );
        assert!(matches!(
            pushed.services,
            Some(DesktopTrayServices::Listed { ref rows, complete: true }) if rows[0].state == ServiceState::Offline
        ));
        assert_eq!(pushed.service_autostart, Some(AutostartMode::AtLogin));
        assert_eq!(pushed.running_managed_service_count, Some(1));

        let minimal: DesktopTrayStatePayload = serde_json::from_str(
            r#"{"label":"Connected","detail":"Online","serviceAutostart":null}"#,
        )
        .expect("payload without the new fields parses");
        assert!(minimal.labels.is_none());
        assert!(minimal.services.is_none());
        assert_eq!(minimal.service_autostart, None);
        assert_eq!(minimal.running_managed_service_count, None);
        assert_eq!(minimal.updates_label, None);
    }

    fn test_tray_state(persisted_path: Option<PathBuf>) -> TrayState {
        TrayState(
            Mutex::new(TrayStateInner {
                model: TrayMenuModel::new(MenuPlatform::current()),
                persisted: PersistedTrayState::default(),
                persisted_path,
                persisted_revision: 0,
                written_revision: 0,
                recording_clock: None,
                recording_elapsed: None,
            }),
            Mutex::new(()),
            AtomicBool::new(false),
            AtomicBool::new(false),
        )
    }

    #[test]
    fn css_recovery_label_is_ephemeral_and_appears_after_settings_on_every_platform() {
        use crate::menu::ids::{OPEN_SETTINGS_MENU_ID, RELOAD_WITHOUT_CUSTOM_CSS_MENU_ID};

        for platform in [MenuPlatform::MacOs, MenuPlatform::Windows, MenuPlatform::Linux] {
            let state = test_tray_state(None);
            let mut inner = state.0.lock().unwrap();
            inner.model.platform = platform;
            let payload = |label: Option<&str>| serde_json::from_value(serde_json::json!({
                "label": "Connected",
                "detail": "Online",
                "reloadWithoutCssLabel": label,
            })).unwrap();
            let recovery_item = |entry: &MenuEntry| matches!(entry, MenuEntry::Item {
                id: Some(id), ..
            } if id == RELOAD_WITHOUT_CUSTOM_CSS_MENU_ID);
            assert!(!build_menu_entries(&inner.model).iter().any(recovery_item));
            let (persisted, changed, _) =
                apply_web_state_to_inner(&mut inner, payload(Some("Recharger sans CSS personnalisé")));
            assert!(changed);
            assert!(!persisted);

            let entries = build_menu_entries(&inner.model);
            let settings = entries.iter().position(|entry| matches!(entry, MenuEntry::Item {
                id: Some(id), ..
            } if id == OPEN_SETTINGS_MENU_ID)).unwrap();
            assert!(matches!(&entries[settings + 1], MenuEntry::Item {
                text, enabled: true, ..
            } if recovery_item(&entries[settings + 1]) && text == "Recharger sans CSS personnalisé"));

            let (persisted, changed, _) =
                apply_web_state_to_inner(&mut inner, payload(Some("Recharger sans CSS personnalisé")));
            assert!(!changed && !persisted);

            apply_web_state_to_inner(&mut inner, payload(None));
            assert!(!build_menu_entries(&inner.model).iter().any(recovery_item));
        }
    }

    #[test]
    fn coalesces_burst_menu_rebuild_requests_into_one_pending_schedule() {
        let state = test_tray_state(None);
        let mut scheduled = 0usize;

        for _ in 0..50 {
            coalesce_menu_rebuild_with(&state, || {
                scheduled += 1;
                true
            });
        }
        assert_eq!(scheduled, 1, "burst updates while a rebuild is queued must schedule once");

        // Clearing before snapshot lets a subsequent update schedule one follow-up rebuild.
        state.clear_menu_rebuild_pending();
        coalesce_menu_rebuild_with(&state, || {
            scheduled += 1;
            true
        });
        assert_eq!(scheduled, 2);

        // Failed scheduling releases the pending bit so retries are not stuck.
        state.clear_menu_rebuild_pending();
        assert!(!coalesce_menu_rebuild_with(&state, || false));
        assert!(coalesce_menu_rebuild_with(&state, || {
            scheduled += 1;
            true
        }));
        assert_eq!(scheduled, 3);
    }

    #[test]
    fn coalesces_background_persisted_state_flushes_and_drains_late_revisions() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(PERSISTED_TRAY_STATE_FILE);
        let state = test_tray_state(Some(path));

        assert!(mark_service_autostart_dirty(&state, Some(AutostartMode::AtLogin)));
        let mut spawns = 0usize;
        for _ in 0..20 {
            schedule_persisted_flush_with(&state, || spawns += 1);
        }
        assert_eq!(spawns, 1, "concurrent dirty revisions coalesce onto one background flush");

        let mut writes = Vec::new();
        drain_persisted_flush_with(&state, |_, persisted| {
            writes.push(persisted.service_autostart);
            if writes.len() == 1 {
                mark_service_autostart_dirty(&state, Some(AutostartMode::OnDemand));
            }
            true
        });
        assert_eq!(writes, vec![Some(AutostartMode::AtLogin), Some(AutostartMode::OnDemand)]);
        assert!(!state.has_pending_persisted_write());
    }

    #[test]
    fn status_dot_reuses_static_cached_rgba_without_re_rasterizing() {
        let a = status_dot(ServiceState::Connected);
        let b = status_dot(ServiceState::Connected);
        assert_eq!(a.rgba().as_ptr(), b.rgba().as_ptr());
        assert_eq!(a.width(), STATUS_DOT_IMAGE_PX);
        assert_eq!(a.height(), STATUS_DOT_IMAGE_PX);
    }

    #[test]
    fn unchanged_model_update_skips_menu_rebuild() {
        let state = test_tray_state(None);
        let mut rebuilds = 0usize;

        update_model_with(&state, |_| {}, || rebuilds += 1);
        assert_eq!(rebuilds, 0, "no-op model update must not rebuild native menu");

        update_model_with(
            &state,
            |model| model.status_line = Some("Connected · Online".into()),
            || rebuilds += 1,
        );
        assert_eq!(rebuilds, 1);

        update_model_with(
            &state,
            |model| model.status_line = Some("Connected · Online".into()),
            || rebuilds += 1,
        );
        assert_eq!(
            rebuilds, 1,
            "repeating an identical status line must not rebuild native menu"
        );
    }

    #[test]
    fn persisting_tray_state_does_not_hold_state_mutex_during_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(PERSISTED_TRAY_STATE_FILE);
        let state = test_tray_state(Some(path));
        let mut written_modes = Vec::new();
        let mut injected_update = false;

        persist_service_autostart_with(&state, Some(AutostartMode::AtLogin), |_, persisted| {
            let lock_attempt = state.0.try_lock();
            assert!(
                lock_attempt.is_ok(),
                "TrayState mutex must not be held during synchronous disk write"
            );
            drop(lock_attempt);
            written_modes.push(persisted.service_autostart);
            if !injected_update {
                injected_update = true;
                let mut inner = state.0.lock().unwrap();
                inner
                    .persisted
                    .observe_service_autostart(Some(AutostartMode::OnDemand));
                inner.persisted_revision = inner.persisted_revision.wrapping_add(1);
            }
            true
        });

        assert_eq!(
            written_modes,
            vec![Some(AutostartMode::AtLogin), Some(AutostartMode::OnDemand)]
        );
    }

    #[test]
    fn in_place_web_state_diff_detects_exact_changes_without_redundant_persists_or_rebuilds() {
        let mut inner = TrayStateInner {
            model: TrayMenuModel::new(MenuPlatform::current()),
            persisted: PersistedTrayState::default(),
            persisted_path: None,
            persisted_revision: 0,
            written_revision: 0,
            recording_clock: None,
            recording_elapsed: None,
        };
        let payload = || DesktopTrayStatePayload {
            label: "Connected".into(),
            detail: "2 machines online".into(),
            labels: None,
            updates_label: Some("Updates available (1)".into()),
            updates_enabled: Some(true),
            reload_without_css_label: None,
            services: Some(DesktopTrayServices::Listed {
                rows: vec![ServiceRow {
                    relay_url: "https://relay.example.test".into(),
                    service_server_id: None,
                    name: Some("Home".into()),
                    state: ServiceState::Connected,
                    app_managed: true,
                    active_session_count: Some(3),
                    actions: vec![],
                }],
                complete: true,
            }),
            running_managed_service_count: Some(1),
            service_autostart: Some(AutostartMode::AtLogin),
            task_params: Some(serde_json::json!({ "channel": "stable" })),
        };

        let (persisted_changed, model_changed, _) = apply_web_state_to_inner(&mut inner, payload());
        assert!(persisted_changed);
        assert!(model_changed);
        assert_eq!(inner.persisted_revision, 1);

        // 50 identical pushes must report zero persisted changes and zero model changes.
        for _ in 0..50 {
            let (p, m, _) = apply_web_state_to_inner(&mut inner, payload());
            assert!(!p);
            assert!(!m);
        }
        assert_eq!(inner.persisted_revision, 1);

        // Status detail change triggers model rebuild without rewriting persisted disk state.
        let mut detail_only = payload();
        detail_only.detail = "3 machines online".into();
        let (p, m, _) = apply_web_state_to_inner(&mut inner, detail_only);
        assert!(!p, "live status line is not persisted to disk");
        assert!(m, "live status line must trigger menu rebuild");
        assert_eq!(inner.persisted_revision, 1);
    }
}
