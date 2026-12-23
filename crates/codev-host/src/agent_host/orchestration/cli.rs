//! CLI entrypoint and argument parser for `<codev> agent <op>`.
use super::{GUIDE, ROUTE};
use crate::agent_host::builtin_skill;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::Read;
use std::time::Duration;

const MAX_STDIN_BYTES: u64 = 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CliEnvelope {
    pub(super) args: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) stdin_json: Option<Value>,
}

#[derive(Clone, Debug)]
pub(super) enum AgentCommand {
    Models {
        harness: Option<String>,
    },
    Spawn {
        name: String,
        profile: Option<String>,
        role: Option<String>,
        harness: Option<String>,
        model: Option<String>,
        thinking: Option<String>,
        max_cost_usd: Option<f64>,
        request_id: Option<String>,
        fork: bool,
        entry_id: Option<String>,
        prompt: String,
    },
    List {
        include_archived: bool,
    },
    Read {
        target: String,
        run_seq: Option<u32>,
        cursor: Option<usize>,
        limit: usize,
    },
    Wait {
        targets: Vec<String>,
        run_seq: Option<u32>,
        timeout_ms: u64,
    },
    Send {
        target: String,
        mode: String,
        model: Option<String>,
        thinking: Option<String>,
        request_id: Option<String>,
        message: String,
    },
    Rename {
        target: String,
        name: String,
        role: Option<String>,
    },
    Stop {
        target: String,
        tree: bool,
    },
    Archive {
        target: String,
        unarchive: bool,
    },
    MailSend {
        target: String,
        wake: bool,
        hop: Option<u32>,
        request_id: Option<String>,
        message: String,
    },
    MailAsk {
        target: String,
        timeout_ms: u64,
        request_id: Option<String>,
        message: String,
    },
    MailReply {
        msg_id: String,
        message: String,
    },
    MailInbox {
        unread_only: bool,
        limit: usize,
    },
}

/// Intercept `<codev> agent ...` before Tauri single-instance or server startup.
pub fn run_agent_cli() {
    let mut os_args = std::env::args_os().skip(1);
    if os_args.next().as_deref() != Some(std::ffi::OsStr::new("agent")) {
        return;
    }
    let args: Vec<String> = os_args.map(|a| a.to_string_lossy().into_owned()).collect();
    if args.is_empty() || matches!(args[0].as_str(), "help" | "--help" | "-h") {
        println!("{GUIDE}");
        std::process::exit(0);
    }
    let result = read_stdin_if_requested(&args).and_then(|stdin_json| {
        let _ = parse_cli_request(&args, stdin_json.clone())?;
        let (port, key) =
            builtin_skill::read_loopback_env("请在启用了子代理编排的 Codev 代理回合内执行此命令")?;
        send_request(port, &key, &CliEnvelope { args, stdin_json })
    });
    match result {
        Ok(output) => {
            println!("{output}");
            std::process::exit(0);
        }
        Err(error) => {
            eprintln!("Codev: {error}");
            std::process::exit(1);
        }
    }
}

fn read_stdin_if_requested(args: &[String]) -> Result<Option<Value>, String> {
    if !args.iter().any(|a| a == "--stdin-json") {
        return Ok(None);
    }
    let mut buf = Vec::new();
    std::io::stdin()
        .take(MAX_STDIN_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|e| format!("读取 stdin JSON 失败：{e}"))?;
    if buf.len() as u64 > MAX_STDIN_BYTES {
        return Err("stdin JSON 超过 1 MiB 限制".into());
    }
    let val: Value = serde_json::from_slice(&buf).map_err(|e| format!("无效的 stdin JSON：{e}"))?;
    if !val.is_object() {
        return Err("stdin JSON 必须是对象".into());
    }
    Ok(Some(val))
}

fn send_request(port: u16, key: &str, body: &CliEnvelope) -> Result<String, String> {
    let client = ureq::AgentBuilder::new()
        .redirects(0)
        .timeout(Duration::from_secs(330))
        .build();
    let response = client
        .post(&format!("http://127.0.0.1:{port}{ROUTE}"))
        .set("Authorization", &format!("Bearer {key}"))
        .send_json(body);
    match response {
        Ok(res) => res.into_string().map_err(|e| e.to_string()),
        Err(ureq::Error::Status(_, res)) => Err(res.into_string().unwrap_or_default()),
        Err(ureq::Error::Transport(e)) => Err(e.to_string()),
    }
}

fn stdin_str(stdin: &Option<Value>, key: &str) -> Option<String> {
    stdin
        .as_ref()
        .and_then(|v| v.get(key))
        .and_then(Value::as_str)
        .map(str::to_owned)
}

fn next_val<'a>(args: &'a [String], i: &mut usize, flag: &str) -> Result<&'a str, String> {
    *i += 1;
    args.get(*i)
        .map(String::as_str)
        .ok_or_else(|| format!("缺少 {flag} 参数值"))
}

pub(super) fn parse_cli_request(
    args: &[String],
    stdin: Option<Value>,
) -> Result<AgentCommand, String> {
    let Some(sub) = args.first().map(String::as_str) else {
        return Err("缺少子命令，请运行 agent help".into());
    };
    let rest = &args[1..];
    match sub {
        "models" => {
            let mut harness = None;
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--harness" => harness = Some(next_val(rest, &mut i, "--harness")?.into()),
                    "--stdin-json" => {}
                    other => return Err(format!("未知参数：{other}")),
                }
                i += 1;
            }
            Ok(AgentCommand::Models { harness })
        }
        "spawn" => {
            let mut name = stdin_str(&stdin, "name");
            let mut profile = stdin_str(&stdin, "profile");
            let mut role = stdin_str(&stdin, "role");
            let mut harness = stdin_str(&stdin, "harness");
            let mut model = stdin_str(&stdin, "model");
            let mut thinking = stdin_str(&stdin, "thinking");
            let mut max_cost_usd = stdin
                .as_ref()
                .and_then(|v| v.get("maxCostUsd").or_else(|| v.get("max_cost_usd")))
                .and_then(Value::as_f64);
            let mut request_id =
                stdin_str(&stdin, "requestId").or_else(|| stdin_str(&stdin, "request_id"));
            let mut fork = stdin
                .as_ref()
                .and_then(|v| v.get("fork"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut entry_id = stdin_str(&stdin, "entryId")
                .or_else(|| stdin_str(&stdin, "entry_id"))
                .or_else(|| stdin_str(&stdin, "forkEntryId"));
            let mut prompt = stdin_str(&stdin, "prompt");
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--name" => name = Some(next_val(rest, &mut i, "--name")?.into()),
                    "--profile" => profile = Some(next_val(rest, &mut i, "--profile")?.into()),
                    "--role" => role = Some(next_val(rest, &mut i, "--role")?.into()),
                    "--harness" => harness = Some(next_val(rest, &mut i, "--harness")?.into()),
                    "--model" => model = Some(next_val(rest, &mut i, "--model")?.into()),
                    "--thinking" => thinking = Some(next_val(rest, &mut i, "--thinking")?.into()),
                    "--fork" | "-fork" => fork = true,
                    "--entry-id" => entry_id = Some(next_val(rest, &mut i, "--entry-id")?.into()),
                    "--fork-entry" => {
                        entry_id = Some(next_val(rest, &mut i, "--fork-entry")?.into())
                    }
                    "--access" => {
                        return Err("--access 已移除：子代理与同 harness 的普通会话拥有相同工具权限，请在 Agent 设置中调整该 harness 的权限".into())
                    }
                    "--max-cost" => {
                        let raw = next_val(rest, &mut i, "--max-cost")?;
                        let v: f64 = raw.parse().map_err(|_| "--max-cost 必须是正数")?;
                        if !v.is_finite() || v <= 0.0 {
                            return Err("--max-cost 必须是正数".into());
                        }
                        max_cost_usd = Some(v);
                    }
                    "--request-id" => {
                        request_id = Some(next_val(rest, &mut i, "--request-id")?.into())
                    }
                    "--prompt" => prompt = Some(next_val(rest, &mut i, "--prompt")?.into()),
                    "--stdin-json" => {}
                    other => return Err(format!("未知参数：{other}")),
                }
                i += 1;
            }
            let entry_id = entry_id
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if entry_id.is_some() && !fork {
                return Err("--entry-id 仅可与 --fork 同时使用".into());
            }
            let name = name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or("spawn 必须提供 --name")?;
            let prompt = prompt
                .filter(|s| !s.trim().is_empty())
                .ok_or("spawn 必须提供 --prompt（或通过 --stdin-json 传入 prompt）")?;
            Ok(AgentCommand::Spawn {
                name,
                profile,
                role,
                harness,
                model,
                thinking,
                max_cost_usd,
                request_id,
                fork,
                entry_id,
                prompt,
            })
        }
        "list" => {
            let mut include_archived = false;
            for flag in rest {
                match flag.as_str() {
                    "--include-archived" | "--all" => include_archived = true,
                    "--stdin-json" => {}
                    other => return Err(format!("未知参数：{other}")),
                }
            }
            Ok(AgentCommand::List { include_archived })
        }
        "read" => {
            let mut target = None;
            let mut run_seq = None;
            let mut cursor = None;
            let mut limit = 20usize;
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--run-seq" => {
                        run_seq = Some(
                            next_val(rest, &mut i, "--run-seq")?
                                .parse()
                                .map_err(|_| "--run-seq 必须是正整数")?,
                        )
                    }
                    "--cursor" => {
                        cursor = Some(
                            next_val(rest, &mut i, "--cursor")?
                                .parse()
                                .map_err(|_| "--cursor 必须是非负整数")?,
                        )
                    }
                    "--limit" => {
                        let v: usize = next_val(rest, &mut i, "--limit")?
                            .parse()
                            .map_err(|_| "--limit 必须是正整数")?;
                        limit = v.clamp(1, 100);
                    }
                    "--stdin-json" => {}
                    other if !other.starts_with("--") && target.is_none() => {
                        target = Some(other.to_string())
                    }
                    other => return Err(format!("未知参数：{other}")),
                }
                i += 1;
            }
            Ok(AgentCommand::Read {
                target: target.ok_or("read 必须指定子代理名称或 sessionId")?,
                run_seq,
                cursor,
                limit,
            })
        }
        "wait" => {
            let mut targets = Vec::new();
            let mut run_seq = None;
            let mut timeout_ms = 30_000u64;
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--run-seq" => {
                        run_seq = Some(
                            next_val(rest, &mut i, "--run-seq")?
                                .parse()
                                .map_err(|_| "--run-seq 必须是正整数")?,
                        )
                    }
                    "--timeout" => {
                        let v: u64 = next_val(rest, &mut i, "--timeout")?
                            .parse()
                            .map_err(|_| "--timeout 必须是毫秒整数")?;
                        timeout_ms = v.clamp(500, 300_000);
                    }
                    "--stdin-json" => {}
                    other if !other.starts_with("--") => targets.push(other.to_string()),
                    other => return Err(format!("未知参数：{other}")),
                }
                i += 1;
            }
            if targets.is_empty() {
                return Err("wait 必须至少指定一个子代理名称或 sessionId".into());
            }
            Ok(AgentCommand::Wait {
                targets,
                run_seq,
                timeout_ms,
            })
        }
        "send" => {
            let mut target = stdin_str(&stdin, "target");
            let mut mode = stdin_str(&stdin, "mode").unwrap_or_else(|| "followup".into());
            let mut model = stdin_str(&stdin, "model");
            let mut thinking = stdin_str(&stdin, "thinking");
            let mut request_id =
                stdin_str(&stdin, "requestId").or_else(|| stdin_str(&stdin, "request_id"));
            let mut message = stdin_str(&stdin, "message");
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--mode" => mode = next_val(rest, &mut i, "--mode")?.to_ascii_lowercase(),
                    "--model" => model = Some(next_val(rest, &mut i, "--model")?.into()),
                    "--thinking" => thinking = Some(next_val(rest, &mut i, "--thinking")?.into()),
                    "--request-id" => {
                        request_id = Some(next_val(rest, &mut i, "--request-id")?.into())
                    }
                    "--message" => message = Some(next_val(rest, &mut i, "--message")?.into()),
                    "--stdin-json" => {}
                    other if !other.starts_with("--") && target.is_none() => {
                        target = Some(other.to_string())
                    }
                    other => return Err(format!("未知参数：{other}")),
                }
                i += 1;
            }
            if !matches!(mode.as_str(), "followup" | "steer") {
                return Err("--mode 仅支持 followup 或 steer".into());
            }
            let model = model.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
            let thinking = thinking
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if mode == "steer" && (model.is_some() || thinking.is_some()) {
                return Err(
                    "--mode steer 暂不支持同时切换 --model 或 --thinking，请等待回合结束后使用默认 followup 模式发送"
                        .into(),
                );
            }
            Ok(AgentCommand::Send {
                target: target.ok_or("send 必须指定子代理名称或 sessionId")?,
                mode,
                model,
                thinking,
                request_id,
                message: message
                    .filter(|s| !s.trim().is_empty())
                    .ok_or("send 必须提供 --message")?,
            })
        }
        "rename" => {
            let mut target = stdin_str(&stdin, "target");
            let mut name = stdin_str(&stdin, "name");
            let mut role = stdin_str(&stdin, "role");
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--name" => name = Some(next_val(rest, &mut i, "--name")?.into()),
                    "--role" => role = Some(next_val(rest, &mut i, "--role")?.into()),
                    "--stdin-json" => {}
                    other if !other.starts_with("--") && target.is_none() => {
                        target = Some(other.to_string())
                    }
                    other if !other.starts_with("--") && name.is_none() => {
                        name = Some(other.to_string())
                    }
                    other => return Err(format!("未知参数：{other}")),
                }
                i += 1;
            }
            let target = target.ok_or("rename 必须指定子代理名称或 sessionId")?;
            let name = name
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or("rename 必须提供新的 --name")?;
            Ok(AgentCommand::Rename { target, name, role })
        }
        "stop" => {
            let mut target = None;
            let mut tree = false;
            for item in rest {
                match item.as_str() {
                    "--tree" => tree = true,
                    "--stdin-json" => {}
                    other if !other.starts_with("--") && target.is_none() => {
                        target = Some(other.to_string())
                    }
                    other => return Err(format!("未知参数：{other}")),
                }
            }
            let target = target.ok_or("stop 必须指定子代理名称、sessionId 或 traceId")?;
            Ok(AgentCommand::Stop { target, tree })
        }
        "mail" => {
            let Some((mail_op, mrest)) = rest.split_first() else {
                return Err("mail 需要子命令：send | ask | reply | inbox".into());
            };
            match mail_op.as_str() {
                "send" => {
                    let mut target = stdin_str(&stdin, "target");
                    let mut wake = stdin
                        .as_ref()
                        .and_then(|v| v.get("wake"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let mut hop = stdin
                        .as_ref()
                        .and_then(|v| v.get("hop"))
                        .and_then(Value::as_u64)
                        .map(|n| n as u32);
                    let mut request_id =
                        stdin_str(&stdin, "requestId").or_else(|| stdin_str(&stdin, "request_id"));
                    let mut message = stdin_str(&stdin, "message");
                    let mut i = 0;
                    while i < mrest.len() {
                        match mrest[i].as_str() {
                            "--wake" => wake = true,
                            "--hop" => {
                                hop = Some(
                                    next_val(mrest, &mut i, "--hop")?
                                        .parse()
                                        .map_err(|_| "--hop 必须是非负整数")?,
                                )
                            }
                            "--request-id" => {
                                request_id = Some(next_val(mrest, &mut i, "--request-id")?.into())
                            }
                            "--message" => {
                                message = Some(next_val(mrest, &mut i, "--message")?.into())
                            }
                            "--stdin-json" => {}
                            other if !other.starts_with("--") && target.is_none() => {
                                target = Some(other.to_string())
                            }
                            other => return Err(format!("未知参数：{other}")),
                        }
                        i += 1;
                    }
                    Ok(AgentCommand::MailSend {
                        target: target.ok_or("mail send 必须指定目标会话")?,
                        wake,
                        hop,
                        request_id,
                        message: message
                            .filter(|s| !s.trim().is_empty())
                            .ok_or("mail send 必须提供 --message")?,
                    })
                }
                "ask" => {
                    let mut target = stdin_str(&stdin, "target");
                    let mut timeout_ms = 30_000u64;
                    let mut request_id =
                        stdin_str(&stdin, "requestId").or_else(|| stdin_str(&stdin, "request_id"));
                    let mut message = stdin_str(&stdin, "message");
                    let mut i = 0;
                    while i < mrest.len() {
                        match mrest[i].as_str() {
                            "--timeout" => {
                                let v: u64 = next_val(mrest, &mut i, "--timeout")?
                                    .parse()
                                    .map_err(|_| "--timeout 必须是毫秒整数")?;
                                timeout_ms = v.clamp(500, 300_000);
                            }
                            "--request-id" => {
                                request_id = Some(next_val(mrest, &mut i, "--request-id")?.into())
                            }
                            "--message" => {
                                message = Some(next_val(mrest, &mut i, "--message")?.into())
                            }
                            "--stdin-json" => {}
                            other if !other.starts_with("--") && target.is_none() => {
                                target = Some(other.to_string())
                            }
                            other => return Err(format!("未知参数：{other}")),
                        }
                        i += 1;
                    }
                    Ok(AgentCommand::MailAsk {
                        target: target.ok_or("mail ask 必须指定目标会话")?,
                        timeout_ms,
                        request_id,
                        message: message
                            .filter(|s| !s.trim().is_empty())
                            .ok_or("mail ask 必须提供 --message")?,
                    })
                }
                "reply" => {
                    let mut msg_id = stdin_str(&stdin, "msgId").or_else(|| stdin_str(&stdin, "id"));
                    let mut message = stdin_str(&stdin, "message");
                    let mut i = 0;
                    while i < mrest.len() {
                        match mrest[i].as_str() {
                            "--message" => {
                                message = Some(next_val(mrest, &mut i, "--message")?.into())
                            }
                            "--stdin-json" => {}
                            other if !other.starts_with("--") && msg_id.is_none() => {
                                msg_id = Some(other.to_string())
                            }
                            other => return Err(format!("未知参数：{other}")),
                        }
                        i += 1;
                    }
                    Ok(AgentCommand::MailReply {
                        msg_id: msg_id.ok_or("mail reply 必须指定消息 ID")?,
                        message: message
                            .filter(|s| !s.trim().is_empty())
                            .ok_or("mail reply 必须提供 --message")?,
                    })
                }
                "inbox" => {
                    let mut unread_only = false;
                    let mut limit = 20usize;
                    let mut i = 0;
                    while i < mrest.len() {
                        match mrest[i].as_str() {
                            "--unread" => unread_only = true,
                            "--limit" => {
                                let v: usize = next_val(mrest, &mut i, "--limit")?
                                    .parse()
                                    .map_err(|_| "--limit 必须是正整数")?;
                                limit = v.clamp(1, 100);
                            }
                            "--stdin-json" => {}
                            other => return Err(format!("未知参数：{other}")),
                        }
                        i += 1;
                    }
                    Ok(AgentCommand::MailInbox { unread_only, limit })
                }
                other => Err(format!(
                    "未知 mail 子命令：{other}（支持 send|ask|reply|inbox）"
                )),
            }
        }
        "archive" => {
            let mut target = None;
            let mut unarchive = false;
            for item in rest {
                match item.as_str() {
                    "--unarchive" => unarchive = true,
                    "--stdin-json" => {}
                    other if !other.starts_with("--") && target.is_none() => {
                        target = Some(other.to_string())
                    }
                    other => return Err(format!("未知参数：{other}")),
                }
            }
            Ok(AgentCommand::Archive {
                target: target.ok_or("archive 必须指定子代理名称或 sessionId")?,
                unarchive,
            })
        }
        other => Err(format!("未知子命令：{other}，请运行 agent help")),
    }
}
