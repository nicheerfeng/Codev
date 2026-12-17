use super::*;
use std::time::Duration;

fn command(short: bool) -> CommandBuilder {
    #[cfg(windows)]
    let mut cmd = CommandBuilder::new("cmd.exe");
    #[cfg(windows)]
    cmd.args(["/D", if short { "/C" } else { "/K" }, "echo final-line"]);
    #[cfg(unix)]
    let mut cmd = CommandBuilder::new("/bin/sh");
    #[cfg(unix)]
    cmd.args([
        "-c",
        if short {
            "echo final-line"
        } else {
            "echo final-line; read x"
        },
    ]);
    cmd
}

#[test]
fn remote_directory_never_defaults_to_home() {
    let registry = WorkspaceRegistry::default();
    assert!(resolve_pty_cwd(&registry, None).is_err());
    let workspace = tempfile::tempdir().unwrap();
    registry.authorize(workspace.path()).unwrap();
    assert_eq!(
        resolve_pty_cwd(&registry, None).unwrap(),
        workspace.path().canonicalize().unwrap()
    );
    let outside = tempfile::tempdir().unwrap();
    assert!(resolve_pty_cwd(&registry, outside.path().to_str()).is_err());
}

#[tokio::test]
async fn fast_exit_is_drained_before_removal() {
    let manager = Arc::new(PtyManager::new());
    let mut changes = manager.changed.subscribe();
    let (session, mut rx) = manager
        .open_local(90, 24, String::new(), command(true))
        .unwrap();
    tokio::time::timeout(Duration::from_secs(8), async {
        while !manager.list().is_empty() {
            changes.changed().await.unwrap();
        }
    })
    .await
    .expect("child was not reaped");
    let mut data = Vec::new();
    loop {
        match rx.try_recv().unwrap() {
            PtyOutputEvent::Data { bytes, .. } => data.extend_from_slice(&bytes),
            PtyOutputEvent::Exit { code } => {
                assert_eq!(code, 0);
                break;
            }
            PtyOutputEvent::Control => unreachable!(),
        }
    }
    assert!(String::from_utf8_lossy(&data).contains("final-line"));
    assert_eq!(session.ring.lock().unwrap().replay_from(0).0, data);
    assert!(rx.try_recv().is_err());
}

#[test]
fn reload_preserves_shared_and_remote_sessions_and_controls_are_per_connection() {
    let manager = Arc::new(PtyManager::new());
    let (session, _) = manager
        .open_local(90, 24, String::new(), command(false))
        .unwrap();
    let (remote, _) = manager
        .spawn(90, 24, String::new(), command(false), PtyOrigin::Remote)
        .unwrap();
    let first = manager.attach(session.id).unwrap();
    let second = manager.attach(session.id).unwrap();
    assert_eq!(manager.close_desktop_orphans(), 0);
    assert!(!session.resize(45, 24, &first.client, false).unwrap());
    assert!(session.resize(45, 24, &first.client, true).unwrap());
    assert!(!session.resize(90, 24, DESKTOP, false).unwrap());
    assert!(session.resize(60, 24, &second.client, true).unwrap());
    drop(first);
    assert_eq!(
        session.info().active_controller.as_deref(),
        Some(second.client.as_str())
    );
    drop(second);
    assert!(session.info().active_controller.is_none());
    assert!(session.resize(90, 24, DESKTOP, true).unwrap());
    assert_eq!(session.info().cols, 90);
    assert_eq!(manager.close_desktop_orphans(), 1);
    assert_eq!(manager.list()[0].id, remote.id);
    assert_eq!(manager.shutdown_all(), 1);
}

#[tokio::test]
async fn single_byte_flushes_without_another_read() {
    use std::io::{Cursor, Read};
    use std::sync::mpsc;
    struct Block(mpsc::Receiver<()>);
    impl Read for Block {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            let _ = self.0.recv();
            Ok(0)
        }
    }
    let (release, blocked) = mpsc::channel();
    let (stop, wait) = mpsc::channel();
    let reader = Cursor::new(vec![b'X']).chain(Block(blocked));
    let (tx, mut rx) = broadcast::channel(2);
    let (done, finished) = mpsc::channel();
    output::start(
        Box::new(reader),
        Arc::new(Mutex::new(Box::new(std::io::sink()))),
        Arc::new(Mutex::new(PtyRingBuffer::new(1024))),
        tx,
        move || {
            let _ = wait.recv();
            0
        },
        move |code| {
            let _ = done.send(code);
        },
    )
    .unwrap();
    let event = tokio::time::timeout(Duration::from_secs(2), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(event,PtyOutputEvent::Data{bytes,end_seq:1} if &*bytes==b"X"));
    release.send(()).unwrap();
    stop.send(()).unwrap();
    assert_eq!(finished.recv_timeout(Duration::from_secs(2)).unwrap(), 0);
}
