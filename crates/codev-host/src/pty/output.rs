use super::{da_filter::DaFilter, PtyOutputEvent, PtyRingBuffer};
use crate::util::lock_or_recover;
use std::io::{self, Read, Write};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Duration;
use tokio::sync::broadcast;

pub const OVERFLOW: &[u8] = b"\x1bc\x1b[2m[Codev: dropped output due to backpressure]\x1b[0m\r\n";
const CHUNK: usize = 64 * 1024;
const MAX_PENDING: usize = 4 * 1024 * 1024;

#[derive(Default)]
struct Pending {
    data: Vec<u8>,
    eof: bool,
    exit: Option<i32>,
}

pub(super) fn start(
    mut reader: Box<dyn Read + Send>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    ring: Arc<Mutex<PtyRingBuffer>>,
    tx: broadcast::Sender<PtyOutputEvent>,
    wait: impl FnOnce() -> i32 + Send + 'static,
    finish: impl FnOnce(i32) + Send + 'static,
) -> io::Result<()> {
    let pending = Arc::new((Mutex::new(Pending::default()), Condvar::new()));
    let read_pending = pending.clone();
    thread::Builder::new()
        .name("pty-reader".into())
        .spawn(move || {
            let (lock, cv) = &*read_pending;
            let mut filter = DaFilter::new();
            let mut buf = [0; 16384];
            let mut out = Vec::new();
            loop {
                let n = match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => n,
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                };
                out.clear();
                filter.process(&buf[..n], &mut out, |response| {
                    let _ = lock_or_recover(&writer).write_all(response);
                });
                if out.is_empty() {
                    continue;
                }
                let mut p = lock_or_recover(lock);
                if p.exit.is_some() {
                    break;
                }
                if p.data.len() + out.len() > MAX_PENDING {
                    p.data.clear();
                    p.data.extend_from_slice(OVERFLOW);
                }
                p.data.extend_from_slice(&out);
                cv.notify_all();
            }
            lock_or_recover(lock).eof = true;
            cv.notify_all();
        })?;
    let wait_pending = pending.clone();
    thread::Builder::new()
        .name("pty-wait".into())
        .spawn(move || {
            let code = wait();
            let (lock, cv) = &*wait_pending;
            let p = lock_or_recover(lock);
            #[cfg(windows)]
            let mut p = cv
                .wait_timeout_while(p, Duration::from_millis(50), |p| !p.eof)
                .unwrap_or_else(|e| e.into_inner())
                .0;
            #[cfg(not(windows))]
            let mut p = cv
                .wait_while(p, |p| !p.eof)
                .unwrap_or_else(|e| e.into_inner());
            if !p.eof {
                log::warn!("PTY read drain timed out");
            }
            p.exit = Some(code);
            cv.notify_all();
        })?;
    thread::Builder::new()
        .name("pty-flush".into())
        .spawn(move || {
            let (lock, cv) = &*pending;
            loop {
                let p = cv
                    .wait_while(lock_or_recover(lock), |p| {
                        p.data.is_empty() && p.exit.is_none()
                    })
                    .unwrap_or_else(|e| e.into_inner());
                let mut p = cv
                    .wait_timeout_while(p, Duration::from_millis(4), |p| {
                        !p.eof && p.exit.is_none() && p.data.len() < CHUNK
                    })
                    .unwrap_or_else(|e| e.into_inner())
                    .0;
                let data = std::mem::take(&mut p.data);
                let exit = p.exit;
                drop(p);
                for chunk in data.chunks(CHUNK) {
                    let end_seq = lock_or_recover(&ring).push(chunk);
                    let _ = tx.send(PtyOutputEvent::Data {
                        end_seq,
                        bytes: Arc::from(chunk),
                    });
                }
                if let Some(code) = exit {
                    finish(code);
                    break;
                }
            }
        })?;
    Ok(())
}
