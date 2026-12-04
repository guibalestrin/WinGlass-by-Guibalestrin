//! « Uninstall » from a search result: the app's own uninstaller, as registered for Windows'
//! "Programs and Features". Only an unambiguous match runs; anything else (Store apps included)
//! opens Windows' installed-apps page so the user picks there.

use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RRF_RT_REG_DWORD, RRF_RT_REG_EXPAND_SZ, RRF_RT_REG_SZ,
    RegCloseKey, RegEnumKeyExW, RegGetValueW, RegOpenKeyExW,
};
use windows::core::{PCWSTR, PWSTR};

use super::{apps_enum, wide};

const ROOTS: [(HKEY, &str); 3] = [
    (HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
    (HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"),
    (HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall"),
];

#[derive(Debug, Clone, PartialEq)]
struct Program {
    name: String,
    location: String,
    command: String,
}

fn read_text(key: HKEY, sub: &[u16], value: &str) -> String {
    let value = wide(value);
    let mut data = [0u16; 1024];
    let mut size = size_of_val(&data) as u32;
    let status = unsafe {
        RegGetValueW(key, PCWSTR(sub.as_ptr()), PCWSTR(value.as_ptr()), RRF_RT_REG_SZ | RRF_RT_REG_EXPAND_SZ, None,
            Some(data.as_mut_ptr() as *mut _), Some(&mut size))
    };
    if status != ERROR_SUCCESS {
        return String::new();
    }
    let end = data.iter().position(|&c| c == 0).unwrap_or(data.len());
    String::from_utf16_lossy(&data[..end])
}

fn is_system_component(key: HKEY, sub: &[u16]) -> bool {
    let value = wide("SystemComponent");
    let (mut data, mut size) = (0u32, 4u32);
    let status = unsafe {
        RegGetValueW(key, PCWSTR(sub.as_ptr()), PCWSTR(value.as_ptr()), RRF_RT_REG_DWORD, None,
            Some(&mut data as *mut u32 as *mut _), Some(&mut size))
    };
    status == ERROR_SUCCESS && data == 1
}

fn installed() -> Vec<Program> {
    let mut programs = Vec::new();
    for (hive, path) in ROOTS {
        let path = wide(path);
        let mut key = HKEY::default();
        unsafe {
            if RegOpenKeyExW(hive, PCWSTR(path.as_ptr()), None, KEY_READ, &mut key) != ERROR_SUCCESS {
                continue;
            }
            for index in 0.. {
                let mut sub = [0u16; 256];
                let mut len = sub.len() as u32;
                if RegEnumKeyExW(key, index, Some(PWSTR(sub.as_mut_ptr())), &mut len, None, None, None, None) != ERROR_SUCCESS {
                    break;
                }
                let program = Program {
                    name: read_text(key, &sub, "DisplayName"),
                    location: read_text(key, &sub, "InstallLocation"),
                    command: read_text(key, &sub, "UninstallString"),
                };
                if !program.name.is_empty() && !program.command.is_empty() && !is_system_component(key, &sub) {
                    programs.push(program);
                }
            }
            let _ = RegCloseKey(key);
        }
    }
    programs
}

/// The one program this search result belongs to: same display name, else the only one installed in
/// a folder holding the executable.
fn find<'a>(programs: &'a [Program], name: &str, exe: Option<&str>) -> Option<&'a Program> {
    // The same program may be listed twice (both registry views): that is not an ambiguity.
    let only = |mut matches: Vec<&'a Program>| {
        matches.dedup_by(|a, b| a.command.eq_ignore_ascii_case(&b.command));
        (matches.len() == 1).then(|| matches[0])
    };
    let name = name.to_lowercase();
    if let Some(hit) = only(programs.iter().filter(|p| p.name.to_lowercase() == name).collect()) {
        return Some(hit);
    }
    let exe = exe?.to_lowercase();
    only(programs.iter().filter(|p| {
        let dir = p.location.trim_matches('"').trim_end_matches('\\').to_lowercase();
        // At least two folders deep: never "C:\" or "C:\Program Files".
        let specific = dir.matches('\\').count() >= 2 && !dir.ends_with("\\common files");
        specific && exe.starts_with(&format!("{dir}\\"))
    }).collect())
}

/// `"C:\a b\unins.exe" /x` or `C:\a b\unins.exe /x` -> (program, arguments). msiexec's `/I`
/// (maintenance) becomes `/X` (remove), which still asks for confirmation.
fn split_command(command: &str) -> Option<(String, String)> {
    let command = command.trim();
    let (program, args) = if let Some(rest) = command.strip_prefix('"') {
        let (program, args) = rest.split_once('"')?;
        (program, args)
    } else {
        let end = command.to_ascii_lowercase().find(".exe")? + 4;
        command.split_at(end)
    };
    let mut args = args.trim().to_string();
    if program.to_ascii_lowercase().ends_with("msiexec.exe") && args.to_ascii_uppercase().starts_with("/I") {
        args.replace_range(..2, "/X");
    }
    (!program.is_empty()).then(|| (program.to_string(), args))
}

/// `target` must already be validated by the caller. `Ok(false)`: Windows' own page was opened.
pub fn run(target: &str, name: &str) -> Result<bool, String> {
    if !target.starts_with(super::app_search::APPS_FOLDER_PREFIX) {
        let exe = apps_enum::target_exe(target);
        let programs = installed();
        if let Some((program, args)) = find(&programs, name, exe.as_deref()).and_then(|p| split_command(&p.command)) {
            apps_enum::shell_open(&program, (!args.is_empty()).then_some(args.as_str()))?;
            return Ok(true);
        }
    }
    apps_enum::shell_open("ms-settings:appsfeatures", None)?;
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::{Program, find, split_command};

    fn program(name: &str, location: &str, command: &str) -> Program {
        Program { name: name.into(), location: location.into(), command: command.into() }
    }

    #[test]
    fn only_an_unambiguous_program_is_uninstalled() {
        let list = [
            program("Hades", r"C:\Games\Steam\Hades", "a.exe"),
            program("Suite Writer", r"C:\Program Files\Suite", "b.exe"),
            program("Suite Sheets", r"C:\Program Files\Suite", "c.exe"),
            program("Broad", r"C:\Program Files", "d.exe"),
        ];
        assert_eq!(find(&list, "hades", None).unwrap().command, "a.exe");
        assert_eq!(find(&list, "Play Hades", Some(r"c:\games\steam\hades\x64\Hades.exe")).unwrap().command, "a.exe");
        assert!(find(&list, "Writer", Some(r"C:\Program Files\Suite\w.exe")).is_none(), "two programs share the folder");
        assert!(find(&list, "Other", Some(r"C:\Program Files\Other\o.exe")).is_none());
        assert!(find(&list, "Had", None).is_none());
    }

    #[test]
    fn uninstall_commands_split_into_program_and_arguments() {
        let split = |c| split_command(c).map(|(p, a)| format!("{p}|{a}"));
        assert_eq!(split(r#""C:\a b\unins.exe" /x y"#).unwrap(), r"C:\a b\unins.exe|/x y");
        assert_eq!(split(r"C:\a b\unins.exe /S").unwrap(), r"C:\a b\unins.exe|/S");
        assert_eq!(split("MsiExec.exe /I{1234}").unwrap(), "MsiExec.exe|/X{1234}");
        assert!(split("rundll32 something").is_none());
    }
}
