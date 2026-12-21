//! `sm-native inventory`: the installed-apps scan from Simple Setup's discovery engine, as JSON
//! on stdout. Read-only: it only lists what package managers and the file system report.
//!
//! `sm-native github` and `sm-native verify`: Simple Setup's release-file choice and checksum
//! rules over release JSON given on stdin. They never touch the network: Simple Manager fetches
//! the releases itself, so no token it wasn't given (such as the GitHub CLI's) is ever sent.

use std::cmp::Ordering;
use std::io::{Read, Write};
use std::process::ExitCode;

use serde_json::{Value, json};
use simple_setup_core::catalog::{self, Release, Want};
use simple_setup_core::discovery::{ScanOptions, scan};
use simple_setup_core::store::UserApps;

fn main() -> ExitCode {
    let cmd = std::env::args().nth(1);
    let result = match cmd.as_deref() {
        Some("inventory") => scan(&ScanOptions::default(), &UserApps::default())
            .map(|inv| serde_json::to_value(&inv).expect("inventory serializes"))
            .map_err(|e| e.to_string()),
        Some("github") => stdin().and_then(|input| {
            let home = std::env::home_dir().unwrap_or_default();
            let info = simple_setup_core::probe::detect(&home, false).map_err(|e| e.to_string())?;
            github(&input, Want::for_system(&info, info.device.platform))
        }),
        Some("verify") => stdin().and_then(|input| verify(&input)),
        Some("version") => Ok(json!(env!("CARGO_PKG_VERSION"))),
        _ => {
            let _ = writeln!(std::io::stderr(), "usage: sm-native inventory | github | verify | version");
            return ExitCode::from(2);
        }
    };
    // Written, not println!-ed: the reader may be gone (Simple Manager closed during a scan), and println! panics then,
    // which with panic = "abort" left a crash record (and a core dump) each time
    let (text, code) = match result {
        Ok(Value::String(s)) => (s, ExitCode::SUCCESS),
        Ok(v) => (v.to_string(), ExitCode::SUCCESS),
        Err(e) => {
            let _ = writeln!(std::io::stderr(), "{e}");
            return ExitCode::FAILURE;
        }
    };
    let mut out = std::io::stdout().lock();
    if writeln!(out, "{text}").and_then(|()| out.flush()).is_err() {
        return ExitCode::FAILURE;
    }
    code
}

fn stdin() -> Result<Value, String> {
    let mut s = String::new();
    std::io::stdin()
        .take(16 << 20)
        .read_to_string(&mut s)
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&s).map_err(|e| format!("bad input: {e}"))
}

/// The update a repository's releases offer this computer, as Simple Setup chooses it: the
/// newest release (drafts never; prereleases only when `prerelease`) with a file this system
/// installs. `format` (the way the app is installed now, e.g. `appimage`) or the user's `rules`
/// (file-name patterns) narrow the choice. `installed` is compared by version order.
/// Other files the picker would take just as well: the choice between them came down to the shortest name (Simple Vault
/// and Simple Vault Reader in one release). Up to three, by picking again without the ones found.
fn alike(release: &Value, want: &Want, chosen: &str) -> Vec<String> {
    let info = catalog::classify(chosen);
    let mut rel = release.clone();
    let mut skip = vec![chosen.to_string()];
    let mut out = Vec::new();
    while out.len() < 3 {
        if let Some(assets) = rel["assets"].as_array_mut() {
            assets.retain(|a| a["name"].as_str().is_none_or(|n| !skip.iter().any(|s| s == n)));
        }
        let Ok(r) = serde_json::from_value::<Release>(rel.clone()) else { break };
        match catalog::pick_asset(&r, want) {
            Ok(p) if catalog::classify(&p.name) == info => {
                out.push(p.name.clone());
                skip.push(p.name);
            }
            _ => break,
        }
    }
    out
}

fn github(input: &Value, mut want: Want) -> Result<Value, String> {
    let releases: Vec<Release> = serde_json::from_value(input["releases"].clone())
        .map_err(|e| format!("bad releases: {e}"))?;
    let prerelease = input["prerelease"].as_bool().unwrap_or(false);
    want.rules = strings(&input["rules"]);
    if want.rules.is_empty() {
        want.rules = match input["format"].as_str() {
            Some("appimage") => vec!["*.AppImage".into()],
            Some("rpm") => vec!["*.rpm".into()],
            Some("deb") => vec!["*.deb".into()],
            _ => Vec::new(),
        };
        // An app installed one way stays that way: an AppImage is not swapped for a package.
        want.deb |= input["format"] == "deb";
        want.rpm |= input["format"] == "rpm";
    }
    let mut tried = Vec::new();
    for (index, rel) in releases.iter().enumerate().filter(|(_, r)| !r.draft && (prerelease || !r.prerelease)) {
        match catalog::pick_asset(rel, &want) {
            Ok(pick) => {
                let info = catalog::classify(&pick.name);
                let alike = alike(&input["releases"][index], &want, &pick.name);
                let size = rel.assets.iter().find(|a| a.name == pick.name).map(|a| a.size);
                let installed = input["installed"].as_str();
                return Ok(json!({
                    "tag": rel.tag_name,
                    "prerelease": rel.prerelease,
                    "published_at": rel.published_at,
                    "html_url": rel.html_url,
                    "body": rel.body.as_deref().map(|b| b.chars().take(4000).collect::<String>()),
                    "asset": {
                        "name": pick.name,
                        "url": pick.url,
                        "size": size,
                        "sha256": pick.sha256,
                        "sums_url": pick.sums_url,
                        "detail": pick.detail,
                        "format": format!("{:?}", info.format).to_ascii_lowercase(),
                    },
                    "alike": alike,
                    "order": installed.map(|v| match catalog::version_cmp(&rel.tag_name, v) {
                        Ordering::Greater => "newer",
                        Ordering::Equal => "same",
                        Ordering::Less => "older",
                    }),
                }));
            }
            // The newest release's reason is the one worth showing.
            Err(e) if tried.len() < 2 => tried.push(e),
            Err(_) => {}
        }
    }
    if tried.is_empty() {
        tried.push(if releases.iter().any(|r| !r.draft) {
            "It has no published releases except prereleases (choose the beta channel to use them).".into()
        } else {
            "It has no published releases.".into()
        });
    }
    Err(tried.join(" "))
}

/// The SHA-256 to trust for a release file: GitHub's digest and the release's checksum list
/// must agree when both exist.
fn verify(input: &Value) -> Result<Value, String> {
    let name = input["name"].as_str().ok_or("bad input: name")?;
    let digest = input["digest"].as_str().filter(|d| !d.is_empty());
    let list = input["list"].as_str();
    match catalog::verified_sha(name, digest, list) {
        Ok((sha, by)) => Ok(json!({ "sha256": sha, "by": by })),
        Err(_) if digest.is_none() && list.is_some_and(|l| !l.contains(name)) => {
            Err(format!("The release's checksum list does not cover {name}."))
        }
        Err(e) => Err(e),
    }
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use simple_setup_core::platform::{Arch, OsFamily, Platform};

    fn want(os: OsFamily, arch: Arch, rpm: bool) -> Want {
        Want { rpm, ..Want::plain(Platform { os, arch }) }
    }
    fn input(fixture: &str, extra: Value) -> Value {
        let mut v = json!({ "releases": serde_json::from_str::<Value>(fixture).unwrap() });
        v.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        v
    }
    const SM: &str = include_str!("../tests/fixtures/simple-manager-releases.json");
    const RG: &str = include_str!("../tests/fixtures/ripgrep-releases.json");

    #[test]
    fn several_apps_in_one_release() {
        // Simple Vault 1.4.0 ships Simple Vault and Simple Vault Reader: the shorter name wins, and the other is named
        let asset = |n: &str| json!({ "name": n, "size": 1, "digest": format!("sha256:{}", "a".repeat(64)), "browser_download_url": format!("https://github.com/o/r/releases/download/v1.4.0/{n}") });
        let rel = json!({ "tag_name": "v1.4.0", "assets": [asset("Simple-Vault-Reader_1.4.0_linux-x86_64.AppImage"), asset("Simple-Vault_1.4.0_linux-x86_64.AppImage"), asset("Simple-Vault_1.4.0_linux-aarch64.AppImage")] });
        let r = github(&json!({ "releases": [rel], "format": "appimage" }), want(OsFamily::Linux, Arch::X86_64, false)).unwrap();
        assert_eq!(r["asset"]["name"], "Simple-Vault_1.4.0_linux-x86_64.AppImage");
        assert_eq!(r["alike"], json!(["Simple-Vault-Reader_1.4.0_linux-x86_64.AppImage"]));
    }

    #[test]
    fn simple_manager_releases() {
        // Every release is a prerelease: the stable channel offers nothing, and says why.
        let e = github(&input(SM, json!({})), want(OsFamily::Linux, Arch::X86_64, true)).unwrap_err();
        assert!(e.contains("except prereleases"), "{e}");
        let beta = json!({ "prerelease": true, "installed": "0.2.0" });
        // Fedora: the RPM; GitHub's digest is the checksum, SHA256SUMS is offered to compare.
        let r = github(&input(SM, beta.clone()), want(OsFamily::Linux, Arch::X86_64, true)).unwrap();
        assert_eq!(r["tag"], "v0.3.0");
        assert_eq!(r["asset"]["name"], "simple-manager-0.3.0.x86_64.rpm");
        assert_eq!(r["asset"]["format"], "rpm");
        assert_eq!(r["asset"]["sha256"].as_str().unwrap().len(), 64);
        assert!(r["asset"]["sums_url"].as_str().unwrap().ends_with("/SHA256SUMS"));
        assert_eq!(r["alike"], json!([])); // one Simple Manager per format and processor
        assert_eq!(r["order"], "newer");
        // Installed as an AppImage: stays an AppImage, for this processor.
        let mut ai = beta.clone();
        ai["format"] = json!("appimage");
        let r = github(&input(SM, ai.clone()), want(OsFamily::Linux, Arch::Aarch64, true)).unwrap();
        assert_eq!(r["asset"]["name"], "Simple-Manager-0.3.0-arm64.AppImage");
        ai["installed"] = json!("v0.3.0");
        let r = github(&input(SM, ai), want(OsFamily::Linux, Arch::X86_64, false)).unwrap();
        assert_eq!((r["asset"]["name"].as_str(), r["order"].as_str()), (Some("Simple-Manager-0.3.0.AppImage"), Some("same")));
        // Windows and macOS: the installer and the disk image, never update metadata or blockmaps.
        let r = github(&input(SM, beta.clone()), want(OsFamily::Windows, Arch::X86_64, false)).unwrap();
        assert_eq!(r["asset"]["name"], "Simple-Manager-Setup-0.3.0.exe");
        let r = github(&input(SM, beta), want(OsFamily::Macos, Arch::Aarch64, false)).unwrap();
        assert_eq!(r["asset"]["name"], "Simple-Manager-0.3.0-arm64.dmg");
    }

    #[test]
    fn ripgrep_releases() {
        let w = want(OsFamily::Linux, Arch::X86_64, false);
        let r = github(&input(RG, json!({ "installed": "16.1.0" })), w.clone()).unwrap();
        assert_eq!(r["tag"], "16.0.0");
        assert_eq!(r["order"], "older"); // never offered as an update
        let name = r["asset"]["name"].as_str().unwrap();
        assert!(name.ends_with("x86_64-unknown-linux-musl.tar.gz") || name.ends_with("amd64.deb"), "{name}");
        // The user's pattern decides; a pattern nothing matches says so.
        let r = github(&input(RG, json!({ "rules": ["*-gnu.tar.gz"] })), w.clone()).unwrap();
        assert_eq!(r["asset"]["name"], "ripgrep-16.0.0-x86_64-unknown-linux-gnu.tar.gz");
        let e = github(&input(RG, json!({ "rules": ["*.flatpak"] })), w.clone()).unwrap_err();
        assert!(e.contains("matching your pattern"), "{e}");
        // Installed as an RPM, and the project publishes none: no other format is offered instead.
        let e = github(&input(RG, json!({ "format": "rpm" })), w.clone()).unwrap_err();
        assert!(e.contains("has no download"), "{e}");
        assert_eq!(github(&json!({ "releases": [] }), w.clone()).unwrap_err(), "It has no published releases.");
        // Source archives are never chosen, even when they are the only files.
        let src = json!([{ "tag_name": "1.0", "assets": [
            { "name": "proj-1.0.tar.gz", "size": 1, "browser_download_url": "https://github.com/o/p/archive/refs/tags/1.0.tar.gz" },
            { "name": "proj-1.0-src.tar.gz", "size": 1, "browser_download_url": "https://github.com/o/p/releases/download/1.0/proj-1.0-src.tar.gz" }]}]);
        assert!(github(&json!({ "releases": src }), want(OsFamily::Linux, Arch::X86_64, false)).is_err());
    }

    #[test]
    fn checksums() {
        let sha = "a".repeat(64);
        let list = format!("{sha}  app.rpm\n{}  other.deb\n", "b".repeat(64));
        let ok = verify(&json!({ "name": "app.rpm", "digest": format!("sha256:{sha}"), "list": list })).unwrap();
        assert_eq!(ok["by"], "GitHub's digest and the release's checksum list");
        assert!(verify(&json!({ "name": "app.rpm", "digest": format!("sha256:{}", "c".repeat(64)), "list": list })).unwrap_err().contains("disagree"));
        assert!(verify(&json!({ "name": "new.rpm", "list": list })).unwrap_err().contains("does not cover"));
        assert!(verify(&json!({ "name": "app.rpm" })).unwrap_err().contains("No checksum"));
        assert_eq!(verify(&json!({ "name": "app.rpm", "digest": format!("sha256:{sha}") })).unwrap()["by"], "GitHub's digest");
    }
}
