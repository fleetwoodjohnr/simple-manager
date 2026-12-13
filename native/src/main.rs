//! `sm-native inventory`: the installed-apps scan from Simple Setup's discovery engine, as JSON
//! on stdout. Read-only: it only lists what package managers and the file system report.

use std::process::ExitCode;

use simple_setup_core::discovery::{ScanOptions, scan};
use simple_setup_core::store::UserApps;

fn main() -> ExitCode {
    match std::env::args().nth(1).as_deref() {
        Some("inventory") => match scan(&ScanOptions::default(), &UserApps::default()) {
            Ok(inv) => {
                println!("{}", serde_json::to_string(&inv).expect("inventory serializes"));
                ExitCode::SUCCESS
            }
            Err(e) => {
                eprintln!("{e}");
                ExitCode::FAILURE
            }
        },
        Some("version") => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        _ => {
            eprintln!("usage: sm-native inventory | version");
            ExitCode::from(2)
        }
    }
}
