//! Backend-side strings (tray menu, window titles, native toasts) in Portuguese and English. Everything
//! else is localized in the webviews (`src/i18n/translations.ts`); keep the two in sync when wording
//! changes. The table is `[[&str; TEXTS]; LANGS]`: a missing translation does not compile.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Lang {
    Pt,
    En,
}

/// Settings codes (`Settings.language`), same order as `Lang`.
const CODES: [&str; 2] = ["pt", "en"];
const LANGS: [Lang; 2] = [Lang::Pt, Lang::En];

impl Lang {
    /// Case-insensitive like the UI's `normalizeLang`; Portuguese for anything unknown.
    pub fn parse(code: &str) -> Lang {
        CODES.iter().position(|c| c.eq_ignore_ascii_case(code)).map_or(Lang::Pt, |i| LANGS[i])
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Text {
    TraySettings,
    TrayAddWidgets,
    TrayRestore,
    TrayRestoreQuit,
    PickerTitle,
    SettingsTitle,
    ToastTaskbarRestored,
    ToastTaskbarRestoredSub,
    ToastGameModeOff,
    ToastGameModeOffSub,
}

/// One row per `Lang`, one column per `Text`, in declaration order.
const TABLE: [[&str; 10]; 2] = [
    // pt (Brasil)
    [
        "Configurações…",
        "Adicionar widgets…",
        "Restaurar a barra de tarefas",
        "Restaurar a barra de tarefas e sair",
        "Adicionar widgets",
        "Configurações do WinGlass",
        "Barra de tarefas do Windows restaurada",
        "Ctrl + Alt + Shift + R    O WinGlass continua aberto",
        "Modo gamer encerrado",
        "Notificações e energia voltaram ao normal",
    ],
    // en
    [
        "Settings…",
        "Add Widgets…",
        "Restore Windows Taskbar",
        "Restore Windows Taskbar & Quit",
        "Add Widgets",
        "WinGlass Settings",
        "Windows taskbar restored",
        "Ctrl + Alt + Shift + R    WinGlass keeps running",
        "Game mode off",
        "Notifications and power are back to normal",
    ],
];

pub fn tr(lang: Lang, text: Text) -> &'static str {
    TABLE[lang as usize][text as usize]
}

#[cfg(test)]
mod tests {
    use super::*;

    const TEXTS: [Text; 10] = [
        Text::TraySettings,
        Text::TrayAddWidgets,
        Text::TrayRestore,
        Text::TrayRestoreQuit,
        Text::PickerTitle,
        Text::SettingsTitle,
        Text::ToastTaskbarRestored,
        Text::ToastTaskbarRestoredSub,
        Text::ToastGameModeOff,
        Text::ToastGameModeOffSub,
    ];

    #[test]
    fn every_ui_language_parses_and_portuguese_is_the_default() {
        for (i, code) in CODES.iter().enumerate() {
            assert_eq!(Lang::parse(code), LANGS[i]);
            assert_eq!(LANGS[i] as usize, i, "LANGS out of order at {code}");
        }
        assert_eq!(Lang::parse("EN"), Lang::En);
        assert_eq!(Lang::parse(""), Lang::Pt);
        assert_eq!(Lang::parse("fr"), Lang::Pt);
    }

    #[test]
    fn every_language_has_every_string() {
        for lang in LANGS {
            for text in TEXTS {
                assert!(!tr(lang, text).trim().is_empty(), "{lang:?} {text:?} is empty");
            }
            // The hotkey hint keeps the shortcut; WinGlass stays a brand name everywhere.
            assert!(tr(lang, Text::ToastTaskbarRestoredSub).contains("Ctrl + Alt + Shift + R"));
            assert!(tr(lang, Text::SettingsTitle).contains("WinGlass"));
        }
    }

    /// `"key": "value"` pairs of one TS object literal starting at `start` and ending at the first
    /// line that is just `}` / `};` (values keep their TS escapes; only keys and `{placeholders}` matter).
    fn pairs(src: &str, start: &str) -> Vec<(String, String)> {
        let from = src.find(start).unwrap_or_else(|| panic!("{start} not found")) + start.len();
        let body = &src[from..from + src[from..].find("\n}").expect("object end")];
        let mut strings = Vec::new(); // (literal, followed by ':')
        let mut chars = body.char_indices().peekable();
        while let Some((i, c)) = chars.next() {
            if c != '"' {
                continue;
            }
            let mut end = i + 1;
            while let Some((j, c)) = chars.next() {
                end = j;
                if c == '\\' {
                    chars.next();
                } else if c == '"' {
                    break;
                }
            }
            let colon = body[end + 1..].trim_start().starts_with(':');
            strings.push((body[i + 1..end].to_string(), colon));
        }
        let mut out = Vec::new();
        let mut it = strings.into_iter();
        while let Some((s, colon)) = it.next() {
            if colon {
                out.push((s, it.next().expect("value").0));
            }
        }
        out
    }

    fn placeholders(v: &str) -> Vec<&str> {
        let mut out: Vec<&str> = v
            .match_indices('{')
            .filter_map(|(i, _)| {
                let rest = &v[i + 1..];
                let end = rest.find('}')?;
                let name = &rest[..end];
                (!name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')).then_some(name)
            })
            .collect();
        out.sort_unstable();
        out
    }

    #[test]
    fn every_ui_language_has_every_key_with_the_same_placeholders() {
        let base = include_str!("../../src/i18n/translations.ts");
        let en = pairs(base, "const en = {");
        assert!(en.len() > 800, "only {} English keys parsed", en.len());
        let locales = [("pt", pairs(include_str!("../../src/i18n/locales/pt.ts"), "= {"))];
        assert_eq!(locales.len() + 1, CODES.len(), "a UI language has no dictionary here");
        let en_map: std::collections::HashMap<_, _> = en.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        for (lang, dict) in &locales {
            let mut seen = std::collections::HashSet::new();
            for (k, v) in dict {
                assert!(seen.insert(k.as_str()), "{lang}: duplicate key {k}");
                let en_v = en_map.get(k.as_str()).unwrap_or_else(|| panic!("{lang}: unknown key {k}"));
                assert!(!v.trim().is_empty(), "{lang}: {k} is empty");
                assert_eq!(placeholders(v), placeholders(en_v), "{lang}: {k} placeholders differ");
            }
            let missing: Vec<_> = en.iter().map(|(k, _)| k.as_str()).filter(|k| !seen.contains(k)).collect();
            assert!(missing.is_empty(), "{lang}: missing {missing:?}");
        }
        assert_eq!(placeholders("Hi {name}, {n} × {w}"), ["n", "name", "w"]);
    }

    #[test]
    fn tray_strings_switch_with_the_language() {
        assert_eq!(tr(Lang::Pt, Text::TrayRestoreQuit), "Restaurar a barra de tarefas e sair");
        assert_eq!(tr(Lang::En, Text::TrayRestoreQuit), "Restore Windows Taskbar & Quit");
        assert_ne!(tr(Lang::Pt, Text::TraySettings), tr(Lang::En, Text::TraySettings));
    }
}
