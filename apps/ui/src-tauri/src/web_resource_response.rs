//! Response exceptions for the existing opaque HTML guest host.
use std::borrow::Cow;
use tauri::http::{
    header::{CONTENT_SECURITY_POLICY, CONTENT_TYPE},
    HeaderValue, Request, Response,
};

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
    if !bundled_origin || uri.path() != "/mcp-app-sandbox.html" {
        return;
    }

    // Tauri 2.12 applies the app CSP to every bundled HTML response. This opaque
    // guest has its own policy in the canonical public document; intersecting
    // it with the app policy would disable guest scripts and embedding.
    response.headers_mut().insert(
        CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("frame-ancestors 'self'"),
    );
    response.headers_mut().insert(
        CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    // Serve the real guest even if Tauri's asset lookup fell back to index.html.
    *response.body_mut() = Cow::Borrowed(include_bytes!("../../public/mcp-app-sandbox.html"));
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
    fn app_and_external_responses_keep_the_app_policy_and_body() {
        for uri in [
            "tauri://localhost/index.html",
            "tauri://localhost/mcp-app-sandbox.html/other",
            "https://example.com/mcp-app-sandbox.html",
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
