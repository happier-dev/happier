//! One desktop-session shortcut backend; registration never initializes capture.
use super::{
    commands,
    preferences::{Bindings, CaptureBindingKey},
    CaptureState,
};
use happier_desktop_native::capture::CaptureError;
use serde::Serialize;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState as KeyState};

#[cfg(target_os = "linux")]
mod portal;

pub const SHORTCUT_EVENT: &str = "desktopCapture://shortcuts";
const KEYS: [CaptureBindingKey; 6] = [
    CaptureBindingKey::CaptureShortcut,
    CaptureBindingKey::InstantWindowShortcut,
    CaptureBindingKey::RecordingShortcut,
    CaptureBindingKey::VoiceShortcut,
    CaptureBindingKey::MainWindowShortcut,
    CaptureBindingKey::NotchShortcut,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Backend {
    Native,
    Portal,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Availability {
    Pending,
    Ready,
    Unavailable,
    Closed,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ShortcutFailure {
    Invalid,
    Conflict,
    Unavailable,
    DesktopSettingsRequired,
}
impl From<registration::Failure> for ShortcutFailure {
    fn from(failure: registration::Failure) -> Self {
        match failure {
            registration::Failure::Invalid => Self::Invalid,
            registration::Failure::Conflict => Self::Conflict,
            registration::Failure::Unavailable => Self::Unavailable,
        }
    }
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutBinding {
    pub key: CaptureBindingKey,
    pub requested: Option<String>,
    pub active: Option<String>,
    pub failure: Option<ShortcutFailure>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conflicting_key: Option<CaptureBindingKey>,
    #[serde(skip)]
    suspended: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutSnapshot {
    pub backend: Backend,
    pub availability: Availability,
    pub configure_supported: bool,
    pub editing: bool,
    pub main_window_enabled: bool,
    pub main_window_shortcut: Option<String>,
    pub bindings: Vec<ShortcutBinding>,
}
struct Shortcuts {
    snapshot: Mutex<ShortcutSnapshot>,
    editing: Arc<AtomicBool>,
    voice_gesture: Mutex<registration::KeyGesture>,
    #[cfg(target_os = "linux")]
    portal: Mutex<Option<tokio::sync::mpsc::UnboundedSender<portal::Command>>>,
}

fn publish(app: &AppHandle, next: ShortcutSnapshot) {
    let state = app.state::<Shortcuts>();
    let mut current = state.snapshot.lock().unwrap();
    if *current != next {
        *current = next;
        notify(app, &current);
    }
}

fn notify(app: &AppHandle, snapshot: &ShortcutSnapshot) {
    let active = |key| {
        snapshot
            .bindings
            .iter()
            .find(|binding| binding.key == key)
            .and_then(|binding| binding.active.clone())
    };
    let capture = active(CaptureBindingKey::CaptureShortcut);
    let recording = active(CaptureBindingKey::RecordingShortcut);
    crate::tray::set_capture_shortcuts(app, capture, recording);
    let _ = app.emit(SHORTCUT_EVENT, snapshot);
}
pub fn snapshot(app: &AppHandle) -> ShortcutSnapshot {
    app.state::<Shortcuts>().snapshot.lock().unwrap().clone()
}

/// Called by Tauri setup on its main thread. Only preferences and the selected
/// shortcut backend are initialized; native registration itself runs off main.
pub fn install(app: &AppHandle) {
    #[cfg(target_os = "linux")]
    let session = super::session::install(app);
    let backend = {
        #[cfg(target_os = "linux")]
        {
            if matches!(
                session,
                Ok(happier_desktop_native::capture::linux::DesktopSession::Wayland)
            ) {
                Backend::Portal
            } else {
                Backend::Native
            }
        }
        #[cfg(not(target_os = "linux"))]
        {
            Backend::Native
        }
    };
    let initial = ShortcutSnapshot {
        backend,
        availability: Availability::Pending,
        configure_supported: false,
        editing: false,
        main_window_enabled: false,
        main_window_shortcut: None,
        bindings: KEYS
            .into_iter()
            .map(|key| ShortcutBinding {
                key,
                requested: None,
                active: None,
                failure: None,
                conflicting_key: None,
                suspended: None,
            })
            .collect(),
    };
    if !app.manage(Shortcuts {
        snapshot: Mutex::new(initial),
        editing: Arc::new(AtomicBool::new(false)),
        voice_gesture: Mutex::default(),
        #[cfg(target_os = "linux")]
        portal: Mutex::new(None),
    }) {
        return;
    }
    #[cfg(target_os = "linux")]
    if session.is_err() {
        unavailable(app, Availability::Unavailable);
        return;
    }
    let preferences =
        commands::with_preferences(app, &app.state::<CaptureState>(), |p| Ok(p.bindings()));
    let bindings = match preferences {
        Ok(bindings) => bindings,
        Err(_) => {
            unavailable(app, Availability::Unavailable);
            return;
        }
    };
    #[cfg(target_os = "linux")]
    if backend == Backend::Portal {
        portal::install(app, bindings);
        return;
    }
    if app
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .is_err()
    {
        unavailable(app, Availability::Unavailable);
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut next = snapshot(&app);
        next.availability = Availability::Ready;
        next.main_window_enabled = bindings.main_window_shortcut_enabled;
        next.main_window_shortcut = bindings.main_window_shortcut.clone();
        for index in 0..next.bindings.len() {
            let key = next.bindings[index].key;
            if key == CaptureBindingKey::MainWindowShortcut && !next.main_window_enabled {
                continue;
            }
            let requested = bindings.get(key).map(str::to_owned);
            let owner = conflicting_key(&next.bindings[..index], key, requested.as_deref());
            let entry = &mut next.bindings[index];
            let mut binding = registration::Binding::default();
            edit_native(&app, key, &mut binding, requested, owner);
            project(entry, &binding);
            entry.conflicting_key = owner;
        }
        publish(&app, next);
    });
}

fn unavailable(app: &AppHandle, availability: Availability) {
    let mut next = snapshot(app);
    next.availability = availability;
    for binding in &mut next.bindings {
        binding.active = None;
        binding.failure = Some(ShortcutFailure::Unavailable);
        binding.conflicting_key = None;
    }
    publish(app, next);
}

fn project(entry: &mut ShortcutBinding, binding: &registration::Binding) {
    entry.requested = binding.requested.clone();
    entry.active = binding.active.clone();
    entry.suspended = binding.suspended.clone();
    entry.failure = binding.failure.map(ShortcutFailure::from);
}

struct Native<'a> {
    app: &'a AppHandle,
    key: CaptureBindingKey,
}
impl registration::OsRegistration for Native<'_> {
    fn register(&mut self, chord: &str) -> Result<(), registration::Failure> {
        let shortcut = chord
            .parse::<Shortcut>()
            .map_err(|_| registration::Failure::Invalid)?;
        let editing = self.app.state::<Shortcuts>().editing.clone();
        let held = AtomicBool::new(false);
        let key = self.key;
        self.app
            .global_shortcut()
            .on_shortcut(shortcut, move |app, shortcut, event| {
                if key == CaptureBindingKey::VoiceShortcut {
                    let state = app.state::<Shortcuts>();
                    let mut gesture = state.voice_gesture.lock().unwrap();
                    match event.state {
                        KeyState::Pressed if !editing.load(Ordering::Acquire) && gesture.press(shortcut.id()) =>
                            dispatch_voice(app, VoiceShortcut::Press),
                        KeyState::Released if gesture.release(shortcut.id()) =>
                            dispatch_voice(app, VoiceShortcut::Release),
                        _ => {}
                    }
                    return;
                }
                if event.state == KeyState::Released {
                    held.store(false, Ordering::Release);
                    return;
                }
                if !held.swap(true, Ordering::AcqRel) && !editing.load(Ordering::Acquire) {
                    dispatch(app, key, None);
                }
            })
            .map_err(|error| match error {
                tauri_plugin_global_shortcut::Error::GlobalHotkey(_) => registration::Failure::Conflict,
                _ => registration::Failure::Unavailable,
            })
    }
    fn unregister(&mut self, chord: &str) -> Result<(), registration::Failure> {
        let shortcut = chord.parse::<Shortcut>().map_err(|_| registration::Failure::Unavailable)?;
        self.app
            .global_shortcut()
            .unregister(shortcut)
            .map_err(|_| registration::Failure::Unavailable)?;
        if self.key == CaptureBindingKey::VoiceShortcut {
            let state = self.app.state::<Shortcuts>();
            let mut gesture = state.voice_gesture.lock().unwrap();
            if gesture.release(shortcut.id()) {
                dispatch_voice(self.app, VoiceShortcut::Cancel);
            }
        }
        Ok(())
    }
}
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum VoiceShortcut {
    Press,
    Release,
    Cancel,
    Toggle,
}
fn dispatch_voice(app: &AppHandle, event: VoiceShortcut) {
    use crate::desktop_window::{emit_primary_window_action, DesktopWindowActionPayload, MAIN_WINDOW_LABEL};
    let (action_identifier, data) = match event {
        VoiceShortcut::Toggle => ("desktop.voice.toggle", serde_json::json!({})),
        phase => ("desktop.voice.hold", serde_json::json!({ "phase": phase })),
    };
    let _ = emit_primary_window_action(app, DesktopWindowActionPayload {
        window_label: MAIN_WINDOW_LABEL.into(),
        target_window_label: None,
        request_id: None,
        action_identifier: action_identifier.into(),
        data,
        intent: None,
    });
}
fn dispatch(app: &AppHandle, key: CaptureBindingKey, activation_token: Option<String>) {
    use super::triggers::{self, CaptureIntent};
    let intent = match key {
        CaptureBindingKey::CaptureShortcut => CaptureIntent::Still,
        CaptureBindingKey::InstantWindowShortcut => CaptureIntent::Frontmost,
        CaptureBindingKey::RecordingShortcut => CaptureIntent::Recording,
        // The Wayland portal path only consumes activation.
        CaptureBindingKey::VoiceShortcut => return dispatch_voice(app, VoiceShortcut::Toggle),
        CaptureBindingKey::MainWindowShortcut => return crate::window_chrome::toggle_main_window_shortcut(app, activation_token),
        CaptureBindingKey::NotchShortcut => return crate::activity_overlay::open_from_shortcut(app),
    };
    triggers::dispatch(app, intent);
}

fn conflicting_key(bindings: &[ShortcutBinding], key: CaptureBindingKey, requested: Option<&str>) -> Option<CaptureBindingKey> {
    let id = requested?.parse::<Shortcut>().ok()?.id();
    bindings.iter().find(|entry| entry.key != key && entry.active.as_deref()
        .and_then(|chord| chord.parse::<Shortcut>().ok()).is_some_and(|shortcut| shortcut.id() == id))
        .map(|entry| entry.key)
}

fn edit_native(app: &AppHandle, key: CaptureBindingKey, binding: &mut registration::Binding, requested: Option<String>, owner: Option<CaptureBindingKey>) {
    if owner.is_some() {
        binding.requested = requested;
        binding.failure = Some(registration::Failure::Conflict);
    } else {
        binding.edit(requested, &mut Native { app, key });
    }
}

/// The command wrapper runs this on the blocking pool, since native hotkey calls
/// synchronize with the main thread on macOS.
pub fn update_binding(
    app: &AppHandle,
    key: CaptureBindingKey,
    requested: Option<String>,
    enabled: Option<bool>,
) -> Result<ShortcutSnapshot, CaptureError> {
    if app.state::<Shortcuts>().editing.load(Ordering::Acquire) {
        set_editing(app, false)?;
    }
    let state = app.state::<Shortcuts>();
    let mut current = state.snapshot.lock().unwrap();
    if current.backend == Backend::Portal {
        if key == CaptureBindingKey::MainWindowShortcut
            || current.bindings.iter().any(|entry| entry.key == key && entry.requested == requested) {
            return Ok(current.clone());
        }
        drop(current);
        return configure(app);
    }
    if current.availability != Availability::Ready {
        return Ok(current.clone());
    }
    let main = key == CaptureBindingKey::MainWindowShortcut;
    let requested = if main && enabled.is_some() { current.main_window_shortcut.clone() } else { requested };
    let enabled = main && enabled.unwrap_or(current.main_window_enabled) && requested.is_some();
    let effective = if main && !enabled { None } else { requested.clone() };
    let check_conflict = !main || enabled || requested != current.main_window_shortcut;
    let owner = if check_conflict { conflicting_key(&current.bindings, key, requested.as_deref()) } else { None };
    let entry = current.bindings.iter_mut().find(|entry| entry.key == key).unwrap();
    let prior = entry.clone();
    let mut binding = registration::Binding {
        requested: entry.requested.clone(),
        active: entry.active.clone(),
        failure: None,
        suspended: entry.suspended.clone(),
    };
    if main && requested.as_deref().is_some_and(|chord| chord.parse::<Shortcut>().is_err()) {
        binding.requested = requested.clone();
        binding.failure = Some(registration::Failure::Invalid);
    } else {
        edit_native(app, key, &mut binding, if owner.is_some() { requested.clone() } else { effective }, owner);
    }
    if binding.failure.is_none() {
        match commands::with_preferences(app, &app.state::<CaptureState>(), |p| {
            if main { p.set_main_window_binding(requested.clone(), enabled) }
            else { p.set_binding(key, requested.clone()) }
        }) {
            Ok(true) => {
                let name = match key {
                    CaptureBindingKey::CaptureShortcut => "captureShortcut",
                    CaptureBindingKey::InstantWindowShortcut => "instantWindowShortcut",
                    CaptureBindingKey::RecordingShortcut => "recordingShortcut",
                    CaptureBindingKey::VoiceShortcut => "voiceShortcut",
                    CaptureBindingKey::MainWindowShortcut => "mainWindowShortcut",
                    CaptureBindingKey::NotchShortcut => "notchShortcut",
                };
                super::preference_commands::publish_preference(app, name, requested.as_deref());
            }
            Ok(false) => {}
            Err(error) => {
                binding.edit(prior.active.clone(), &mut Native { app, key });
                *entry = prior;
                entry.active = binding.active;
                notify(app, &current);
                return Err(error);
            }
        }
    }
    project(entry, &binding);
    entry.conflicting_key = owner;
    let changed = *entry != prior;
    let saved_main = main && binding.failure.is_none()
        && (current.main_window_enabled != enabled || current.main_window_shortcut != requested);
    if saved_main {
        current.main_window_enabled = enabled;
        current.main_window_shortcut = requested;
    }
    if changed || saved_main { notify(app, &current); }
    Ok(current.clone())
}

pub fn set_editing(app: &AppHandle, editing: bool) -> Result<ShortcutSnapshot, CaptureError> {
    let state = app.state::<Shortcuts>();
    let mut current = state.snapshot.lock().unwrap();
    if current.editing == editing {
        return Ok(current.clone());
    }
    state.editing.store(editing, Ordering::Release);
    if current.backend == Backend::Native && current.availability == Availability::Ready {
        for entry in &mut current.bindings {
            let mut binding = registration::Binding {
                requested: entry.requested.clone(),
                active: entry.active.clone(),
                failure: None,
                suspended: entry.suspended.clone(),
            };
            binding.suspend(
                editing,
                &mut Native {
                    app,
                    key: entry.key,
                },
            );
            entry.active = binding.active;
            entry.suspended = binding.suspended;
            if let Some(failure) = binding.failure {
                entry.failure = Some(failure.into());
                entry.conflicting_key = None;
            }
        }
    }
    current.editing = editing;
    notify(app, &current);
    Ok(current.clone())
}

pub fn configure(app: &AppHandle) -> Result<ShortcutSnapshot, CaptureError> {
    #[cfg(target_os = "linux")]
    if let Some(sender) = app.state::<Shortcuts>().portal.lock().unwrap().as_ref() {
        let current = snapshot(app);
        if current.configure_supported {
            sender
                .send(portal::Command::Configure)
                .map_err(|_| CaptureError::NativeFailure)?;
            return Ok(current);
        }
    }
    let mut current = snapshot(app);
    if current.backend == Backend::Portal {
        for entry in &mut current.bindings {
            entry.failure = Some(ShortcutFailure::DesktopSettingsRequired);
        }
        publish(app, current.clone());
    }
    Ok(current)
}
pub fn shutdown(app: &AppHandle) {
    let Some(state) = app.try_state::<Shortcuts>() else {
        return;
    };
    state.editing.store(true, Ordering::Release);
    {
        let mut gesture = state.voice_gesture.lock().unwrap();
        if gesture.cancel() {
            dispatch_voice(app, VoiceShortcut::Cancel);
        }
    }
    #[cfg(target_os = "linux")]
    if let Some(sender) = state.portal.lock().unwrap().take() {
        let _ = sender.send(portal::Command::Close);
    };
    // The native plugin owns its OS manager and releases all hotkeys on app exit.
}

// Kept dependency-free so the registration contract can be tested without a GUI.
mod registration {
    #[derive(Default)]
    pub struct KeyGesture(Option<u32>);

    impl KeyGesture {
        pub fn press(&mut self, id: u32) -> bool {
            if self.0.is_some() {
                return false;
            }
            self.0 = Some(id);
            true
        }

        pub fn release(&mut self, id: u32) -> bool {
            self.0 == Some(id) && self.cancel()
        }

        pub fn cancel(&mut self) -> bool {
            self.0.take().is_some()
        }
    }

    #[cfg(any(target_os = "linux", test))]
    pub fn portal_hint(chord: &str) -> Option<String> {
        let mut parts = chord.split('+').map(str::trim).collect::<Vec<_>>();
        let key = parts.pop()?;
        let key = match key.to_ascii_lowercase().as_str() {
            "enter" => "Return".to_owned(),
            "space" => "space".to_owned(),
            "arrowup" => "Up".to_owned(),
            "arrowdown" => "Down".to_owned(),
            "arrowleft" => "Left".to_owned(),
            "arrowright" => "Right".to_owned(),
            "pageup" => "Prior".to_owned(),
            "pagedown" => "Next".to_owned(),
            "backspace" => "BackSpace".to_owned(),
            "escape" | "esc" => "Escape".to_owned(),
            "tab" => "Tab".to_owned(),
            "home" => "Home".to_owned(),
            "end" => "End".to_owned(),
            "delete" => "Delete".to_owned(),
            "slash" | "/" => "slash".to_owned(),
            "." => "period".to_owned(),
            "," => "comma".to_owned(),
            "[" => "bracketleft".to_owned(),
            "]" => "bracketright".to_owned(),
            "`" => "grave".to_owned(),
            "\\" => "backslash".to_owned(),
            _ if key.len() == 1 && key.as_bytes()[0].is_ascii_alphanumeric() => {
                key.to_ascii_lowercase()
            }
            _ if key.starts_with('F') && key[1..].parse::<u8>().is_ok() => key.to_owned(),
            _ => return None, // No hint: the portal still lets the person choose any supported key.
        };
        let mut trigger = Vec::new();
        for modifier in parts {
            trigger.push(
                match modifier.to_ascii_lowercase().as_str() {
                    "cmdorctrl" | "commandorcontrol" | "commandorctrl" | "cmdorcontrol"
                    | "ctrl" | "control" | "mod" => "CTRL",
                    "shift" => "SHIFT",
                    "alt" | "option" => "ALT",
                    "meta" | "super" | "cmd" | "command" => "LOGO",
                    _ => return None,
                }
                .to_owned(),
            );
        }
        trigger.push(key);
        Some(trigger.join("+"))
    }
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub enum Failure {
        Invalid,
        Conflict,
        Unavailable,
    }

    pub trait OsRegistration {
        fn register(&mut self, chord: &str) -> Result<(), Failure>;
        fn unregister(&mut self, chord: &str) -> Result<(), Failure>;
    }

    #[derive(Debug, Clone, Default, PartialEq, Eq)]
    pub struct Binding {
        pub requested: Option<String>,
        pub active: Option<String>,
        pub failure: Option<Failure>,
        pub suspended: Option<String>,
    }
    impl Binding {
        pub fn suspend(&mut self, editing: bool, os: &mut impl OsRegistration) {
            if editing {
                if let Some(chord) = self.active.as_deref() {
                    if let Err(error) = os.unregister(chord) {
                        self.failure = Some(error);
                        return;
                    }
                    self.suspended = self.active.take();
                }
            } else if let Some(chord) = self.suspended.take() {
                match os.register(&chord) {
                    Ok(()) => {
                        self.active = Some(chord);
                        self.failure = None;
                    }
                    Err(error) => {
                        self.active = None;
                        self.failure = Some(error);
                    }
                }
            }
        }
        pub fn edit(&mut self, requested: Option<String>, os: &mut impl OsRegistration) -> bool {
            if self.requested == requested && self.active == requested {
                return false;
            }
            let previous = self.clone();
            self.requested = requested.clone();
            self.failure = None;
            if self.active == requested {
                return *self != previous;
            }
            if let Some(chord) = requested.as_deref() {
                if let Err(reason) = os.register(chord) {
                    self.failure = Some(reason);
                    return *self != previous;
                }
            }
            if let Some(chord) = self.active.as_deref() {
                if let Err(reason) = os.unregister(chord) {
                    if let Some(new) = requested.as_deref() {
                        let _ = os.unregister(new);
                    }
                    self.failure = Some(reason);
                    return *self != previous;
                }
            }
            self.active = requested;
            *self != previous
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::collections::HashSet;
        #[test]
        fn release_or_removal_completes_only_the_current_voice_press() {
            let mut gesture = KeyGesture::default();
            assert!(!gesture.release(1));
            assert!(gesture.press(1));
            assert!(!gesture.press(1));
            assert!(!gesture.release(2));
            assert!(gesture.release(1));
            assert!(!gesture.release(1));
            assert!(gesture.press(2));
            assert!(!gesture.release(1));
            assert!(gesture.cancel());
            assert!(!gesture.release(2));
            assert!(!gesture.cancel());
            assert!(gesture.press(2));
            assert!(gesture.release(2));
        }
        #[derive(Default)]
        struct Desktop {
            occupied: HashSet<String>,
            registrations: usize,
            removals: usize,
        }
        impl OsRegistration for Desktop {
            fn register(&mut self, chord: &str) -> Result<(), Failure> {
                self.registrations += 1;
                if self.occupied.insert(chord.into()) {
                    Ok(())
                } else {
                    Err(Failure::Conflict)
                }
            }
            fn unregister(&mut self, chord: &str) -> Result<(), Failure> {
                self.removals += 1;
                self.occupied.remove(chord);
                Ok(())
            }
        }
        #[test]
        fn portal_hints_translate_recorder_names_to_xdg_keysyms() {
            assert_eq!(
                portal_hint("CmdOrCtrl+Shift+2").as_deref(),
                Some("CTRL+SHIFT+2")
            );
            assert_eq!(portal_hint("Ctrl+Enter").as_deref(), Some("CTRL+Return"));
            assert_eq!(portal_hint("Alt+ArrowLeft").as_deref(), Some("ALT+Left"));
            assert_eq!(portal_hint("Meta+Space").as_deref(), Some("LOGO+space"));
            assert_eq!(portal_hint("Ctrl+Shift+A").as_deref(), Some("CTRL+SHIFT+a"));
            assert_eq!(portal_hint("UnsupportedKey"), None);
        }
        #[test]
        fn conflict_retains_previous_working_binding_and_equal_edits_are_quiet() {
            let mut desktop = Desktop::default();
            let mut binding = Binding::default();
            assert!(binding.edit(Some("Ctrl+Shift+2".into()), &mut desktop));
            assert!(desktop.occupied.contains("Ctrl+Shift+2"));
            for _ in 0..1000 {
                assert!(!binding.edit(Some("Ctrl+Shift+2".into()), &mut desktop));
            }
            assert_eq!(desktop.registrations, 1);
            assert_eq!(desktop.removals, 0);
            desktop.occupied.insert("Ctrl+Shift+3".into());
            assert!(binding.edit(Some("Ctrl+Shift+3".into()), &mut desktop));
            assert_eq!(binding.failure, Some(Failure::Conflict));
            assert_eq!(binding.active.as_deref(), Some("Ctrl+Shift+2"));
            assert!(desktop.occupied.contains("Ctrl+Shift+2"));
            desktop.occupied.remove("Ctrl+Shift+3");
            assert!(binding.edit(Some("Ctrl+Shift+3".into()), &mut desktop));
            assert_eq!(binding.active.as_deref(), Some("Ctrl+Shift+3"));
            assert!(!desktop.occupied.contains("Ctrl+Shift+2"));
            assert!(binding.edit(Some("Ctrl+Shift+4".into()), &mut desktop));
            assert_eq!(binding.active.as_deref(), Some("Ctrl+Shift+4"));
            assert_eq!(binding.failure, None);
            assert!(!desktop.occupied.contains("Ctrl+Shift+2"));
            assert!(binding.edit(None, &mut desktop));
            assert_eq!(binding.active, None);
            assert!(!desktop.occupied.contains("Ctrl+Shift+4"));
        }
        #[test]
        fn recorder_releases_hotkey_and_restores_it_on_cancel_without_repeating_equal_transitions()
        {
            let mut desktop = Desktop::default();
            let mut binding = Binding::default();
            binding.edit(Some("Ctrl+Shift+2".into()), &mut desktop);
            binding.suspend(true, &mut desktop);
            assert!(desktop.occupied.is_empty());
            assert_eq!(binding.active, None);
            binding.suspend(true, &mut desktop);
            assert_eq!(desktop.removals, 1);
            binding.suspend(false, &mut desktop);
            assert!(desktop.occupied.contains("Ctrl+Shift+2"));
            assert_eq!(binding.active.as_deref(), Some("Ctrl+Shift+2"));
            binding.suspend(false, &mut desktop);
            assert_eq!(desktop.registrations, 2);
        }
    }
}
