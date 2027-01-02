use super::PTY_MAX_UNACKED_BYTES;
use crate::agent_host::{
    coordinator::Host,
    protocol::{Command, Principal},
    server::start_local,
};
use crate::pty::{HostPtySession, PtyManager, PtyOutputEvent};
use futures_util::{SinkExt, StreamExt};
use portable_pty::CommandBuilder;
use serde_json::{json, Value};
use std::{net::Ipv4Addr, sync::Arc, time::Duration};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::{client::IntoClientRequest, Message};
use tokio_tungstenite::{client_async, WebSocketStream};

type Client = WebSocketStream<TcpStream>;

async fn next(client: &mut Client) -> Message {
    client.next().await.expect("socket closed early").unwrap()
}

// Drive the actual ring and broadcast without depending on shell throughput.
fn publish(session: &HostPtySession, bytes: Arc<[u8]>) -> u64 {
    let end_seq = session.ring.lock().unwrap().push(&bytes);
    session
        .tx
        .send(PtyOutputEvent::Data { end_seq, bytes })
        .unwrap();
    end_seq
}

async fn connect_viewer() -> (
    tempfile::TempDir,
    Arc<Host>,
    Arc<HostPtySession>,
    Client,
    Principal,
) {
    #[cfg(windows)]
    let mut cmd = CommandBuilder::new("cmd.exe");
    #[cfg(windows)]
    cmd.args(["/D", "/Q", "/K"]);
    #[cfg(unix)]
    let cmd = CommandBuilder::new("/bin/cat");

    let manager = Arc::new(PtyManager::new());
    let (session, _) = manager.open_local(80, 24, String::new(), cmd).unwrap();
    let tmp = tempfile::tempdir().unwrap();
    let host = Host::open_with_pty(
        tmp.path().join("host"),
        tmp.path().join("web"),
        manager.clone(),
    )
    .unwrap();
    assert!(Arc::ptr_eq(&host.pty.get(session.id).unwrap(), &session));
    // Only the ephemeral loopback listener is bound. No production devices or settings.
    let issued = host.create_device_token("PTY test").unwrap();
    let token = issued["token"].as_str().unwrap();
    let principal = host.authenticate(token).unwrap();
    host.remote_enabled
        .store(true, std::sync::atomic::Ordering::Release);
    let port = start_local(host.clone()).await.unwrap();
    let mut req = format!("ws://127.0.0.1:{port}/v1/pty/{}/ws", session.id)
        .into_client_request()
        .unwrap();
    req.headers_mut()
        .insert("authorization", format!("Bearer {token}").parse().unwrap());
    let tcp = TcpStream::connect((Ipv4Addr::LOCALHOST, port))
        .await
        .unwrap();
    let (mut client, _) = client_async(req, tcp).await.unwrap();
    loop {
        if let Message::Text(text) = next(&mut client).await {
            if serde_json::from_str::<Value>(&text).unwrap()["type"] == "control" {
                break;
            }
        }
    }
    (tmp, host, session, client, principal)
}

async fn slow_viewer(resume: bool) {
    let (_tmp, host, session, mut client, _) = connect_viewer().await;
    let manager = &host.pty;
    let chunk: Arc<[u8]> = vec![b'x'; 64 * 1024].into();
    for _ in 0..16 {
        publish(&session, chunk.clone());
    }
    let paused_at = loop {
        if let Message::Binary(bytes) = next(&mut client).await {
            let cursor = u64::from_be_bytes(bytes[..8].try_into().unwrap());
            if cursor >= PTY_MAX_UNACKED_BYTES as u64 {
                break cursor;
            }
        }
    };
    let tail = b"after-pause";
    let tail_end = publish(&session, Arc::from(&tail[..]));
    // A partial ACK exactly at the low watermark must not resume ordinary output.
    let seq = paused_at - (PTY_MAX_UNACKED_BYTES / 2) as u64;
    client
        .send(Message::Text(
            json!({"type":"ack","seq":seq}).to_string().into(),
        ))
        .await
        .unwrap();
    client
        .send(Message::Ping(b"paused".to_vec().into()))
        .await
        .unwrap();
    loop {
        match next(&mut client).await {
            Message::Pong(p) if p.as_ref() == b"paused" => break,
            Message::Binary(_) => panic!("sent output before ACK recovery"),
            _ => {}
        }
    }
    if resume {
        client
            .send(Message::Text(
                json!({"type":"ack","seq":paused_at}).to_string().into(),
            ))
            .await
            .unwrap();
    } else {
        manager.close(session.id).unwrap();
    }
    let mut got_tail = false;
    loop {
        match next(&mut client).await {
            Message::Binary(bytes) => {
                if bytes[8..].windows(tail.len()).any(|s| s == tail) {
                    assert!(!got_tail);
                    assert!(u64::from_be_bytes(bytes[..8].try_into().unwrap()) >= tail_end);
                    got_tail = true;
                    if resume {
                        manager.close(session.id).unwrap();
                    }
                }
            }
            Message::Text(text)
                if serde_json::from_str::<Value>(&text).unwrap()["type"] == "exit" =>
            {
                assert!(got_tail);
                break;
            }
            _ => {}
        }
    }
    host.close_all();
}

#[tokio::test]
async fn paused_viewer_receives_tail_and_exit_without_further_ack() {
    tokio::time::timeout(Duration::from_secs(10), slow_viewer(false))
        .await
        .unwrap();
}

#[tokio::test]
async fn ack_resumes_buffered_output_without_another_write() {
    tokio::time::timeout(Duration::from_secs(10), slow_viewer(true))
        .await
        .unwrap();
}

#[tokio::test]
async fn viewer_permissions_apply_to_both_commands_and_live_resize() {
    tokio::time::timeout(Duration::from_secs(10), async {
        let (_tmp, host, session, mut client, viewer) = connect_viewer().await;
        host.set_device_write(&viewer.id, false).unwrap();
        let close = Command {
            request_id: "read-only-close".into(),
            operation: "pty.close".into(),
            session_id: None,
            instance_id: None,
            payload: json!({"id": session.id}),
        };
        assert!(host.execute_pty_command(&viewer, &close).await.is_err());
        let resize = Message::Text(
            json!({
                "type": "resize", "cols": 42, "rows": 18, "force": true
            })
            .to_string()
            .into(),
        );
        client.send(resize.clone()).await.unwrap();
        client
            .send(Message::Ping(b"check".to_vec().into()))
            .await
            .unwrap();
        loop {
            if let Message::Pong(bytes) = next(&mut client).await {
                if bytes.as_ref() == b"check" {
                    break;
                }
            }
        }
        assert_eq!(session.info().cols, 80);
        assert_eq!(
            session.info().active_controller.as_deref(),
            Some(crate::pty::DESKTOP)
        );
        host.set_device_write(&viewer.id, true).unwrap();
        client.send(resize).await.unwrap();
        loop {
            if let Message::Text(text) = next(&mut client).await {
                let msg = serde_json::from_str::<Value>(&text).unwrap();
                if msg["type"] == "control" && msg["owns"] == true {
                    assert_eq!(msg["cols"], 42);
                    assert_eq!(msg["rows"], 18);
                    break;
                }
            }
        }
        assert_eq!(session.info().cols, 42);
        host.close_all();
    })
    .await
    .unwrap();
}

// Run explicitly on Windows. The real ConPTY output rate depends on the machine.
#[cfg(windows)]
#[tokio::test]
#[ignore = "manual ConPTY and loopback WebSocket smoke"]
async fn windows_shared_shell_smoke() {
    tokio::time::timeout(Duration::from_secs(30), async {
        let (_tmp, host, session, mut client, _) = connect_viewer().await;
        let local = session.clone();
        tokio::task::spawn_blocking(move || local.write_input(b"set CODEV_SIDE=desktop\r"))
            .await.unwrap().unwrap();
        client.send(Message::Binary(
            b"echo %CODEV_SIDE%-to-web\rset CODEV_SIDE=web\recho ready-%CODEV_SIDE%\r".to_vec().into()
        )).await.unwrap();
        let mut output = Vec::new();
        while !String::from_utf8_lossy(&output).contains("ready-web") {
            if let Message::Binary(bytes) = next(&mut client).await {
                output.extend_from_slice(&bytes[8..]);
            }
        }
        assert!(String::from_utf8_lossy(&output).contains("desktop-to-web"));
        let local = session.clone();
        tokio::task::spawn_blocking(move || local.write_input(
            b"for /L %i in (1,1,10000) do @echo %i-abcdefghijklmnopqrstuvwxyz0123456789\recho %CODEV_SIDE%-to-desktop\rexit 0\r"
        )).await.unwrap().unwrap();
        loop {
            match next(&mut client).await {
                Message::Binary(bytes) => output.extend_from_slice(&bytes[8..]),
                Message::Text(text) => {
                    let frame = serde_json::from_str::<Value>(&text).unwrap();
                    if frame["type"] == "exit" {
                        assert_eq!(frame["code"], 0);
                        break;
                    }
                }
                _ => {}
            }
        }
        assert!(String::from_utf8_lossy(&output).contains("web-to-desktop"));
        let (tail, _, truncated) = session.ring.lock().unwrap().replay_from(0);
        assert!(truncated);
        assert!(String::from_utf8_lossy(&tail).contains("web-to-desktop"));
        host.close_all();
    })
    .await
    .expect("shared shell did not finish");
}
