//! HTTPS providers: AI usage limits, revenue, social counters, developer stats, weather and
//! calendar. Every provider returns a `ProviderResult` with status
//! `unconfigured | ok | error | simulated`, so widgets always have a clean state to render.
//!
//! Secrets are read through DPAPI only inside this process; nothing but the parsed metrics is
//! sent to the webviews.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use chrono::{DateTime, Datelike, Duration as ChronoDuration, Local, NaiveDate, TimeZone, Timelike, Utc};
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use reqwest::{Client, RequestBuilder};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager};

use super::{accounts, ical_parser};
use crate::AppState;
use crate::storage::secrets;
use crate::storage::settings::Settings;

pub const PROVIDERS: &[&str] = &[
    "claude", "chatgpt", "cakto", "youtube", "instagram", "tiktok", "github", "weather", "calendar",
];

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderResult {
    pub id: String,
    pub status: String,
    pub data: Option<Value>,
    pub error: Option<String>,
    pub fetched_at: i64,
}

impl ProviderResult {
    fn new(id: &str, status: &str, data: Option<Value>, error: Option<String>) -> Self {
        Self { id: id.into(), status: status.into(), data, error, fetched_at: Utc::now().timestamp_millis() }
    }
}

enum Outcome {
    Unconfigured(String),
    Data(Value),
}

type R<T> = Result<T, String>;

static CACHE: Lazy<Mutex<HashMap<String, ProviderResult>>> = Lazy::new(|| Mutex::new(HashMap::new()));
pub(crate) static CLIENT: Lazy<Client> = Lazy::new(|| {
    Client::builder()
        .timeout(Duration::from_secs(20))
        .user_agent(concat!("WinGlass/", env!("CARGO_PKG_VERSION"), " (Windows)"))
        .build()
        .expect("build HTTP client")
});

pub fn snapshot() -> Vec<ProviderResult> {
    CACHE.lock().values().cloned().collect()
}

struct Ctx {
    app: AppHandle,
    settings: Settings,
}

impl Ctx {
    fn secret(&self, name: &str) -> Option<String> {
        secrets::get(&self.app.state::<AppState>().db, name)
    }
    fn kv_get(&self, key: &str) -> Option<String> {
        self.app.state::<AppState>().db.kv_get(key)
    }
    fn kv_set(&self, key: &str, value: &str) {
        let _ = self.app.state::<AppState>().db.kv_set(key, value);
    }
}

// ---------------------------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------------------------

async fn send_json(req: RequestBuilder) -> R<Value> {
    let resp = req.send().await.map_err(|e| format!("network error: {e}"))?;
    let status = resp.status();
    let text = resp.text().await.map_err(|e| e.to_string())?;
    if !status.is_success() {
        let snippet: String = text.chars().take(160).collect();
        return Err(format!("HTTP {}: {}", status.as_u16(), snippet.trim()));
    }
    serde_json::from_str(&text).map_err(|e| format!("invalid JSON: {e}"))
}

fn num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn path<'a>(v: &'a Value, p: &str) -> Option<&'a Value> {
    let mut cur = v;
    for seg in p.trim_start_matches('/').split(['.', '/']).filter(|s| !s.is_empty()) {
        cur = match cur {
            Value::Array(arr) => arr.get(seg.parse::<usize>().ok()?)?,
            Value::Object(map) => map.get(seg)?,
            _ => return None,
        };
    }
    Some(cur)
}

fn home_file(rel: &str) -> Option<Value> {
    let home = std::env::var_os("USERPROFILE")?;
    let text = std::fs::read_to_string(std::path::PathBuf::from(home).join(rel)).ok()?;
    serde_json::from_str(&text).ok()
}

fn tier(key: &str, label: &str, percent: f64, resets_at: Option<String>, window_seconds: Option<f64>) -> Value {
    json!({
        "key": key,
        "label": label,
        "percent": percent.clamp(0.0, 100.0),
        "resetsAt": resets_at,
        "windowSeconds": window_seconds,
    })
}

fn epoch_to_iso(secs: f64) -> Option<String> {
    Utc.timestamp_opt(secs as i64, 0).single().map(|d| d.to_rfc3339())
}

// ---------------------------------------------------------------------------------------------
// AI usage
// ---------------------------------------------------------------------------------------------

fn parse_claude_usage(v: &Value) -> Value {
    let mut tiers = Vec::new();
    for (key, label) in [("five_hour", "Session"), ("seven_day", "Weekly"), ("seven_day_opus", "Opus")] {
        if let Some(t) = v.get(key).filter(|t| !t.is_null()) {
            let pct = t.get("utilization").and_then(num).unwrap_or(0.0);
            let resets = t.get("resets_at").and_then(|r| r.as_str()).map(String::from);
            let window = if key == "five_hour" { 5.0 * 3600.0 } else { 7.0 * 86400.0 };
            tiers.push(tier(key, label, pct, resets, Some(window)));
        } else if key == "seven_day_opus" {
            tiers.push(tier(key, label, 0.0, None, Some(7.0 * 86400.0)));
        }
    }
    json!({ "provider": "Claude", "plan": Value::Null, "tiers": tiers })
}

async fn claude_oauth_usage(token: &str) -> R<Value> {
    send_json(
        CLIENT
            .get("https://api.anthropic.com/api/oauth/usage")
            .bearer_auth(token)
            .header("anthropic-beta", "oauth-2025-04-20"),
    )
    .await
}

async fn fetch_claude(ctx: &Ctx) -> R<Outcome> {
    if let Some(token) = ctx.secret("claude_oauth_token") {
        return Ok(Outcome::Data(parse_claude_usage(&claude_oauth_usage(&token).await?)));
    }
    if ctx.settings.providers.use_local_cli_credentials {
        // Claude Code's own sign-in (~/.claude/.credentials.json), refreshed when expired.
        if let Some(token) = accounts::claude_cli_token(&CLIENT, false).await? {
            let usage = match claude_oauth_usage(&token).await {
                // Revoked early (e.g. signed in elsewhere): rotate once and retry.
                Err(err) if err.starts_with("HTTP 401") => {
                    let fresh = accounts::claude_cli_token(&CLIENT, true).await?.ok_or(err)?;
                    claude_oauth_usage(&fresh).await?
                }
                other => other?,
            };
            return Ok(Outcome::Data(parse_claude_usage(&usage)));
        }
    }
    let Some(session) = ctx.secret("claude_session_key") else {
        return Ok(Outcome::Unconfigured("Sign in with Claude (or add a session key / OAuth token) in Settings › Accounts".into()));
    };
    let cookie = format!("sessionKey={session}");
    let orgs = send_json(CLIENT.get("https://claude.ai/api/organizations").header("Cookie", &cookie)).await?;
    let list = orgs.as_array().ok_or("unexpected organizations response")?;
    let org = list
        .iter()
        .find(|o| {
            o.get("capabilities")
                .and_then(|c| c.as_array())
                .map(|caps| caps.iter().any(|c| c.as_str() == Some("chat")))
                .unwrap_or(false)
        })
        .or_else(|| list.first())
        .and_then(|o| o.get("uuid"))
        .and_then(|u| u.as_str())
        .ok_or("no Claude organization found for this session")?;
    let usage = send_json(
        CLIENT.get(format!("https://claude.ai/api/organizations/{org}/usage")).header("Cookie", &cookie),
    )
    .await?;
    Ok(Outcome::Data(parse_claude_usage(&usage)))
}

async fn fetch_chatgpt(ctx: &Ctx) -> R<Outcome> {
    let mut token = ctx.secret("chatgpt_access_token");
    let mut account = ctx.secret("chatgpt_account_id");
    if token.is_none() && ctx.settings.providers.use_local_cli_credentials {
        if let Some(auth) = home_file(".codex\\auth.json") {
            token = path(&auth, "tokens.access_token").and_then(|v| v.as_str()).map(String::from);
            account = account.or_else(|| path(&auth, "tokens.account_id").and_then(|v| v.as_str()).map(String::from));
        }
    }
    let Some(token) = token else {
        return Ok(Outcome::Unconfigured("Sign in with ChatGPT (or add an access token) in Settings › Accounts".into()));
    };
    let mut req = CLIENT.get("https://chatgpt.com/backend-api/wham/usage").bearer_auth(token);
    if let Some(account) = account {
        req = req.header("ChatGPT-Account-Id", account);
    }
    let v = send_json(req).await?;
    let mut tiers = Vec::new();
    for key in ["primary_window", "secondary_window"] {
        let Some(w) = path(&v, &format!("rate_limit.{key}")).filter(|w| !w.is_null()) else { continue };
        let pct = w.get("used_percent").and_then(num).unwrap_or(0.0);
        let window = w.get("limit_window_seconds").and_then(num);
        let reset = w
            .get("reset_at")
            .and_then(num)
            .and_then(epoch_to_iso)
            .or_else(|| {
                w.get("reset_after_seconds")
                    .and_then(num)
                    .map(|s| (Utc::now() + ChronoDuration::seconds(s as i64)).to_rfc3339())
            });
        let label = match window {
            Some(s) if s >= 6.0 * 86400.0 => "Weekly",
            Some(s) if s <= 6.0 * 3600.0 => "5h",
            _ if key == "primary_window" => "5h",
            _ => "Weekly",
        };
        tiers.push(tier(key, label, pct, reset, window));
    }
    if tiers.is_empty() {
        return Err("usage response contained no rate-limit windows".into());
    }
    let plan = v.get("plan_type").and_then(|p| p.as_str()).map(String::from);
    Ok(Outcome::Data(json!({ "provider": "ChatGPT", "plan": plan, "tiers": tiers })))
}

// ---------------------------------------------------------------------------------------------
// Revenue
// ---------------------------------------------------------------------------------------------

/// 60 daily buckets ending today (index 59 = today), in major units.
struct Buckets {
    daily: [f64; 60],
    today: NaiveDate,
}

impl Buckets {
    fn new() -> Self {
        Self { daily: [0.0; 60], today: Local::now().date_naive() }
    }
    fn add(&mut self, at: DateTime<Utc>, amount: f64) {
        let day = at.with_timezone(&Local).date_naive();
        let age = (self.today - day).num_days();
        if (0..60).contains(&age) {
            self.daily[(59 - age) as usize] += amount;
        }
    }
    fn into_value(self, provider: &str, currency: &str, net30: Option<f64>, goal: f64) -> Value {
        let current: f64 = self.daily[30..].iter().sum();
        let previous: f64 = self.daily[..30].iter().sum();
        let delta = if previous.abs() > f64::EPSILON { (current - previous) / previous.abs() * 100.0 } else { 0.0 };
        json!({
            "provider": provider,
            "currency": currency.to_uppercase(),
            "total30d": current,
            "previous30d": previous,
            "net30d": net30.unwrap_or(current),
            "deltaPercent": delta,
            "daily": self.daily[30..].to_vec(),
            "goal": goal,
        })
    }
}

fn since_60d() -> DateTime<Utc> {
    let start = Local::now().date_naive() - ChronoDuration::days(59);
    Local
        .from_local_datetime(&start.and_hms_opt(0, 0, 0).unwrap_or_default())
        .earliest()
        .map(|d| d.with_timezone(&Utc))
        .unwrap_or_else(|| Utc::now() - ChronoDuration::days(60))
}

// Cakto public API (https://docs.cakto.com.br). Amounts are decimal strings in reais.
const CAKTO_API: &str = "https://api.cakto.com.br/public_api";
const CAKTO_MAX_PAGES: u32 = 200;

struct CaktoToken {
    credentials: (String, String),
    token: String,
    expires: Instant,
}

/// Tokens last 10 h and the token endpoint is rate limited, so one is kept in memory.
static CAKTO_TOKEN: Lazy<Mutex<Option<CaktoToken>>> = Lazy::new(|| Mutex::new(None));

async fn cakto_token(id: &str, secret: &str) -> R<String> {
    let cached = CAKTO_TOKEN
        .lock()
        .as_ref()
        .filter(|t| t.credentials.0 == id && t.credentials.1 == secret && t.expires > Instant::now())
        .map(|t| t.token.clone());
    if let Some(token) = cached {
        return Ok(token);
    }
    let v = send_json(CLIENT.post(format!("{CAKTO_API}/token/")).form(&[("client_id", id), ("client_secret", secret)])).await?;
    let token = v.get("access_token").and_then(|t| t.as_str()).ok_or("Cakto token response has no access_token")?.to_string();
    let lifetime = v.get("expires_in").and_then(num).unwrap_or(3600.0).max(0.0) as u64;
    *CAKTO_TOKEN.lock() = Some(CaktoToken {
        credentials: (id.into(), secret.into()),
        token: token.clone(),
        expires: Instant::now() + Duration::from_secs(lifetime.saturating_sub(300)),
    });
    Ok(token)
}

/// Adds one page of paid orders to the buckets; returns whether another page follows.
fn cakto_page(page: &Value, buckets: &mut Buckets) -> R<bool> {
    let orders = page.get("results").and_then(|r| r.as_array()).ok_or("Cakto response has no results")?;
    for order in orders {
        let paid = order.get("paidAt").and_then(|p| p.as_str()).and_then(|p| DateTime::parse_from_rfc3339(p).ok());
        if let (Some(paid), Some(amount)) = (paid, order.get("amount").and_then(num)) {
            buckets.add(paid.with_timezone(&Utc), amount);
        }
    }
    Ok(page.get("next").is_some_and(|n| !n.is_null()))
}

async fn fetch_cakto(ctx: &Ctx) -> R<Outcome> {
    let (Some(id), Some(secret)) = (ctx.secret("cakto_client_id"), ctx.secret("cakto_client_secret")) else {
        return Ok(Outcome::Unconfigured("Add your Cakto API client_id and client_secret".into()));
    };
    let token = cakto_token(&id, &secret).await?;
    let since = since_60d().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let mut buckets = Buckets::new();
    for page in 1..=CAKTO_MAX_PAGES {
        let query = [
            ("status", "paid".to_string()),
            ("currency", "BRL".to_string()),
            ("paidAt__gte", since.clone()),
            ("ordering", "-paidAt".to_string()),
            ("limit", "100".to_string()),
            ("page", page.to_string()),
        ];
        let v = send_json(CLIENT.get(format!("{CAKTO_API}/orders/")).bearer_auth(&token).query(&query))
            .await
            .inspect_err(|e| {
                // A revoked token must not stay cached for the rest of its lifetime.
                if e.starts_with("HTTP 401") {
                    *CAKTO_TOKEN.lock() = None;
                }
            })?;
        if !cakto_page(&v, &mut buckets)? {
            return Ok(Outcome::Data(buckets.into_value("Cakto", "brl", None, ctx.settings.providers.revenue_goal)));
        }
    }
    // Showing a truncated total would under-report revenue.
    Err("too many Cakto orders in the last 60 days to total".into())
}

// ---------------------------------------------------------------------------------------------
// Social
// ---------------------------------------------------------------------------------------------

/// Track the first value seen each local day to compute "+N today".
fn daily_delta(ctx: &Ctx, id: &str, value: f64) -> f64 {
    let key = format!("daily-first:{id}:{}", Local::now().format("%Y-%m-%d"));
    match ctx.kv_get(&key).and_then(|v| v.parse::<f64>().ok()) {
        Some(first) => value - first,
        None => {
            ctx.kv_set(&key, &value.to_string());
            0.0
        }
    }
}

async fn fetch_youtube(ctx: &Ctx) -> R<Outcome> {
    let channel = ctx.settings.providers.youtube_channel_id.trim().to_string();
    let (Some(key), false) = (ctx.secret("youtube_api_key"), channel.is_empty()) else {
        return Ok(Outcome::Unconfigured("Add a YouTube Data API key and channel id / @handle".into()));
    };
    let (param, value) = if channel.starts_with('@') { ("forHandle", channel.clone()) } else { ("id", channel.clone()) };
    let v = send_json(
        CLIENT
            .get("https://www.googleapis.com/youtube/v3/channels")
            .query(&[("part", "statistics,snippet"), (param, value.as_str()), ("key", key.as_str())]),
    )
    .await?;
    let item = path(&v, "items.0").ok_or("channel not found")?;
    let subs = path(item, "statistics.subscriberCount").and_then(num).unwrap_or(0.0);
    let title = path(item, "snippet.title").and_then(|t| t.as_str()).unwrap_or(&channel).to_string();
    let delta = daily_delta(ctx, "youtube", subs);
    Ok(Outcome::Data(json!({ "followers": subs, "deltaToday": delta, "handle": title, "metric": "subscribers" })))
}

async fn fetch_instagram(ctx: &Ctx) -> R<Outcome> {
    let user = ctx.settings.providers.instagram_user_id.trim().to_string();
    let (Some(token), false) = (ctx.secret("instagram_access_token"), user.is_empty()) else {
        return Ok(Outcome::Unconfigured("Add an Instagram Graph API token and IG user id".into()));
    };
    let v = send_json(
        CLIENT
            .get(format!("https://graph.facebook.com/v21.0/{user}"))
            .query(&[("fields", "followers_count,username"), ("access_token", token.as_str())]),
    )
    .await?;
    let followers = v.get("followers_count").and_then(num).ok_or("no followers_count in response")?;
    let handle = v.get("username").and_then(|u| u.as_str()).map(|u| format!("@{u}")).unwrap_or(user);
    let delta = daily_delta(ctx, "instagram", followers);
    Ok(Outcome::Data(json!({ "followers": followers, "deltaToday": delta, "handle": handle, "metric": "followers" })))
}

/// TikTok has no keyless follower API: read the count the public profile page embeds.
/// shortcut: breaks if TikTok changes its page JSON; switch to the Display API (OAuth, user.info.stats) then.
async fn fetch_tiktok(ctx: &Ctx) -> R<Outcome> {
    let user = ctx.settings.providers.tiktok_username.trim().trim_start_matches('@').to_string();
    if user.is_empty() {
        return Ok(Outcome::Unconfigured("Add your TikTok @handle".into()));
    }
    let resp = CLIENT
        .get(format!("https://www.tiktok.com/@{user}"))
        .header("Accept-Language", "en-US,en;q=0.8")
        .send()
        .await
        .map_err(|e| format!("network error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("TikTok returned HTTP {}", resp.status().as_u16()));
    }
    let html = resp.text().await.map_err(|e| e.to_string())?;
    let followers = tiktok_followers(&html).ok_or("TikTok profile not found or page format changed")?;
    let delta = daily_delta(ctx, "tiktok", followers);
    Ok(Outcome::Data(json!({ "followers": followers, "deltaToday": delta, "handle": format!("@{user}"), "metric": "followers" })))
}

/// Exact count from `statsV2` (a string), else the rounded `stats` number.
fn tiktok_followers(html: &str) -> Option<f64> {
    ["\"statsV2\":{\"followerCount\":\"", "\"stats\":{\"followerCount\":"].iter().find_map(|key| {
        let rest = &html[html.find(key)? + key.len()..];
        let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
        digits.parse().ok()
    })
}

// ---------------------------------------------------------------------------------------------
// Developer
// ---------------------------------------------------------------------------------------------

async fn fetch_github(ctx: &Ctx) -> R<Outcome> {
    let Some(token) = ctx.secret("github_token") else {
        return Ok(Outcome::Unconfigured("Add a GitHub token (read:user, notifications)".into()));
    };
    let username = ctx.settings.providers.github_username.trim().to_string();
    let query = if username.is_empty() {
        "query { viewer { login contributionsCollection { contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } } } } }".to_string()
    } else {
        format!(
            "query {{ user(login: \"{}\") {{ login contributionsCollection {{ contributionCalendar {{ totalContributions weeks {{ contributionDays {{ date contributionCount }} }} }} }} }} }}",
            username.replace('"', "")
        )
    };
    let v = send_json(CLIENT.post("https://api.github.com/graphql").bearer_auth(&token).json(&json!({ "query": query }))).await?;
    if let Some(err) = path(&v, "errors.0.message").and_then(|m| m.as_str()) {
        return Err(err.to_string());
    }
    let root = path(&v, "data.viewer").or_else(|| path(&v, "data.user")).ok_or("no GitHub user in response")?;
    let calendar = path(root, "contributionsCollection.contributionCalendar").ok_or("no contribution calendar")?;
    let weeks: Vec<Vec<f64>> = calendar
        .get("weeks")
        .and_then(|w| w.as_array())
        .map(|weeks| {
            weeks
                .iter()
                .map(|w| {
                    w.get("contributionDays")
                        .and_then(|d| d.as_array())
                        .map(|days| days.iter().map(|d| d.get("contributionCount").and_then(num).unwrap_or(0.0)).collect())
                        .unwrap_or_default()
                })
                .collect()
        })
        .unwrap_or_default();
    let weeks: Vec<Vec<f64>> = weeks.into_iter().rev().take(52).collect::<Vec<_>>().into_iter().rev().collect();
    let total = calendar.get("totalContributions").and_then(num).unwrap_or(0.0);

    let resp = CLIENT
        .get("https://api.github.com/notifications")
        .bearer_auth(&token)
        .header("Accept", "application/vnd.github+json")
        .query(&[("per_page", "50")])
        .send()
        .await
        .map_err(|e| format!("network error: {e}"))?;
    let more = resp.headers().get("link").and_then(|l| l.to_str().ok()).map(|l| l.contains("rel=\"next\"")).unwrap_or(false);
    let notifications = if resp.status().is_success() {
        resp.json::<Value>().await.ok().and_then(|n| n.as_array().map(|a| a.len())).unwrap_or(0)
    } else {
        0
    };
    let login = root.get("login").and_then(|l| l.as_str()).unwrap_or("");
    Ok(Outcome::Data(json!({ "login": login, "weeks": weeks, "total": total, "notifications": notifications, "notificationsMore": more })))
}

// ---------------------------------------------------------------------------------------------
// Weather (Open-Meteo, no key) & calendar
// ---------------------------------------------------------------------------------------------

async fn fetch_weather(ctx: &Ctx) -> R<Outcome> {
    let p = &ctx.settings.providers;
    let unit = if p.weather_fahrenheit { "fahrenheit" } else { "celsius" };
    let v = send_json(CLIENT.get("https://api.open-meteo.com/v1/forecast").query(&[
        ("latitude", p.weather_latitude.to_string()),
        ("longitude", p.weather_longitude.to_string()),
        ("hourly", "temperature_2m,weather_code,precipitation_probability".to_string()),
        ("current", "temperature_2m,weather_code,is_day".to_string()),
        ("daily", "weather_code,temperature_2m_max,temperature_2m_min".to_string()),
        ("temperature_unit", unit.to_string()),
        ("timezone", "auto".to_string()),
        ("forecast_days", "7".to_string()),
    ]))
    .await?;
    let times = path(&v, "hourly.time").and_then(|t| t.as_array()).cloned().unwrap_or_default();
    let temps = path(&v, "hourly.temperature_2m").and_then(|t| t.as_array()).cloned().unwrap_or_default();
    let codes = path(&v, "hourly.weather_code").and_then(|t| t.as_array()).cloned().unwrap_or_default();
    let precip = path(&v, "hourly.precipitation_probability").and_then(|t| t.as_array()).cloned().unwrap_or_default();
    let now_local = path(&v, "current.time").and_then(|t| t.as_str()).unwrap_or("").to_string();
    let now_hour = now_local.get(..13).unwrap_or("");
    let start = times.iter().position(|t| t.as_str().map(|s| s.get(..13).unwrap_or("") >= now_hour).unwrap_or(false)).unwrap_or(0);
    let hourly: Vec<Value> = (start..(start + 12).min(times.len()))
        .map(|i| {
            json!({
                "time": times[i],
                "temp": temps.get(i).and_then(num),
                "code": codes.get(i).and_then(num),
                "precip": precip.get(i).and_then(num),
            })
        })
        .collect();
    let daily_times = path(&v, "daily.time").and_then(|t| t.as_array()).cloned().unwrap_or_default();
    let daily: Vec<Value> = daily_times
        .iter()
        .enumerate()
        .map(|(i, date)| {
            json!({
                "date": date,
                "code": path(&v, &format!("daily.weather_code.{i}")).and_then(num),
                "high": path(&v, &format!("daily.temperature_2m_max.{i}")).and_then(num),
                "low": path(&v, &format!("daily.temperature_2m_min.{i}")).and_then(num),
            })
        })
        .collect();
    Ok(Outcome::Data(json!({
        "city": p.weather_city,
        "unit": if p.weather_fahrenheit { "F" } else { "C" },
        "current": path(&v, "current.temperature_2m").and_then(num),
        "code": path(&v, "current.weather_code").and_then(num),
        "isDay": path(&v, "current.is_day").and_then(num).map(|d| d > 0.0).unwrap_or(true),
        "high": path(&v, "daily.temperature_2m_max.0").and_then(num),
        "low": path(&v, "daily.temperature_2m_min.0").and_then(num),
        "hourly": hourly,
        "daily": daily,
    })))
}

/// Open-Meteo geocoding (free, no key): city auto-complete for the weather.
pub async fn geocode(query: &str, language: &str) -> R<Vec<Value>> {
    let q = query.trim();
    if q.chars().count() < 2 {
        return Ok(Vec::new());
    }
    let lang = if language == "en" { "en" } else { "pt" };
    let v = send_json(CLIENT.get("https://geocoding-api.open-meteo.com/v1/search").query(&[
        ("name", q),
        ("count", "8"),
        ("language", lang),
        ("format", "json"),
    ]))
    .await?;
    Ok(v["results"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| {
            Some(json!({
                "name": r["name"].as_str()?,
                "country": r["country"].as_str().unwrap_or(""),
                "admin": r["admin1"].as_str().unwrap_or(""),
                "latitude": r["latitude"].as_f64()?,
                "longitude": r["longitude"].as_f64()?,
            }))
        })
        .collect())
}

const LOCAL_EVENTS_KEY: &str = "calendar_local_events";

/// Events added from the calendar flyout's quick-add bar (kept in SQLite, merged into every feed).
pub fn local_events(db: &crate::storage::db::Db) -> Vec<Value> {
    db.kv_get(LOCAL_EVENTS_KEY).and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn save_local_events(db: &crate::storage::db::Db, events: &[Value]) -> R<()> {
    let json = serde_json::to_string(events).map_err(|e| e.to_string())?;
    db.kv_set(LOCAL_EVENTS_KEY, &json).map_err(|e| e.to_string())
}

async fn fetch_calendar(ctx: &Ctx) -> R<Outcome> {
    let local = local_events(&ctx.app.state::<AppState>().db);
    let Some(urls) = ctx.secret("ics_urls") else {
        if !local.is_empty() {
            return Ok(Outcome::Data(json!({ "events": local })));
        }
        return Ok(Outcome::Unconfigured("Add a private ICS / iCal feed URL in Settings › Calendar".into()));
    };
    let events = ical_parser::fetch_all(&CLIENT, &urls).await?;
    let mut events = serde_json::to_value(events).map_err(|e| e.to_string())?;
    if let Some(list) = events.as_array_mut() {
        list.extend(local);
    }
    Ok(Outcome::Data(json!({ "events": events })))
}

// ---------------------------------------------------------------------------------------------
// Simulation (offline testing). Values drift with time so automations can be exercised.
// ---------------------------------------------------------------------------------------------

fn wave(period_secs: f64, phase: f64) -> f64 {
    let t = Utc::now().timestamp() as f64;
    ((t / period_secs) * std::f64::consts::TAU + phase).sin()
}

fn sim_reset(hours: i64) -> Option<String> {
    Some((Utc::now() + ChronoDuration::hours(hours)).with_minute(0).unwrap_or_else(Utc::now).to_rfc3339())
}

fn sim_revenue(provider: &str, base: f64, goal: f64) -> Value {
    let mut b = Buckets::new();
    let today = b.today;
    for i in 0..60 {
        let day = today - ChronoDuration::days(59 - i);
        let weekday_boost = if day.weekday().number_from_monday() <= 5 { 1.15 } else { 0.75 };
        let trend = if i >= 30 { 1.31 } else { 1.0 };
        let noise = ((i as f64 * 1.7).sin() + 1.2) / 2.2;
        b.daily[i as usize] = (base / 30.0) * weekday_boost * trend * (0.7 + 0.6 * noise) / 1.31;
    }
    // Nudge the 30-day total so it straddles the $3,000 milestone over time (rule 3 testing).
    let total: f64 = b.daily[30..].iter().sum();
    let target = base + 60.0 * wave(1800.0, 0.0);
    let scale = if total > 0.0 { target / total } else { 1.0 };
    for v in b.daily[30..].iter_mut() {
        *v *= scale;
    }
    b.into_value(provider, "brl", Some(target * 0.97), goal)
}

fn simulate(id: &str, settings: &Settings) -> Option<Value> {
    let goal = settings.providers.revenue_goal;
    Some(match id {
        "claude" => json!({ "provider": "Claude", "plan": "Max", "tiers": [
            tier("five_hour", "Session", 46.0 + 20.0 * wave(3600.0, 0.3), sim_reset(2), Some(18000.0)),
            tier("seven_day", "Weekly", 86.0 + 3.0 * wave(7200.0, 1.0), Some((Utc::now() + ChronoDuration::days(2)).to_rfc3339()), Some(604800.0)),
            tier("seven_day_opus", "Opus", 31.0 + 6.0 * wave(5400.0, 2.0), Some((Utc::now() + ChronoDuration::days(2)).to_rfc3339()), Some(604800.0)),
        ]}),
        "chatgpt" => json!({ "provider": "ChatGPT", "plan": "plus", "tiers": [
            tier("primary_window", "5h", 38.0 + 15.0 * wave(2400.0, 0.0), sim_reset(3), Some(18000.0)),
            tier("secondary_window", "Weekly", 54.0, Some((Utc::now() + ChronoDuration::days(4)).to_rfc3339()), Some(604800.0)),
        ]}),
        "cakto" => sim_revenue("Cakto", 3012.0, goal),
        "youtube" => json!({ "followers": 48210, "deltaToday": 112, "handle": "winglass", "metric": "subscribers" }),
        "instagram" => json!({ "followers": 9031, "deltaToday": 14, "handle": "@winglass", "metric": "followers" }),
        "tiktok" => json!({ "followers": 23640, "deltaToday": 85, "handle": "@winglass", "metric": "followers" }),
        "github" => {
            let weeks: Vec<Vec<f64>> = (0..52)
                .map(|w| (0..7).map(|d| {
                    let x = ((w * 7 + d) as f64 * 12.9898).sin() * 43758.5453;
                    let r = x - x.floor();
                    if r < 0.28 { 0.0 } else { (r * 14.0).floor() }
                }).collect())
                .collect();
            let total: f64 = weeks.iter().flatten().sum();
            json!({ "login": "octocat", "weeks": weeks, "total": total, "notifications": 7, "notificationsMore": false })
        }
        "weather" => {
            let now = Local::now();
            let hourly: Vec<Value> = (0..12).map(|i| {
                let t = now + ChronoDuration::hours(i);
                json!({ "time": t.format("%Y-%m-%dT%H:00").to_string(), "temp": 36.0 - (i as f64 * 0.3).round(), "code": if i < 4 { 1 } else { 3 }, "precip": i * 5 })
            }).collect();
            let daily: Vec<Value> = (0..7).map(|i| {
                let d = now + ChronoDuration::days(i);
                let code = [1, 2, 3, 61, 1, 0, 2][i as usize];
                json!({ "date": d.format("%Y-%m-%d").to_string(), "code": code, "high": 38 - i % 3, "low": 29 - i % 2 })
            }).collect();
            json!({ "city": settings.providers.weather_city, "unit": if settings.providers.weather_fahrenheit { "F" } else { "C" }, "current": 36, "code": 1, "isDay": true, "high": 38, "low": 29, "hourly": hourly, "daily": daily })
        }
        "calendar" => {
            // Anchor the meeting to the current 20-minute block so it is always 0-20 minutes away.
            let now = Utc::now();
            let block = now.timestamp() / 1200;
            let meeting = Utc.timestamp_opt((block + 1) * 1200 - 120, 0).single().unwrap_or(now);
            let meeting = if meeting <= now { meeting + ChronoDuration::minutes(20) } else { meeting };
            let renewal = now + ChronoDuration::hours(20);
            let lunch = now + ChronoDuration::hours(3);
            json!({ "events": [
                { "uid": format!("sim-design-{block}"), "title": "Design review", "start": meeting.to_rfc3339(), "end": (meeting + ChronoDuration::minutes(30)).to_rfc3339(), "allDay": false, "location": "Zoom", "url": "https://calendar.google.com", "calendar": "Work" },
                { "uid": "sim-lunch", "title": "Lunch with Sam", "start": lunch.to_rfc3339(), "end": (lunch + ChronoDuration::hours(1)).to_rfc3339(), "allDay": false, "location": Value::Null, "url": Value::Null, "calendar": "Personal" },
                { "uid": "sim-renewal", "title": "Figma subscription renewal", "start": renewal.to_rfc3339(), "end": (renewal + ChronoDuration::minutes(15)).to_rfc3339(), "allDay": false, "location": Value::Null, "url": "https://www.figma.com/settings", "calendar": "Billing", "recurring": true },
            ]})
        }
        _ => return None,
    })
}

// ---------------------------------------------------------------------------------------------
// Dispatch & polling
// ---------------------------------------------------------------------------------------------

async fn fetch_one(ctx: &Ctx, id: &str) -> R<Outcome> {
    match id {
        "claude" => fetch_claude(ctx).await,
        "chatgpt" => fetch_chatgpt(ctx).await,
        "cakto" => fetch_cakto(ctx).await,
        "youtube" => fetch_youtube(ctx).await,
        "instagram" => fetch_instagram(ctx).await,
        "tiktok" => fetch_tiktok(ctx).await,
        "github" => fetch_github(ctx).await,
        "weather" => fetch_weather(ctx).await,
        "calendar" => fetch_calendar(ctx).await,
        other => Err(format!("unknown provider '{other}'")),
    }
}

const WEATHER_CACHE_KEY: &str = "weather_cache";

pub async fn refresh(app: &AppHandle, id: &str) -> ProviderResult {
    let settings = app.state::<AppState>().settings.read().clone();
    let result = if settings.simulation {
        match simulate(id, &settings) {
            Some(mut data) => {
                // Quick-added events show in simulation too.
                if let (true, Some(list)) = (id == "calendar", data["events"].as_array_mut()) {
                    list.extend(local_events(&app.state::<AppState>().db));
                }
                ProviderResult::new(id, "simulated", Some(data), None)
            }
            None => ProviderResult::new(id, "error", None, Some(format!("unknown provider '{id}'"))),
        }
    } else {
        let ctx = Ctx { app: app.clone(), settings };
        match fetch_one(&ctx, id).await {
            Ok(Outcome::Data(data)) => ProviderResult::new(id, "ok", Some(data), None),
            Ok(Outcome::Unconfigured(hint)) => ProviderResult::new(id, "unconfigured", None, Some(hint)),
            Err(err) => {
                // Keep showing the last good data alongside the error (weather: even after a
                // restart while offline, from SQLite).
                let previous = CACHE.lock().get(id).and_then(|p| p.data.clone()).or_else(|| {
                    (id == "weather").then(|| ctx.kv_get(WEATHER_CACHE_KEY)).flatten().and_then(|s| serde_json::from_str(&s).ok())
                });
                ProviderResult::new(id, "error", previous, Some(err))
            }
        }
    };
    if id == "weather" && result.status == "ok" {
        if let Some(data) = result.data.as_ref().and_then(|d| serde_json::to_string(d).ok()) {
            let _ = app.state::<AppState>().db.kv_set(WEATHER_CACHE_KEY, &data);
        }
    }
    CACHE.lock().insert(id.to_string(), result.clone());
    let _ = app.emit("provider:update", &result);
    result
}

/// Sequential on purpose: unconfigured providers return instantly, and serial requests keep
/// winglass a polite API citizen.
pub async fn refresh_all(app: &AppHandle) {
    for id in PROVIDERS {
        refresh(app, id).await;
    }
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut minute: u64 = 0;
        refresh_all(&app).await;
        loop {
            tokio::time::sleep(Duration::from_secs(60)).await;
            minute += 1;
            let (poll, simulation) = {
                let s = app.state::<AppState>().settings.read().clone();
                (s.providers.poll_minutes.max(1) as u64, s.simulation)
            };
            // Simulation refreshes every minute so drifting values exercise the automations.
            if simulation || minute % poll == 0 {
                refresh_all(&app).await;
            } else if minute % 30 == 0 {
                refresh(&app, "weather").await;
            }
        }
    });
}

#[cfg(test)]
mod cakto_tests {
    use super::*;

    #[test]
    fn sums_decimal_amounts_into_daily_buckets_and_follows_pages() {
        let now = Utc::now().to_rfc3339();
        let old = (Utc::now() - ChronoDuration::days(45)).to_rfc3339();
        let page = json!({ "next": "https://api.cakto.com.br/public_api/orders/?page=2", "results": [
            { "amount": "34.35", "paidAt": now },
            { "amount": "10.65", "paidAt": now },
            { "amount": "20.00", "paidAt": old },
            { "amount": "99.00", "paidAt": null },
        ]});
        let mut buckets = Buckets::new();
        assert_eq!(cakto_page(&page, &mut buckets), Ok(true));
        assert_eq!(cakto_page(&json!({ "next": null, "results": [] }), &mut buckets), Ok(false));
        assert!(cakto_page(&json!({ "detail": "forbidden" }), &mut buckets).is_err());
        let data = buckets.into_value("Cakto", "brl", None, 100.0);
        assert!((data["total30d"].as_f64().unwrap() - 45.0).abs() < 1e-9);
        assert!((data["previous30d"].as_f64().unwrap() - 20.0).abs() < 1e-9);
        assert_eq!(data["currency"], "BRL");
    }
}

#[cfg(test)]
mod tiktok_tests {
    use super::tiktok_followers;

    #[test]
    fn parses_exact_then_rounded_then_missing() {
        let page = r#""stats":{"followerCount":162900000,"heart":1},"statsV2":{"followerCount":"162924512""#;
        assert_eq!(tiktok_followers(page), Some(162924512.0));
        assert_eq!(tiktok_followers(r#""stats":{"followerCount":9031,"#), Some(9031.0));
        assert_eq!(tiktok_followers(r#""statusCode":10221"#), None);
    }
}
