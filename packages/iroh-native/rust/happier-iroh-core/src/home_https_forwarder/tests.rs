use super::*;
use http::header::{COOKIE, ORIGIN, SET_COOKIE};

#[test]
fn rejects_admission_without_one_matching_capability_and_refuses_proxy_requests() {
    let origin = "https://home.example.test:8443".parse().unwrap();
    let capability = HeaderValue::from_static("test-capability");
    let mut request = Request::builder().uri("/home/health").body(()).unwrap();
    assert_eq!(
        prepare_request(&mut request, &origin, &capability),
        Err(StatusCode::FORBIDDEN),
    );
    request.headers_mut().append(ADMISSION, capability.clone());
    request.headers_mut().append(ADMISSION, capability.clone());
    assert_eq!(
        prepare_request(&mut request, &origin, &capability),
        Err(StatusCode::FORBIDDEN),
    );
    request.headers_mut().remove(ADMISSION);
    request.headers_mut().insert(ADMISSION, capability.clone());
    *request.uri_mut() = "https://another-home.example.test/home/health".parse().unwrap();
    assert_eq!(
        prepare_request(&mut request, &origin, &capability),
        Err(StatusCode::BAD_REQUEST),
    );
    *request.uri_mut() = "/home/health".parse().unwrap();
    *request.method_mut() = Method::CONNECT;
    assert_eq!(
        prepare_request(&mut request, &origin, &capability),
        Err(StatusCode::BAD_REQUEST),
    );
}

#[test]
fn fixes_the_upstream_and_only_preserves_the_websocket_upgrade_fields() {
    let origin = "https://home.example.test:8443".parse().unwrap();
    let capability = HeaderValue::from_static("test-capability");
    let mut request = Request::builder()
        .uri("/prefix/v1/updates?transport=websocket&x=%2F")
        .header(ADMISSION, &capability)
        .header(header::CONNECTION, "close, upgrade, X-Remove-Me")
        .header("x-remove-me", "private-hop")
        .header(header::UPGRADE, "websocket")
        .header(header::HOST, "127.0.0.1:39193")
        .header(ORIGIN, "http://127.0.0.1:39193")
        .header(COOKIE, "local=unrelated")
        .body(())
        .unwrap();

    assert_eq!(prepare_request(&mut request, &origin, &capability), Ok(true));
    assert_eq!(request.uri(), "https://home.example.test:8443/prefix/v1/updates?transport=websocket&x=%2F");
    assert_eq!(request.headers()[header::HOST], "home.example.test:8443");
    assert_eq!(request.headers()[ORIGIN], "https://home.example.test:8443");
    assert_eq!(request.headers()[header::CONNECTION], "upgrade");
    assert_eq!(request.headers()[header::UPGRADE], "websocket");
    for name in [ADMISSION, "x-remove-me", COOKIE.as_str()] {
        assert!(!request.headers().contains_key(name));
    }
}

#[test]
fn response_metadata_cannot_be_forged_and_cannot_trigger_local_redirects() {
    let mut response = Response::builder()
        .status(StatusCode::TEMPORARY_REDIRECT)
        .header(header::LOCATION, "https://other.example.test/account")
        .header(FORWARDED_STATUS, "200")
        .header(LOCAL_FAILURE, "client_certificate_required")
        .header(SET_COOKIE, "gateway=secret")
        .body(())
        .unwrap();
    prepare_response(&mut response, false);
    assert!(!response.status().is_redirection());
    assert_eq!(response.headers()[FORWARDED_STATUS], "307");
    assert_eq!(response.headers()[header::LOCATION], "https://other.example.test/account");
    assert!(!response.headers().contains_key(LOCAL_FAILURE));
    assert!(!response.headers().contains_key(SET_COOKIE));
}
