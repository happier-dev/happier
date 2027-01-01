//! Main-window reveal intent and the first-content handoff.

// An unmapped GTK window can report a zero- or one-pixel WebKit viewport.
// Map the requested opaque work window before waiting for its content layout.
pub(crate) const MAP_WORK_WINDOW_BEFORE_CONTENT: bool = cfg!(target_os = "linux");

/// Who asked for the main window. `User`: the Dock, the app icon or launching it again, a tray or
/// menu item, a shortcut, a notification click. `App`: the app itself (its launch reveal, which a
/// login item or `open -g` starts in the background, a restored window, a renderer request).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum MainWindowRevealRequest {
    User,
    App,
    Shortcut { activation_token: Option<String> },
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum ShortcutAction { Reveal, Hide, Keep }

pub(crate) fn shortcut_action(visible: bool, minimized: bool, focused: bool, fullscreen: bool) -> ShortcutAction {
    if !visible || minimized || !focused {
        ShortcutAction::Reveal
    } else if fullscreen {
        ShortcutAction::Keep
    } else {
        ShortcutAction::Hide
    }
}

/// A reveal takes keyboard focus only when the user asked for the window, or when Happier is
/// already the active app (focus then moves inside Happier). Otherwise it must not take focus from
/// the app the user is working in.
pub(crate) fn reveal_takes_focus(request: &MainWindowRevealRequest, app_active: bool) -> bool {
    *request != MainWindowRevealRequest::App || app_active
}

#[derive(Default)]
pub(crate) struct MainWindowPresentation {
    maps_before_content: bool,
    rendered: bool,
    requested: bool,
    pending_user: Option<MainWindowRevealRequest>,
}

impl MainWindowPresentation {
    pub(crate) fn for_host() -> Self {
        Self {
            maps_before_content: MAP_WORK_WINDOW_BEFORE_CONTENT,
            ..Self::default()
        }
    }

    pub(crate) fn maps_before_content(&self) -> bool {
        self.maps_before_content
    }

    /// Returns who asked when the window can be mapped without waiting for layout.
    pub(crate) fn request_show(&mut self, request: MainWindowRevealRequest) -> Option<MainWindowRevealRequest> {
        self.requested = true;
        if self.rendered || self.maps_before_content {
            self.pending_user = None;
            return Some(request);
        }
        if matches!(request, MainWindowRevealRequest::Shortcut { .. })
            || (request == MainWindowRevealRequest::User && self.pending_user.is_none())
        {
            self.pending_user = Some(request);
        }
        None
    }

    /// The first rendered content reveals a requested window: returns who asked, `User` when any
    /// request since the last reveal came from the user.
    pub(crate) fn content_rendered(&mut self) -> Option<MainWindowRevealRequest> {
        let reveal = !self.rendered && self.requested;
        self.rendered = true;
        if !reveal {
            return None;
        }
        Some(self.pending_user.take().unwrap_or(MainWindowRevealRequest::App))
    }

    /// Returns whether the native host should hide the window for this load.
    pub(crate) fn loading(&mut self, visible: bool) -> bool {
        self.requested = if self.rendered { visible } else { self.requested || visible };
        self.rendered = false;
        !self.maps_before_content
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use MainWindowRevealRequest::{App, User};

    #[test]
    fn a_covered_or_minimized_window_reveals_and_only_the_focused_window_hides() {
        assert_eq!(shortcut_action(true, false, false, false), ShortcutAction::Reveal);
        assert_eq!(shortcut_action(true, true, true, false), ShortcutAction::Reveal);
        assert_eq!(shortcut_action(false, false, false, false), ShortcutAction::Reveal);
        assert_eq!(shortcut_action(true, false, true, false), ShortcutAction::Hide);
        assert_eq!(shortcut_action(true, false, true, true), ShortcutAction::Keep);
    }

    #[test]
    fn shortcut_reveal_survives_the_tray_window_first_content_handoff() {
        let mut presentation = MainWindowPresentation::default();
        let shortcut = MainWindowRevealRequest::Shortcut { activation_token: None };
        assert!(presentation.request_show(shortcut.clone()).is_none());
        assert!(presentation.request_show(User).is_none());
        assert!(presentation.request_show(App).is_none());
        assert_eq!(presentation.content_rendered(), Some(shortcut));
        assert!(presentation.content_rendered().is_none());
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn linux_maps_the_requested_window_before_webkit_content_layout() {
        let mut presentation = MainWindowPresentation::for_host();
        assert_eq!(presentation.content_rendered(), None, "a hidden startup has no reveal request");
        assert!(!presentation.loading(false));
        assert_eq!(presentation.request_show(App), Some(App));
        assert!(!presentation.loading(true), "navigating must leave the WebKit view mapped");
        assert_eq!(presentation.request_show(User), Some(User));
        assert_eq!(presentation.content_rendered(), Some(App));
        assert_eq!(presentation.content_rendered(), None);
    }

    #[test]
    fn startup_and_reopen_wait_for_content_then_reveal_once() {
        let mut presentation = MainWindowPresentation::default();
        assert!(presentation.request_show(App).is_none(), "a blank transparent window must stay hidden");
        assert!(presentation.request_show(App).is_none());
        assert!(presentation.content_rendered().is_some());
        presentation.loading(false);
        assert!(presentation.content_rendered().is_none(), "reloading a hidden window must not reopen it");
        assert!(presentation.content_rendered().is_none(), "repeated layouts must not steal focus");
        assert!(presentation.request_show(User).is_some(), "rendered windows can be reopened");
    }

    #[test]
    fn hidden_boot_stays_hidden_and_reload_requires_new_content() {
        let mut presentation = MainWindowPresentation::default();
        assert!(presentation.content_rendered().is_none());
        assert!(presentation.request_show(App).is_some());
        presentation.loading(true);
        assert!(presentation.request_show(App).is_none(), "reload cannot expose an empty webview");
        assert!(presentation.content_rendered().is_some());
    }

    #[test]
    fn a_background_launch_reveals_without_the_user_and_a_user_request_is_kept_until_the_reveal() {
        // A login item or `open -g` launch: only the app asked.
        let mut background = MainWindowPresentation::default();
        background.request_show(App);
        assert_eq!(background.content_rendered(), Some(App));
        // The Dock clicked while the first content is still rendering.
        let mut reopened = MainWindowPresentation::default();
        reopened.request_show(App);
        reopened.request_show(User);
        assert_eq!(reopened.content_rendered(), Some(User));
        // Once revealed, a later app request does not inherit that user request.
        reopened.loading(true);
        reopened.request_show(App);
        assert_eq!(reopened.content_rendered(), Some(App));
        assert_eq!(reopened.request_show(App), Some(App));
    }

    #[test]
    fn only_the_user_or_an_already_active_happier_moves_focus() {
        assert!(!reveal_takes_focus(&App, false), "a background reveal must not take focus from another app");
        assert!(reveal_takes_focus(&App, true));
        assert!(reveal_takes_focus(&User, false));
        assert!(reveal_takes_focus(&User, true));
    }
}
