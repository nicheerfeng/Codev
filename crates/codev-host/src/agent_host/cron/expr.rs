//! Schedule expression parsing (`at`, `every`, 5-field `cron`) and next-run calculation.
use chrono::{
    DateTime, Datelike, Duration as ChronoDuration, FixedOffset, Local, NaiveDate, NaiveDateTime,
    TimeZone, Timelike, Utc,
};

pub const MIN_EVERY_MS: i64 = 60_000;
const MAX_CRON_SEARCH_MINUTES: i64 = 366 * 24 * 60 * 2;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ScheduleSpec {
    At(i64),
    Every(i64),
    Cron(CronExpr),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CronExpr {
    minutes: [bool; 60],
    hours: [bool; 24],
    dom: [bool; 32],
    months: [bool; 13],
    dow: [bool; 7],
    dom_any: bool,
    dow_any: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum TzMode {
    Local,
    Fixed(FixedOffset),
    Iana(chrono_tz::Tz),
}

fn parse_tz(tz: &str) -> Result<TzMode, String> {
    let trimmed = tz.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
        return Ok(TzMode::Local);
    }
    if trimmed.eq_ignore_ascii_case("utc") || trimmed == "Z" || trimmed == "z" {
        return Ok(TzMode::Fixed(FixedOffset::east_opt(0).unwrap()));
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() == 6 && (bytes[0] == b'+' || bytes[0] == b'-') && bytes[3] == b':' {
        let sign = if bytes[0] == b'-' { -1 } else { 1 };
        let h: i32 = trimmed[1..3]
            .parse()
            .map_err(|_| format!("无效时区偏移：{tz}"))?;
        let m: i32 = trimmed[4..6]
            .parse()
            .map_err(|_| format!("无效时区偏移：{tz}"))?;
        if h > 14 || m >= 60 {
            return Err(format!("时区偏移超出范围：{tz}"));
        }
        let secs = sign * (h * 3600 + m * 60);
        return FixedOffset::east_opt(secs)
            .map(TzMode::Fixed)
            .ok_or_else(|| format!("无效时区偏移：{tz}"));
    }
    if let Ok(iana) = trimmed.parse::<chrono_tz::Tz>() {
        return Ok(TzMode::Iana(iana));
    }
    Err(format!("暂不支持的时区：{tz}（可使用 local、UTC、+08:00 或 IANA 时区如 Asia/Shanghai）"))
}

pub fn parse_duration_ms(raw: &str) -> Result<i64, String> {
    let s = raw.trim().to_ascii_lowercase();
    if s.is_empty() {
        return Err("时间间隔不能为空".into());
    }
    let (num_str, mult_ms) = if let Some(v) = s.strip_suffix("ms") {
        (v, 1i64)
    } else if let Some(v) = s.strip_suffix('s') {
        (v, 1_000i64)
    } else if let Some(v) = s.strip_suffix('m') {
        (v, 60_000i64)
    } else if let Some(v) = s.strip_suffix('h') {
        (v, 3_600_000i64)
    } else if let Some(v) = s.strip_suffix('d') {
        (v, 86_400_000i64)
    } else if let Some(v) = s.strip_suffix('w') {
        (v, 7 * 86_400_000i64)
    } else {
        return Err(format!("无法解析时间间隔：{raw}（示例：15m、2h、1d）"));
    };
    let n: i64 = num_str
        .trim()
        .parse()
        .map_err(|_| format!("无效数字：{raw}"))?;
    if n <= 0 {
        return Err(format!("时间间隔必须大于 0：{raw}"));
    }
    n.checked_mul(mult_ms)
        .ok_or_else(|| format!("时间间隔溢出：{raw}"))
}

pub fn parse_at_ms(raw: &str, tz: &str, now_ms: i64) -> Result<i64, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("时间参数不能为空".into());
    }
    if let Some(rel) = s.strip_prefix('+') {
        let delta = parse_duration_ms(rel)?;
        return now_ms
            .checked_add(delta)
            .ok_or_else(|| "目标时间溢出".into());
    }
    if s.bytes().all(|b| b.is_ascii_digit()) {
        return s.parse::<i64>().map_err(|_| format!("无效时间戳：{raw}"));
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Ok(dt.timestamp_millis());
    }
    let normalized = s.replace('T', " ");
    let naive = NaiveDateTime::parse_from_str(&normalized, "%Y-%m-%d %H:%M:%S")
        .or_else(|_| NaiveDateTime::parse_from_str(&normalized, "%Y-%m-%d %H:%M"))
        .map_err(|_| {
            format!("无法解析 --at 时间：{raw}（支持 +30m、YYYY-MM-DD HH:MM、RFC3339 或 Unix 毫秒）")
        })?;
    match parse_tz(tz)? {
        TzMode::Fixed(offset) => offset
            .from_local_datetime(&naive)
            .earliest()
            .map(|dt| dt.timestamp_millis())
            .ok_or_else(|| format!("无效日期时间：{raw}")),
        TzMode::Local => Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|dt| dt.timestamp_millis())
            .ok_or_else(|| format!("无效本地日期时间：{raw}")),
        TzMode::Iana(iana) => iana
            .from_local_datetime(&naive)
            .earliest()
            .map(|dt| dt.timestamp_millis())
            .ok_or_else(|| format!("无效时区日期时间：{raw} ({tz})")),
    }
}

fn parse_field(field: &str, min: u32, max: u32, map_seven_to_zero: bool) -> Result<(Vec<u32>, bool), String> {
    let trimmed = field.trim();
    if trimmed.is_empty() {
        return Err("Cron 字段不能为空".into());
    }
    let is_any = trimmed == "*";
    let mut out = Vec::new();
    for part in trimmed.split(',') {
        let part = part.trim();
        let (range_part, step) = if let Some((l, r)) = part.split_once('/') {
            let st: u32 = r
                .trim()
                .parse()
                .map_err(|_| format!("无效 Cron 步长：{part}"))?;
            if st == 0 {
                return Err(format!("Cron 步长不能为 0：{part}"));
            }
            (l.trim(), st)
        } else {
            (part, 1u32)
        };
        let (start, end) = if range_part == "*" {
            (min, max)
        } else if let Some((a, b)) = range_part.split_once('-') {
            let s: u32 = a.trim().parse().map_err(|_| format!("无效 Cron 数值：{part}"))?;
            let e: u32 = b.trim().parse().map_err(|_| format!("无效 Cron 数值：{part}"))?;
            (s, e)
        } else {
            let v: u32 = range_part
                .parse()
                .map_err(|_| format!("无效 Cron 数值：{part}"))?;
            (v, if part.contains('/') { max } else { v })
        };
        if start < min || end > max || start > end {
            return Err(format!("Cron 数值越界（允许 {min}-{max}）：{part}"));
        }
        let mut cur = start;
        while cur <= end {
            let val = if map_seven_to_zero && cur == 7 { 0 } else { cur };
            if !out.contains(&val) {
                out.push(val);
            }
            match cur.checked_add(step) {
                Some(next) => cur = next,
                None => break,
            }
        }
    }
    Ok((out, is_any))
}

impl CronExpr {
    pub fn parse(raw: &str) -> Result<Self, String> {
        let fields: Vec<&str> = raw.split_whitespace().collect();
        if fields.len() != 5 {
            return Err(format!(
                "Cron 表达式须为 5 段（分 时 日 月 周），收到 {} 段：{raw}",
                fields.len()
            ));
        }
        let mut minutes = [false; 60];
        let mut hours = [false; 24];
        let mut dom = [false; 32];
        let mut months = [false; 13];
        let mut dow = [false; 7];

        for v in parse_field(fields[0], 0, 59, false)?.0 {
            minutes[v as usize] = true;
        }
        for v in parse_field(fields[1], 0, 23, false)?.0 {
            hours[v as usize] = true;
        }
        let (dom_vals, dom_any) = parse_field(fields[2], 1, 31, false)?;
        for v in dom_vals {
            dom[v as usize] = true;
        }
        for v in parse_field(fields[3], 1, 12, false)?.0 {
            months[v as usize] = true;
        }
        let (dow_vals, dow_any) = parse_field(fields[4], 0, 7, true)?;
        for v in dow_vals {
            dow[v as usize] = true;
        }

        Ok(Self {
            minutes,
            hours,
            dom,
            months,
            dow,
            dom_any,
            dow_any,
        })
    }

    fn matches_naive(&self, dt: &NaiveDateTime) -> bool {
        let month_ok = self.months[dt.month() as usize];
        let hour_ok = self.hours[dt.hour() as usize];
        let min_ok = self.minutes[dt.minute() as usize];
        if !month_ok || !hour_ok || !min_ok {
            return false;
        }
        let dom_ok = self.dom[dt.day() as usize];
        let dow_idx = dt.weekday().num_days_from_sunday() as usize;
        let dow_ok = self.dow[dow_idx];
        match (self.dom_any, self.dow_any) {
            (true, true) => true,
            (true, false) => dow_ok,
            (false, true) => dom_ok,
            (false, false) => dom_ok || dow_ok,
        }
    }

    pub fn next_after_ms(&self, after_ms: i64, tz: &str) -> Result<i64, String> {
        let mode = parse_tz(tz)?;
        // Advance strictly to the start of the next whole minute.
        let base_secs = after_ms.div_euclid(1_000);
        let start_secs = (base_secs / 60 + 1) * 60;
        let start_utc = Utc
            .timestamp_opt(start_secs, 0)
            .single()
            .ok_or_else(|| "时间计算溢出".to_string())?;
        let mut cursor = match mode {
            TzMode::Fixed(off) => start_utc.with_timezone(&off).naive_local(),
            TzMode::Local => start_utc.with_timezone(&Local).naive_local(),
            TzMode::Iana(iana) => start_utc.with_timezone(&iana).naive_local(),
        };

        for _ in 0..MAX_CRON_SEARCH_MINUTES {
            if !self.months[cursor.month() as usize] {
                let (y, m) = if cursor.month() == 12 {
                    (cursor.year() + 1, 1)
                } else {
                    (cursor.year(), cursor.month() + 1)
                };
                cursor = NaiveDate::from_ymd_opt(y, m, 1)
                    .and_then(|d| d.and_hms_opt(0, 0, 0))
                    .ok_or_else(|| "Cron 日期溢出".to_string())?;
                continue;
            }
            let dom_ok = self.dom[cursor.day() as usize];
            let dow_ok = self.dow[cursor.weekday().num_days_from_sunday() as usize];
            let day_ok = match (self.dom_any, self.dow_any) {
                (true, true) => true,
                (true, false) => dow_ok,
                (false, true) => dom_ok,
                (false, false) => dom_ok || dow_ok,
            };
            if !day_ok {
                cursor = (cursor.date() + ChronoDuration::days(1))
                    .and_hms_opt(0, 0, 0)
                    .ok_or_else(|| "Cron 日期溢出".to_string())?;
                continue;
            }
            if !self.hours[cursor.hour() as usize] {
                cursor = cursor
                    .with_minute(0)
                    .and_then(|d| d.checked_add_signed(ChronoDuration::hours(1)))
                    .ok_or_else(|| "Cron 时间溢出".to_string())?;
                continue;
            }
            if self.matches_naive(&cursor) {
                let resolved = match mode {
                    TzMode::Fixed(off) => off.from_local_datetime(&cursor).earliest().map(|d| d.timestamp_millis()),
                    TzMode::Local => Local.from_local_datetime(&cursor).earliest().map(|d| d.timestamp_millis()),
                    TzMode::Iana(iana) => iana.from_local_datetime(&cursor).earliest().map(|d| d.timestamp_millis()),
                };
                if let Some(ms) = resolved {
                    if ms > after_ms {
                        return Ok(ms);
                    }
                }
            }
            cursor = cursor
                .checked_add_signed(ChronoDuration::minutes(1))
                .ok_or_else(|| "Cron 时间溢出".to_string())?;
        }
        Err("在未来 2 年内找不到匹配的 Cron 触发时间".into())
    }
}

pub fn parse_schedule(kind: &str, expr: &str, tz: &str, now_ms: i64) -> Result<ScheduleSpec, String> {
    parse_tz(tz)?;
    match kind {
        "at" => Ok(ScheduleSpec::At(parse_at_ms(expr, tz, now_ms)?)),
        "every" => {
            let ms = parse_duration_ms(expr)?;
            if ms < MIN_EVERY_MS {
                return Err("Cron 周期最小间隔为 1m（60 秒）".into());
            }
            Ok(ScheduleSpec::Every(ms))
        }
        "cron" => Ok(ScheduleSpec::Cron(CronExpr::parse(expr)?)),
        other => Err(format!("不支持的调度类型：{other}")),
    }
}

pub fn compute_next_run(
    schedule_kind: &str,
    schedule_expr: &str,
    tz: &str,
    after_ms: i64,
    is_initial: bool,
) -> Result<Option<i64>, String> {
    match parse_schedule(schedule_kind, schedule_expr, tz, after_ms)? {
        ScheduleSpec::At(ts) => {
            if is_initial {
                Ok(Some(ts))
            } else {
                Ok(None)
            }
        }
        ScheduleSpec::Every(interval_ms) => Ok(Some(after_ms.saturating_add(interval_ms))),
        ScheduleSpec::Cron(expr) => Ok(Some(expr.next_after_ms(after_ms, tz)?)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_durations_and_enforces_min_interval() {
        assert_eq!(parse_duration_ms("1m").unwrap(), 60_000);
        assert_eq!(parse_duration_ms("2h").unwrap(), 7_200_000);
        assert_eq!(parse_duration_ms("1d").unwrap(), 86_400_000);
        assert!(parse_schedule("every", "30s", "local", 0).is_err());
        assert!(parse_schedule("every", "1m", "local", 0).is_ok());
    }

    #[test]
    fn parses_at_relative_and_fixed_offset() {
        let now = 1_700_000_000_000i64;
        assert_eq!(parse_at_ms("+15m", "UTC", now).unwrap(), now + 900_000);
        let ts = parse_at_ms("2026-12-25 09:30", "+08:00", now).unwrap();
        let utc = Utc.timestamp_millis_opt(ts).single().unwrap();
        assert_eq!(utc.format("%Y-%m-%d %H:%M").to_string(), "2026-12-25 01:30");
    }

    #[test]
    fn computes_five_field_cron_next_run_in_fixed_tz() {
        let expr = CronExpr::parse("30 9 * * 1-5").unwrap();
        // 2026-12-25 09:30 +08:00 (Friday) -> after 09:30 should jump to Monday 2026-12-28 09:30 +08:00
        let base = parse_at_ms("2026-12-25 09:30", "+08:00", 0).unwrap();
        let next = expr.next_after_ms(base, "+08:00").unwrap();
        let local = FixedOffset::east_opt(8 * 3600)
            .unwrap()
            .timestamp_millis_opt(next)
            .single()
            .unwrap();
        assert_eq!(local.format("%Y-%m-%d %H:%M").to_string(), "2026-12-28 09:30");

        let step = CronExpr::parse("*/15 * * * *").unwrap();
        let base2 = parse_at_ms("2026-12-25 10:02", "UTC", 0).unwrap();
        let next2 = step.next_after_ms(base2, "UTC").unwrap();
        let utc2 = Utc.timestamp_millis_opt(next2).single().unwrap();
        assert_eq!(utc2.format("%Y-%m-%d %H:%M").to_string(), "2026-12-25 10:15");
    }
}
