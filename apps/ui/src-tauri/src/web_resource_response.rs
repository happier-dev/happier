//! Bundled HTML documents with a policy separate from the desktop shell.
use std::borrow::Cow;
use tauri::http::{
    header::{CONTENT_SECURITY_POLICY, CONTENT_TYPE},
    HeaderValue, Request, Response,
};

const STANDALONE_DOCUMENTS: &[(&str, &str, &[u8])] =
    include!("web_app_standalone_documents.generated.rs");

#[cfg(desktop)]
pub(crate) fn configure<'a, R: tauri::Runtime, M: tauri::Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    builder.on_web_resource_request(apply_guest_response)
}

fn apply_guest_response(request: Request<Vec<u8>>, response: &mut Response<Cow<'static, [u8]>>) {
    let uri = request.uri();
    let bundled_origin = match uri.scheme_str() {
        Some("tauri") => uri
            .authority()
            .is_some_and(|authority| authority == "localhost"),
        Some("http" | "https") => uri
            .authority()
            .is_some_and(|authority| authority == "tauri.localhost"),
        _ => false,
    };
    if !bundled_origin {
        return;
    }
    let Some(&(_, policy, body)) = STANDALONE_DOCUMENTS
        .iter()
        .find(|(path, _, _)| *path == uri.path())
    else {
        return;
    };

    // Tauri 2.12 applies the App CSP to bundled HTML before this hook.
    response
        .headers_mut()
        .insert(CONTENT_SECURITY_POLICY, HeaderValue::from_static(policy));
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    // Serve the real document even if the asset lookup fell back to index.html.
    *response.body_mut() = Cow::Borrowed(body);
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::http::header::{CONTENT_SECURITY_POLICY, CONTENT_TYPE};

    fn response() -> Response<Cow<'static, [u8]>> {
        Response::builder()
            .header(
                CONTENT_SECURITY_POLICY,
                "default-src 'self'; script-src 'self'; frame-ancestors 'none'",
            )
            .header(CONTENT_TYPE, "text/html")
            .body(Cow::Borrowed(b"<html>app fallback</html>".as_slice()))
            .unwrap()
    }

    #[test]
    fn opaque_guest_document_has_its_own_policy_and_canonical_body() {
        for uri in [
            "tauri://localhost/mcp-app-sandbox.html",
            "http://tauri.localhost/mcp-app-sandbox.html?guest=1",
            "https://tauri.localhost/mcp-app-sandbox.html",
        ] {
            let request = Request::builder().uri(uri).body(Vec::new()).unwrap();
            let mut response = response();
            apply_guest_response(request, &mut response);
            assert_eq!(
                response.headers()[CONTENT_SECURITY_POLICY],
                "frame-ancestors 'self'"
            );
            assert_eq!(response.headers()[CONTENT_TYPE], "text/html; charset=utf-8");
            assert_eq!(
                response.body().as_ref(),
                include_bytes!("../../public/mcp-app-sandbox.html")
            );
        }
    }

    #[test]
    fn office_editor_launch_replaces_the_app_body_and_policy_on_bundled_origins() {
        for origin in [
            "tauri://localhost",
            "http://tauri.localhost",
            "https://tauri.localhost",
        ] {
            let request = Request::builder()
                .uri(format!("{origin}/document-editor-start.html?guest=1"))
                .body(Vec::new())
                .unwrap();
            let mut response = response();
            apply_guest_response(request, &mut response);
            let policy = response.headers()[CONTENT_SECURITY_POLICY]
                .to_str()
                .unwrap();
            assert!(policy.starts_with("default-src 'none'; script-src 'sha256-"));
            assert!(
                policy.ends_with("; form-action https:; frame-ancestors 'self'; base-uri 'none'")
            );
            assert_eq!(response.headers()[CONTENT_TYPE], "text/html; charset=utf-8");
            assert_eq!(
                response.body().as_ref(),
                include_bytes!("../../public/document-editor-start.html")
            );
        }
    }

    #[test]
    fn app_and_external_responses_keep_the_app_policy_and_body() {
        for uri in [
            "tauri://localhost/index.html",
            "tauri://localhost/mcp-app-sandbox.html/other",
            "https://example.com/mcp-app-sandbox.html",
            "https://example.com/document-editor-start.html",
            "tauri://localhost/document-editor-start.html/extra",
            "tauri://other/mcp-app-sandbox.html",
            "tauri://localhost:1234/mcp-app-sandbox.html",
        ] {
            let request = Request::builder().uri(uri).body(Vec::new()).unwrap();
            let mut response = response();
            apply_guest_response(request, &mut response);
            assert_eq!(
                response.headers()[CONTENT_SECURITY_POLICY],
                "default-src 'self'; script-src 'self'; frame-ancestors 'none'"
            );
            assert_eq!(response.body().as_ref(), b"<html>app fallback</html>");
        }
    }
}
