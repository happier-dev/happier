pub(super) fn valid_bounds([x, y, width, height]: [f64; 4]) -> bool {
    [x, y, width, height, x + width, y + height]
        .into_iter()
        .all(f64::is_finite)
        && width > 0.
        && height > 0.
}

pub(super) fn valid_route(route: &str) -> bool {
    let path = route.split(['?', '#']).next().unwrap_or_default();
    let Some(path) = path.strip_prefix("/desktop/") else {
        return false;
    };
    !route.contains('\\')
        && !route.chars().any(char::is_control)
        && path.split('/').all(|segment| {
            !segment.is_empty()
                && segment != "."
                && segment != ".."
                && segment
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        })
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Input {
    PassThrough,
    Pointer,
    Keyboard,
}

pub(super) fn apply_input<E>(
    input: Input,
    mouse: impl FnOnce(bool) -> Result<(), E>,
    keyboard: impl FnOnce(bool),
) -> Result<(), E> {
    if input == Input::Keyboard {
        mouse(false)?;
        keyboard(true);
        Ok(())
    } else {
        keyboard(false);
        mouse(input == Input::PassThrough)
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ShortcutError<E> {
    Invalid,
    Registration(E),
}

pub(super) fn register_shortcut<S, E>(
    chord: &str,
    parse: impl FnOnce(&str) -> Result<S, ()>,
    register: impl FnOnce(&S) -> Result<(), E>,
) -> Result<S, ShortcutError<E>> {
    let shortcut = parse(chord).map_err(|_| ShortcutError::Invalid)?;
    register(&shortcut).map_err(ShortcutError::Registration)?;
    Ok(shortcut)
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum PaintError<E> {
    SurfaceUnavailable,
    Reveal(E),
}

pub(super) fn acknowledge_paint<W, I: Eq, E>(
    sender: &W,
    active: &W,
    instance: impl Fn(&W) -> Option<I>,
    reveal: impl FnOnce(&W) -> Result<(), E>,
) -> Result<(), PaintError<E>> {
    if !instance(sender).is_some_and(|sender| instance(active) == Some(sender)) {
        return Err(PaintError::SurfaceUnavailable);
    }
    reveal(active).map_err(PaintError::Reveal)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_invalid_bounds_but_accepts_negative_monitor_origins() {
        assert!(valid_bounds([-1920., -200., 800., 600.]));
        assert!(!valid_bounds([0., 0., 0., 600.]));
        assert!(!valid_bounds([0., 0., 800., -1.]));
        assert!(!valid_bounds([f64::NAN, 0., 800., 600.]));
        assert!(!valid_bounds([f64::MAX, 0., f64::MAX, 600.]));
    }

    #[test]
    fn accepts_only_local_surface_routes() {
        assert!(valid_route("/desktop/native-overlay?theme=dark"));
        assert!(!valid_route("https://example.test/desktop/overlay"));
        assert!(!valid_route("//example.test/desktop/overlay"));
        assert!(!valid_route("/desktop/\\example.test"));
        assert!(!valid_route("/desktop/../signin"));
        assert!(!valid_route("/desktop/%2e%2e/signin"));
    }

    #[test]
    fn late_ready_cannot_reveal_or_retire_the_reopened_surface() {
        use std::cell::Cell;

        struct Window {
            instance: Option<u32>,
        }

        let closed = Window { instance: None };
        let retiring = Window { instance: Some(1) };
        let replacement = Window { instance: Some(2) };
        let revealed = Cell::new(None);
        let acknowledge = |sender| {
            acknowledge_paint(
                sender,
                &replacement,
                |window| window.instance,
                |window| {
                    let instance = window.instance.ok_or("window destroyed")?;
                    revealed.set(Some(instance));
                    Ok::<_, &str>(())
                },
            )
        };

        // A reveal error enters teardown. Rejection must occur before reveal is called.
        assert_eq!(acknowledge(&closed), Err(PaintError::SurfaceUnavailable));
        assert_eq!(acknowledge(&retiring), Err(PaintError::SurfaceUnavailable));
        assert_eq!(revealed.get(), None);
        assert_eq!(acknowledge(&replacement), Ok(()));
        assert_eq!(revealed.get(), Some(2));
    }

    #[test]
    fn releasing_interactive_input_resigns_keyboard_and_restores_click_through() {
        use std::cell::RefCell;

        let native = RefCell::new((true, false)); // ignores mouse, owns keyboard
        let apply = |input| {
            apply_input(
                input,
                |ignore| {
                    native.borrow_mut().0 = ignore;
                    Ok::<_, ()>(())
                },
                |wanted| native.borrow_mut().1 = wanted,
            )
        };
        apply(Input::Keyboard).unwrap();
        assert_eq!(*native.borrow(), (false, true));
        apply(Input::Pointer).unwrap();
        assert_eq!(*native.borrow(), (false, false));
        apply(Input::Keyboard).unwrap();
        apply(Input::PassThrough).unwrap();
        assert_eq!(*native.borrow(), (true, false));
    }

    #[test]
    fn input_failure_does_not_take_keyboard_and_release_still_resigns_it() {
        use std::cell::Cell;

        let keyboard = Cell::new(false);
        let apply = |input| {
            apply_input(
                input,
                |_| Err("pointer error"),
                |wanted| keyboard.set(wanted),
            )
        };
        assert_eq!(apply(Input::Keyboard), Err("pointer error"));
        assert!(!keyboard.get());
        keyboard.set(true);
        assert_eq!(apply(Input::PassThrough), Err("pointer error"));
        assert!(!keyboard.get());
    }

    #[test]
    fn shortcut_registration_preserves_os_refusal_and_allows_retry() {
        let chord = "Control+Shift+F8";
        assert_eq!(
            register_shortcut(
                chord,
                |chord| Ok(chord.to_owned()),
                |_| Err("already registered")
            ),
            Err(ShortcutError::Registration("already registered")),
        );
        assert_eq!(
            register_shortcut(chord, |chord| Ok(chord.to_owned()), |_| Ok::<_, &str>(())),
            Ok(chord.to_owned()),
        );
        assert_eq!(
            register_shortcut("invalid", |_| Err::<String, _>(()), |_| unreachable!()),
            Err(ShortcutError::<&str>::Invalid),
        );
    }
}
