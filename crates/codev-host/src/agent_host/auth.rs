//! Per-device pairing. Only SHA-256 token hashes are persisted.
use super::{bridge::lock, coordinator::Host, protocol::*};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use subtle::ConstantTimeEq;

pub const DEFAULT_REMOTE_PORT: u16 = 7331;
pub const BIND_MODE_TAILSCALE: &str = "tailscale";
pub const BIND_MODE_ALL: &str = "all";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteConfig {
    #[serde(default)]
    pub auto_start: bool,
    #[serde(default = "default_remote_port")]
    pub port: u16,
    #[serde(default = "default_bind_mode")]
    pub bind_mode: String,
    #[serde(default = "default_tailscale_sso")]
    pub tailscale_sso: bool,
}

fn default_remote_port() -> u16 {
    DEFAULT_REMOTE_PORT
}

fn default_bind_mode() -> String {
    BIND_MODE_TAILSCALE.to_string()
}

fn default_tailscale_sso() -> bool {
    true
}

impl Default for RemoteConfig {
    fn default() -> Self {
        Self {
            auto_start: false,
            port: DEFAULT_REMOTE_PORT,
            bind_mode: BIND_MODE_TAILSCALE.to_string(),
            tailscale_sso: true,
        }
    }
}

impl RemoteConfig {
    pub fn normalize(mut self) -> Self {
        if self.port == 0 {
            self.port = DEFAULT_REMOTE_PORT;
        }
        if self.bind_mode != BIND_MODE_ALL {
            self.bind_mode = BIND_MODE_TAILSCALE.to_string();
        }
        self
    }
}

pub fn secret() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
pub fn hash(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}
pub fn equal(left: &str, right: &str) -> bool {
    hash(left).as_bytes().ct_eq(hash(right).as_bytes()).into()
}

pub struct PairingChallenge {
    pub nonce: String,
    pub code: String,
    pub expires: u64,
    pub attempts: u8,
}
pub struct DeviceRequest {
    pub name: String,
    pub claim_hash: String,
    pub expires: u64,
    pub decision: Option<bool>,
    pub issued: bool,
}
#[derive(Default)]
pub struct PairingState {
    pub challenge: Option<PairingChallenge>,
    pub pending: HashMap<String, DeviceRequest>,
    pub rates: HashMap<String, (u64, u16)>,
}
impl PairingState {
    pub fn limit(&mut self, peer: &str) -> Result<(), String> {
        let time = now();
        self.rates
            .retain(|_, (at, _)| time.saturating_sub(*at) < 60);
        if self.rates.len() > 512 && !self.rates.contains_key(peer) {
            return Err("配对请求过多，请稍后重试".into());
        }
        let entry = self.rates.entry(peer.into()).or_insert((time, 0));
        entry.1 += 1;
        if entry.1 > 40 {
            return Err("配对请求过于频繁".into());
        }
        Ok(())
    }
    pub fn pending_list(&self) -> Vec<Value> {
        self.pending
            .iter()
            .filter(|(_, r)| r.expires > now() && r.decision.is_none())
            .map(|(id, r)| json!({"id":id,"name":r.name,"expiresAt":r.expires}))
            .collect()
    }
}
impl Host {
    pub fn remote_config(&self) -> RemoteConfig {
        lock(&self.store)
            .preference("remoteConfig")
            .and_then(|value| serde_json::from_value::<RemoteConfig>(value).ok())
            .unwrap_or_default()
            .normalize()
    }
    pub fn save_remote_config(&self, config: &RemoteConfig) -> Result<(), String> {
        let normalized = config.clone().normalize();
        let value = serde_json::to_value(&normalized).map_err(|e| e.to_string())?;
        lock(&self.store).set_preference("remoteConfig", &value)
    }
    pub fn tailscale_sso_enabled(&self) -> bool {
        self.remote_config().tailscale_sso
    }
    pub fn issue_device_token(&self, name: &str) -> Result<(String, String), String> {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 80 {
            return Err("设备名称需在 1–80 个字符之间".into());
        }
        let token = secret();
        let device_id = new_id();
        lock(&self.store).add_device(&device_id, trimmed, &hash(&token))?;
        self.emit_devices_changed();
        Ok((device_id, token))
    }
    pub fn issue_or_rotate_tailscale_device_token(&self, name: &str) -> Result<(String, String), String> {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 80 {
            return Err("设备名称需在 1–80 个字符之间".into());
        }
        let token = secret();
        let new_device_id = new_id();
        let device_id =
            lock(&self.store).upsert_tailscale_device(&new_device_id, trimmed, &hash(&token))?;
        self.emit_devices_changed();
        Ok((device_id, token))
    }
    pub fn create_device_token(&self, name: &str) -> Result<Value, String> {
        let trimmed = name.trim();
        let (device_id, token) = self.issue_device_token(trimmed)?;
        Ok(json!({
            "deviceId": device_id,
            "name": trimmed,
            "token": token,
        }))
    }
    pub fn authenticate(&self, token: &str) -> Option<Principal> {
        if equal(token, &self.desktop_token) {
            return Some(Principal {
                id: "desktop".into(),
                desktop: true,
            });
        }
        lock(&self.store)
            .authorize_device(&hash(token))
            .map(|id| Principal { id, desktop: false })
    }
    pub fn principal_active(&self, principal: &Principal) -> bool {
        principal.desktop || lock(&self.store).device_active(&principal.id)
    }
    pub fn device_snapshot(&self) -> Result<Value, String> {
        let devices = lock(&self.store).devices()?;
        let (pending, has_active_challenge) = {
            let auth = lock(&self.auth);
            let active = auth
                .challenge
                .as_ref()
                .is_some_and(|c| c.expires > now() && c.attempts < 5);
            (auth.pending_list(), active)
        };
        let remote_read_only_devices = lock(&self.store)
            .preference("remoteReadOnlyDevices")
            .and_then(|v| serde_json::from_value::<Vec<String>>(v).ok())
            .unwrap_or_default();
        Ok(json!({
            "devices": devices,
            "pending": pending,
            "remoteReadOnlyDevices": remote_read_only_devices,
            "hasActiveChallenge": has_active_challenge,
        }))
    }
    pub fn emit_devices_changed(&self) {
        if let Ok(snapshot) = self.device_snapshot() {
            self.emit_event("host.devices.changed", snapshot);
        }
    }
    pub fn begin_pairing(&self) -> Result<Value, String> {
        let remote = self.remote_status();
        let port = remote
            .get("port")
            .and_then(Value::as_u64)
            .ok_or("请先开启手机连接")?;
        let nonce = secret();
        let code = format!("{:06}", rand::random::<u32>() % 1_000_000);
        let expires = now() + 300;
        lock(&self.auth).challenge = Some(PairingChallenge {
            nonce: nonce.clone(),
            code: code.clone(),
            expires,
            attempts: 0,
        });
        Ok(
            json!({"nonce":nonce,"code":code,"expiresAt":expires,"port":port,"addresses":remote.get("addresses")}),
        )
    }
    pub fn request_device(&self, peer: &str, params: Value) -> Result<Value, String> {
        let id = {
            let mut auth = lock(&self.auth);
            auth.limit(peer)?;
            let nonce = text(&params, "nonce");
            let code = text(&params, "code");
            let claim = text(&params, "claimSecret");
            let name = text(&params, "deviceName").trim().to_string();
            if !(32..=256).contains(&claim.len()) || name.is_empty() || name.chars().count() > 80 {
                return Err("设备信息无效".into());
            }
            let challenge = auth
                .challenge
                .as_mut()
                .ok_or("配对已失效，请在桌面重新生成")?;
            if challenge.expires < now() || challenge.attempts >= 5 {
                return Err("配对已过期或尝试次数过多".into());
            }
            let nonce_ok = nonce.is_empty() || equal(&nonce, &challenge.nonce);
            if !nonce_ok || !equal(&code, &challenge.code) {
                challenge.attempts += 1;
                return Err("配对码无效".into());
            }
            auth.pending.retain(|_, r| r.expires > now());
            if auth.pending.len() >= 32 {
                return Err("待处理设备过多".into());
            }
            let id = new_id();
            auth.pending.insert(
                id.clone(),
                DeviceRequest {
                    name,
                    claim_hash: hash(&claim),
                    expires: now() + 300,
                    decision: None,
                    issued: false,
                },
            );
            auth.challenge = None;
            id
        };
        self.emit_devices_changed();
        Ok(json!({"requestId":id,"status":"pending"}))
    }
    pub fn decide_device(&self, id: &str, approve: bool) -> Result<Value, String> {
        {
            let mut auth = lock(&self.auth);
            let device = auth.pending.get_mut(id).ok_or("设备请求不存在")?;
            if device.expires < now() || device.decision.is_some() {
                return Err("设备请求已处理或已过期".into());
            }
            device.decision = Some(approve);
        }
        self.emit_devices_changed();
        Ok(json!({"status":if approve{"approved"}else{"denied"}}))
    }
    pub fn claim_device(&self, peer: &str, params: Value) -> Result<Value, String> {
        let issued = {
            let mut auth = lock(&self.auth);
            auth.limit(peer)?;
            let id = text(&params, "requestId");
            let claim = text(&params, "claimSecret");
            let device = auth.pending.get_mut(&id).ok_or("设备请求不存在")?;
            if device.expires < now()
                || device.issued
                || !bool::from(hash(&claim).as_bytes().ct_eq(device.claim_hash.as_bytes()))
            {
                return Err("配对请求已过期".into());
            }
            match device.decision {
                None => None,
                Some(false) => return Err("桌面已拒绝此设备".into()),
                Some(true) => {
                    let token = secret();
                    let device_id = new_id();
                    lock(&self.store).add_device(&device_id, &device.name, &hash(&token))?;
                    device.issued = true;
                    Some((device_id, token))
                }
            }
        };
        match issued {
            None => Ok(json!({"status":"pending"})),
            Some((device_id, token)) => {
                self.emit_devices_changed();
                Ok(json!({"status":"approved","deviceId":device_id,"token":token}))
            }
        }
    }
}
