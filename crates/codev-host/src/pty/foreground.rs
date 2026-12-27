use super::HostPtySession;

impl HostPtySession {
    pub fn has_foreground_process(&self) -> bool {
        self.shell_pid != 0 && shell_has_children(self.shell_pid)
    }

    pub fn has_foreground_job(&self) -> bool {
        #[cfg(unix)]
        {
            let leader = crate::util::lock_or_recover(&self.master).process_group_leader();
            self.shell_pid != 0
                && matches!(leader, Some(pid) if pid > 0 && pid as u32 != self.shell_pid)
        }
        #[cfg(windows)]
        self.has_foreground_process()
    }
}

// pgrep -P exits 0 when shell_pid has at least one child, 1 when none.
#[cfg(unix)]
fn shell_has_children(shell_pid: u32) -> bool {
    std::process::Command::new("pgrep")
        .args(["-P", &shell_pid.to_string()])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[cfg(windows)]
fn shell_has_children(shell_pid: u32) -> bool {
    use std::collections::{HashMap, HashSet};
    use std::mem::{size_of, zeroed};
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32First, Process32Next, PROCESSENTRY32, TH32CS_SNAPPROCESS,
    };
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE {
            return false;
        }
        let mut entry: PROCESSENTRY32 = zeroed();
        entry.dwSize = size_of::<PROCESSENTRY32>() as u32;
        let mut children_by_parent: HashMap<u32, Vec<u32>> = HashMap::new();
        if Process32First(snapshot, &mut entry) != 0 {
            loop {
                children_by_parent
                    .entry(entry.th32ParentProcessID)
                    .or_default()
                    .push(entry.th32ProcessID);
                if Process32Next(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
        let mut pending = vec![shell_pid];
        let mut visited = HashSet::new();
        let mut found = false;
        while let Some(parent) = pending.pop() {
            if !visited.insert(parent) {
                continue;
            }
            if let Some(children) = children_by_parent.get(&parent) {
                for child in children {
                    if visited.insert(*child) {
                        found = true;
                        pending.push(*child);
                    }
                }
            }
        }
        found
    }
}
