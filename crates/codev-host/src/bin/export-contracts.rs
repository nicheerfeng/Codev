use codev_host::agent_host::contracts::{render_ts_contracts, ts_contracts_output_path};
use std::fs;
use std::process;

fn main() {
    let check_only = std::env::args().skip(1).any(|arg| arg == "--check");
    let target = ts_contracts_output_path();
    let expected = render_ts_contracts();

    if check_only {
        match fs::read_to_string(&target) {
            Ok(actual) if actual.replace("\r\n", "\n") == expected => {
                println!("contracts up to date: {}", target.display());
            }
            Ok(_) => {
                eprintln!(
                    "contracts out of sync: {} (run `pnpm contracts:gen`)",
                    target.display()
                );
                process::exit(1);
            }
            Err(err) => {
                eprintln!("failed to read {}: {err}", target.display());
                process::exit(1);
            }
        }
        return;
    }

    if let Some(parent) = target.parent() {
        if let Err(err) = fs::create_dir_all(parent) {
            eprintln!("failed to create directory {}: {err}", parent.display());
            process::exit(1);
        }
    }
    if let Err(err) = fs::write(&target, expected) {
        eprintln!("failed to write {}: {err}", target.display());
        process::exit(1);
    }
    println!("wrote {}", target.display());
}
