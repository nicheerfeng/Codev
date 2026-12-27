use super::*;
use portable_pty::native_pty_system;
struct ChildKillGuard {
    killer: Option<Box<dyn ChildKiller + Send + Sync>>,
}

impl ChildKillGuard {
    fn new(killer: Box<dyn ChildKiller + Send + Sync>) -> Self {
        Self {
            killer: Some(killer),
        }
    }

    fn disarm(&mut self) {
        self.killer = None;
    }
}

impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        if let Some(mut k) = self.killer.take() {
            let _ = k.kill();
        }
    }
}

impl PtyManager {
    pub(super) fn spawn(
        self: &Arc<Self>,
        cols: u16,
        rows: u16,
        cwd: String,
        cmd: CommandBuilder,
        origin: PtyOrigin,
    ) -> Result<(Arc<HostPtySession>, broadcast::Receiver<PtyOutputEvent>), String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (cols, rows) = (cols.clamp(1, 1000), rows.clamp(1, 500));
        let owner_client_id = (origin == PtyOrigin::Desktop).then(|| DESKTOP.to_owned());
        let shell_program = cmd.get_argv()[0].to_string_lossy().into_owned();
        #[cfg(windows)]
        let _conpty_guard = lock_or_recover(&CONPTY_LIFECYCLE_LOCK);

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize {
                rows,
                cols,
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| format!("创建 PTY 失败：{e}"))?;

        let mut child = pair
            .slave
            .spawn_command(cmd)
            .map_err(|e| format!("启动终端进程失败 ({shell_program}): {e}"))?;
        drop(pair.slave);
        let mut guard = ChildKillGuard::new(child.clone_killer());

        let shell_pid = child.process_id().unwrap_or(0);
        #[cfg(windows)]
        let job = if shell_pid > 0 {
            crate::proc::job::ProcessJob::create_for(shell_pid).ok()
        } else {
            None
        };

        let killer = child.clone_killer();
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("无法打开 PTY 读取端：{e}"))?;
        let writer = pair
            .master
            .take_writer()
            .map_err(|e| format!("无法打开 PTY 写入端：{e}"))?;

        let (tx, rx) = broadcast::channel(64);
        let (finished, exit_code) = tokio::sync::watch::channel(None);

        let session = Arc::new(HostPtySession {
            #[cfg(windows)]
            _job: job,
            id,
            cwd,
            origin,
            viewers: AtomicU32::new(0),
            shell: shell_program,
            shell_pid,
            killer: Mutex::new(killer),
            writer: Arc::new(Mutex::new(writer)),
            master: Mutex::new(pair.master),
            size: Mutex::new((cols, rows)),
            ring: Arc::new(Mutex::new(PtyRingBuffer::new(RING_BUFFER_CAPACITY))),
            tx,
            exit_code,
            active_controller: Mutex::new(owner_client_id),
        });

        #[cfg(windows)]
        drop(_conpty_guard);
        write_or_recover(&self.sessions).insert(id, session.clone());
        let manager = Arc::downgrade(self);
        let tx = session.tx.clone();
        let ring = session.ring.clone();
        let finish = move |code| {
            finished.send_replace(Some(code));
            let _ = tx.send(PtyOutputEvent::Exit { code });
            if let Some(s) = manager.upgrade().and_then(|m| m.remove(id)) {
                drop_host_session(s);
            }
        };
        let result = output::start(
            reader,
            session.writer.clone(),
            ring,
            session.tx.clone(),
            move || child.wait().map(|s| s.exit_code() as i32).unwrap_or(-1),
            finish,
        );
        if let Err(err) = result {
            self.remove(id);
            return Err(err.to_string());
        }
        guard.disarm();
        self.changed.send_replace(());
        Ok((session, rx))
    }
}
