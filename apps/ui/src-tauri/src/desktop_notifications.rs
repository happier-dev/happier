//! Actionable notifications are a transport. Guard authority stays in the UI Action route.
use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::Mutex;

#[cfg(target_os = "linux")]
#[path = "desktop_notifications/linux.rs"]
mod platform;
#[cfg(target_os = "macos")]
#[path = "desktop_notifications/macos.rs"]
mod platform;
#[cfg(target_os = "windows")]
#[path = "desktop_notifications/windows.rs"]
mod platform;

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct NotificationAction {
    pub id: String,
    // Presentation is already in the OS notification; launch payloads need routing only.
    #[serde(default, skip_serializing)]
    pub title: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DesktopNotification {
    pub identifier: String,
    #[serde(rename = "accountId")]
    pub account_id: String,
    #[serde(default, skip_serializing)]
    pub title: String,
    #[serde(default, skip_serializing)]
    pub body: String,
    #[serde(default, skip_serializing)]
    pub silent: bool,
    pub data: serde_json::Map<String, Value>,
    pub actions: Vec<NotificationAction>,
}

impl DesktopNotification {
    fn validate(&self) -> Result<(), String> {
        if self.identifier.is_empty() || self.account_id.is_empty() {
            return Err("invalid_notification".into());
        }
        Ok(())
    }

    fn presented(&self) -> Value {
        json!({ "request": { "identifier": self.identifier, "content": { "data": self.data, "accountId": self.account_id } } })
    }

    fn response(&self, action: &str) -> Option<Value> {
        if action != "default" && !self.actions.iter().any(|candidate| candidate.id == action) {
            return None;
        }
        Some(json!({ "actionIdentifier": action, "notification": self.presented() }))
    }

    #[cfg(any(target_os = "windows", test))]
    fn activation_url(&self, action: &str, scheme: &str) -> Option<String> {
        self.response(action)?;
        let payload = serde_json::to_string(&(self, action)).ok()?;
        let mut url = url::Url::parse(&format!("{scheme}://notification-action")).ok()?;
        url.query_pairs_mut().append_pair("payload", &payload);
        Some(url.into())
    }
}

#[cfg(any(target_os = "windows", test))]
fn activation_schemes(config: &tauri::Config) -> impl Iterator<Item = &str> {
    config.plugins.0.get("deep-link")
        .and_then(|plugin| plugin.get("desktop"))
        .and_then(|desktop| desktop.get("schemes"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

#[cfg(any(target_os = "windows", test))]
fn decode_activation_url(value: &str, config: &tauri::Config) -> Option<(DesktopNotification, String)> {
    let url = url::Url::parse(value).ok()?;
    if !activation_schemes(config).any(|scheme| scheme == url.scheme())
        || url.host_str() != Some("notification-action")
        || !matches!(url.path(), "" | "/")
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return None;
    }
    let mut pairs = url.query_pairs();
    let (key, payload) = pairs.next()?;
    if key != "payload" || pairs.next().is_some() {
        return None;
    }
    let (notification, action): (DesktopNotification, String) =
        serde_json::from_str(&payload).ok()?;
    notification.response(&action)?;
    Some((notification, action))
}

// Bridges native launch callbacks to the authenticated renderer. The OS notification,
// not a second disk store, retains the original envelope across process termination.
static PENDING_RESPONSES: std::sync::Mutex<Vec<Value>> = std::sync::Mutex::new(Vec::new());

pub(super) fn emit_action(
    app: Option<&AppHandle>,
    notification: &DesktopNotification,
    action: &str,
) {
    if let Some(response) = notification.response(action) {
        PENDING_RESPONSES.lock().unwrap().push(response);
        if let Some(app) = app {
            #[cfg(desktop)]
            // A notification click or action: the user asked.
            crate::window_chrome::request_show_main_window(app, crate::window_chrome::MainWindowRevealRequest::User);
            // Events wake the one consumer; draining also recovers pre-subscription arrivals.
            if let Err(error) = app.emit_to("main", "desktop-notification-action", ()) {
                log::warn!("Failed to wake desktop notification response consumer: {error}");
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn read_registered_activation(
    app: &AppHandle,
    value: &str,
) -> Option<(DesktopNotification, String)> {
    decode_activation_url(value, app.config())
}

#[cfg(target_os = "windows")]
pub fn handle_activation(app: &AppHandle, value: &str) {
    if let Some((notification, action)) = read_registered_activation(app, value) {
        emit_action(Some(app), &notification, &action);
    }
}

pub fn prepare() {
    #[cfg(target_os = "macos")]
    platform::prepare();
}

struct Presented {
    #[cfg(target_os = "linux")]
    notification: DesktopNotification,
    native: platform::Presented,
}

#[derive(Default)]
pub struct DesktopNotificationState {
    // Serializes OS acceptance and withdrawal: a removal cannot overtake an in-flight send.
    presented: Mutex<HashMap<String, Presented>>,
}

pub fn install(app: &AppHandle) {
    #[cfg(target_os = "macos")]
    platform::install(app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
    #[cfg(target_os = "windows")]
    for argument in std::env::args().skip(1) {
        if let Some((notification, action)) = read_registered_activation(app, &argument) {
            // Ready owns cold-launch window construction; this only preserves its input.
            emit_action(None, &notification, &action);
        }
    }
}

#[cfg(any(target_os = "linux", test))]
fn take_matching_entry<T>(
    presented: &mut HashMap<String, T>,
    identifier: &str,
    matches: impl FnOnce(&T) -> bool,
) -> Option<T> {
    if presented.get(identifier).is_some_and(matches) {
        presented.remove(identifier)
    } else {
        None
    }
}

#[cfg(target_os = "linux")]
pub(super) async fn retire_presented(
    app: &AppHandle,
    identifier: &str,
    handle: &std::sync::Arc<notify_rust::NotificationHandle>,
) {
    let state = app.state::<DesktopNotificationState>();
    let removed = {
        let mut presented = state.presented.lock().await;
        take_matching_entry(&mut presented, identifier, |entry| {
            entry.native.matches_handle(handle)
        })
    };
    drop(removed);
}

#[tauri::command]
pub fn desktop_notification_take_responses() -> Vec<Value> {
    std::mem::take(&mut *PENDING_RESPONSES.lock().unwrap())
}

#[tauri::command]
pub async fn desktop_notification_show(
    app: AppHandle,
    notification: DesktopNotification,
) -> Result<(), String> {
    notification.validate()?;
    let state = app.state::<DesktopNotificationState>();
    let mut presented = state.presented.lock().await;
    if presented.contains_key(&notification.identifier) {
        return Ok(());
    }
    let native = platform::show(&app, &notification).await?;
    presented.insert(
        notification.identifier.clone(),
        Presented {
            #[cfg(target_os = "linux")]
            notification,
            native,
        },
    );
    Ok(())
}

#[tauri::command]
pub async fn desktop_notification_remove(app: AppHandle, identifier: String) -> Result<(), String> {
    let state = app.state::<DesktopNotificationState>();
    let mut presented = state.presented.lock().await;
    if let Some(notification) = presented.get(&identifier) {
        notification.native.close(&app).await?;
        presented.remove(&identifier);
    } else {
        platform::remove(&app, &identifier).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn desktop_notification_list(app: AppHandle) -> Result<Vec<Value>, String> {
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    {
        let state = app.state::<DesktopNotificationState>();
        let mut presented = state.presented.lock().await;
        let delivered = platform::list(&app).await?;
        let identifiers: std::collections::HashSet<_> = delivered
            .iter()
            .map(|notification| notification.identifier.as_str())
            .collect();
        presented.retain(|identifier, _| identifiers.contains(identifier.as_str()));
        return Ok(delivered
            .iter()
            .map(DesktopNotification::presented)
            .collect());
    }
    #[cfg(target_os = "linux")]
    Ok(app
        .state::<DesktopNotificationState>()
        .presented
        .lock()
        .await
        .values()
        .map(|notification| notification.notification.presented())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app_config(schemes: &[&str]) -> tauri::Config {
        serde_json::from_value(json!({
            "identifier": "dev.happier.notification-test",
            "plugins": { "deep-link": { "desktop": { "schemes": schemes } } }
        })).unwrap()
    }

    #[test]
    fn click_only_notifications_preserve_the_bound_target_through_activation() {
        let notification: DesktopNotification = serde_json::from_value(json!({
            "identifier": "session-activity:home:s", "accountId": "owner", "title": "Ready", "body": "Finished",
            "data": { "kind": "session", "sessionId": "s", "serverUrl": "https://home.example", "accountId": "owner", "requestId": "request" },
            "actions": []
        })).unwrap();
        assert!(notification.validate().is_ok());
        let activation = notification.activation_url("default", "happier").unwrap();
        let (recovered, action) = decode_activation_url(&activation, &app_config(&["happier"])).unwrap();
        assert_eq!(recovered.response(&action), notification.response("default"));
        assert!(recovered.response("keep").is_none());
        let mut unbound = notification.clone();
        unbound.account_id.clear();
        assert!(unbound.validate().is_err());
        unbound.account_id = "owner".into();
        unbound.identifier.clear();
        assert!(unbound.validate().is_err());
    }

    #[test]
    fn only_an_envelope_action_or_the_default_click_carries_the_original_occurrence() {
        let notification: DesktopNotification = serde_json::from_value(json!({
            "identifier": "home:guard-stop:s:123", "accountId": "owner", "title": "Stopping", "body": "Finished",
            "data": { "stopAt": 123 }, "actions": [{ "id": "keep", "title": "Keep running" }]
        }))
        .unwrap();
        assert_eq!(
            notification.response("keep").unwrap()["notification"]["request"]["content"]["data"]
                ["stopAt"],
            123
        );
        assert_eq!(
            notification.response("default").unwrap()["actionIdentifier"],
            "default"
        );
        assert!(notification.response("arbitrary-action").is_none());
    }

    #[test]
    fn native_activation_roundtrips_each_app_channel_and_rejects_other_actions_and_urls() {
        let original: DesktopNotification = serde_json::from_value(json!({
            "identifier": "home:guard-stop:s:123", "accountId": "owner", "title": "Stopping <work>", "body": "Finished & ready",
            "data": { "serverId": "home", "accountId": "owner", "stopAt": 123 },
            "actions": [{ "id": "keep", "title": "Keep running" }]
        })).unwrap();
        for scheme in ["happier", "happier-preview", "happier-dev"] {
            let config = app_config(&[scheme]);
            let activation = original.activation_url("keep", scheme).unwrap();
            let (recovered, action) = decode_activation_url(&activation, &config).unwrap();
            assert_eq!(action, "keep");
            assert_eq!(recovered.response(&action), original.response("keep"));
            // Windows protocol dispatch normalizes an authority-only URL to a root path.
            let normalized = activation.replace("notification-action?", "notification-action/?");
            let (recovered, action) = decode_activation_url(&normalized, &config).unwrap();
            assert_eq!(recovered.response(&action), original.response("keep"));
            assert!(decode_activation_url(
                &activation.replace("notification-action?", "notification-action/unexpected?"), &config
            )
            .is_none());
            assert!(decode_activation_url(&format!("{activation}&payload=duplicate"), &config).is_none());
            assert!(
                decode_activation_url(&activation.replace("notification-action", "account"), &config)
                    .is_none()
            );
            assert!(decode_activation_url(&activation.replace(scheme, "https"), &config).is_none());
        }
        assert!(original.activation_url("unrecognized", "happier").is_none());
        let mut url = url::Url::parse("happier://notification-action").unwrap();
        url.query_pairs_mut().append_pair(
            "payload",
            &serde_json::to_string(&(&original, "unrecognized")).unwrap(),
        );
        assert!(decode_activation_url(url.as_str(), &app_config(&["happier"])).is_none());
    }

    #[test]
    fn activation_uses_the_apps_configured_scheme_instead_of_a_second_channel_list() {
        let config: tauri::Config = serde_json::from_value(json!({
            "identifier": "dev.happier.notification-test",
            "plugins": { "deep-link": { "desktop": { "schemes": ["happier-notification-test"] } } }
        })).unwrap();
        let notification: DesktopNotification = serde_json::from_value(json!({
            "identifier": "session-activity:home:s", "accountId": "owner",
            "data": { "sessionId": "s", "accountId": "owner" }, "actions": []
        })).unwrap();
        let scheme = config.plugins.0["deep-link"]["desktop"]["schemes"][0].as_str().unwrap();
        let activation = notification.activation_url("default", scheme).unwrap();
        let (recovered, action) = decode_activation_url(&activation, &config).unwrap();
        assert_eq!(recovered.response(&action), notification.response("default"));
        let unconfigured = notification.activation_url("default", "happier-dev").unwrap();
        assert!(decode_activation_url(&unconfigured, &config).is_none());
    }

    #[test]
    fn pre_renderer_arrival_is_consumed_once_without_an_app_handle() {
        let original: DesktopNotification = serde_json::from_value(json!({
            "identifier": "home:guard-stop:s:123", "accountId": "owner", "title": "Stopping", "body": "Finished",
            "data": { "stopAt": 123 }, "actions": [{ "id": "keep", "title": "Keep running" }]
        })).unwrap();
        emit_action(None, &original, "keep");
        assert_eq!(
            desktop_notification_take_responses(),
            vec![original.response("keep").unwrap()]
        );
        assert!(desktop_notification_take_responses().is_empty());
    }

    #[test]
    fn linux_presented_retirement_releases_matching_handles_and_preserves_same_id_replacements() {
        use std::sync::Arc;

        let mut presented: HashMap<String, Arc<u64>> = HashMap::new();

        // Action delivery or expiry/dismissal retires the matching handle and drops its ownership.
        let first = Arc::new(1u64);
        presented.insert("notice:a".to_owned(), Arc::clone(&first));
        let waiter_ref = Arc::clone(&first);
        let removed = take_matching_entry(&mut presented, "notice:a", |entry| Arc::ptr_eq(entry, &waiter_ref));
        assert!(removed.is_some());
        drop(removed);
        drop(waiter_ref);
        assert_eq!(Arc::strong_count(&first), 1, "only test's local Arc should remain");
        assert!(presented.is_empty());

        // Same-ID deduplication keeps the active entry while visible.
        let visible = Arc::new(2u64);
        presented.insert("notice:dup".to_owned(), Arc::clone(&visible));
        assert!(presented.contains_key("notice:dup"));

        // Explicit removal followed by same-ID replacement: stale waiter completion must not retire replacement.
        let explicit_removed = presented.remove("notice:dup");
        assert!(explicit_removed.is_some());
        let replacement = Arc::new(3u64);
        presented.insert("notice:dup".to_owned(), Arc::clone(&replacement));
        assert!(
            take_matching_entry(&mut presented, "notice:dup", |entry| Arc::ptr_eq(entry, &visible)).is_none(),
            "stale handle must not retire newer registration with same id"
        );
        assert!(presented.get("notice:dup").is_some_and(|entry| Arc::ptr_eq(entry, &replacement)));

        // Retiring the replacement itself clears the slot.
        let retired_replacement =
            take_matching_entry(&mut presented, "notice:dup", |entry| Arc::ptr_eq(entry, &replacement));
        assert!(retired_replacement.is_some());
        drop(retired_replacement);
        assert_eq!(Arc::strong_count(&replacement), 1);
        assert!(presented.is_empty());

        // Repeat notifications over time converge to zero retained entries and zero leaked handles.
        let mut weak_handles = Vec::new();
        for seq in 0..100u64 {
            let id = format!("notice:repeat:{seq}");
            let handle = Arc::new(seq);
            weak_handles.push(Arc::downgrade(&handle));
            presented.insert(id.clone(), Arc::clone(&handle));
            let waiter = Arc::clone(&handle);
            drop(handle);
            let retired = take_matching_entry(&mut presented, &id, |entry| Arc::ptr_eq(entry, &waiter));
            assert!(retired.is_some());
            drop(retired);
            drop(waiter);
        }
        assert!(presented.is_empty());
        assert!(
            weak_handles.iter().all(|w| w.upgrade().is_none()),
            "all retired handles must be released"
        );
    }
}
