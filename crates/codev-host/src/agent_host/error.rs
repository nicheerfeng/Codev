//! Structured host RPC error model with stable machine-readable codes.

use serde::{Deserialize, Serialize};
use thiserror::Error;
use ts_rs::TS;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum HostErrorCode {
    InvalidParam,
    AuthDenied,
    NotFound,
    WorkspaceBoundary,
    ReadOnly,
    SessionBusy,
    RuntimeUnavailable,
    RateLimited,
    Unsupported,
    Conflict,
    Internal,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(rename_all = "camelCase")]
pub struct HostErrorPayload {
    pub code: HostErrorCode,
    pub message: String,
    pub retryable: bool,
}

#[derive(Clone, Debug, Error)]
pub enum HostError {
    #[error("{0}")]
    InvalidParam(String),
    #[error("{0}")]
    AuthDenied(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    WorkspaceBoundary(String),
    #[error("{0}")]
    ReadOnly(String),
    #[error("{0}")]
    SessionBusy(String),
    #[error("{0}")]
    RuntimeUnavailable(String),
    #[error("{0}")]
    RateLimited(String),
    #[error("{0}")]
    Unsupported(String),
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    Internal(String),
}

impl HostError {
    pub fn code(&self) -> HostErrorCode {
        match self {
            Self::InvalidParam(_) => HostErrorCode::InvalidParam,
            Self::AuthDenied(_) => HostErrorCode::AuthDenied,
            Self::NotFound(_) => HostErrorCode::NotFound,
            Self::WorkspaceBoundary(_) => HostErrorCode::WorkspaceBoundary,
            Self::ReadOnly(_) => HostErrorCode::ReadOnly,
            Self::SessionBusy(_) => HostErrorCode::SessionBusy,
            Self::RuntimeUnavailable(_) => HostErrorCode::RuntimeUnavailable,
            Self::RateLimited(_) => HostErrorCode::RateLimited,
            Self::Unsupported(_) => HostErrorCode::Unsupported,
            Self::Conflict(_) => HostErrorCode::Conflict,
            Self::Internal(_) => HostErrorCode::Internal,
        }
    }

    pub fn retryable(&self) -> bool {
        matches!(
            self,
            Self::SessionBusy(_)
                | Self::RuntimeUnavailable(_)
                | Self::RateLimited(_)
                | Self::Conflict(_)
        )
    }

    pub fn to_wire(&self) -> HostErrorPayload {
        HostErrorPayload {
            code: self.code(),
            message: self.to_string(),
            retryable: self.retryable(),
        }
    }

    pub fn classify(message: impl Into<String>) -> Self {
        let msg = message.into();
        if msg.contains("并发请求过多") || msg.contains("频率") {
            Self::RateLimited(msg)
        } else if msg.contains("只读") {
            Self::ReadOnly(msg)
        } else if msg.contains("超出绑定工作区") || msg.contains("路径安全") {
            Self::WorkspaceBoundary(msg)
        } else if msg.contains("正在运行") || msg.contains("请先关闭") || msg.contains("队列已满") {
            Self::SessionBusy(msg)
        } else if msg.contains("桌面端")
            || msg.contains("未授权")
            || msg.contains("权限")
            || msg.contains("认证")
            || msg.contains("凭证")
        {
            Self::AuthDenied(msg)
        } else if msg.contains("不存在") || msg.contains("未找到") || msg.contains("已删除") {
            Self::NotFound(msg)
        } else if msg.contains("未连接")
            || msg.contains("尚未初始化")
            || msg.contains("已断开")
            || msg.contains("超时")
            || msg.contains("已停止")
        {
            Self::RuntimeUnavailable(msg)
        } else if msg.contains("不支持") || msg.contains("已禁用") {
            Self::Unsupported(msg)
        } else if msg.contains("已变化") || msg.contains("并发") || msg.contains("冲突") {
            Self::Conflict(msg)
        } else if msg.contains("缺少") || msg.contains("无效") || msg.contains("请先选择") {
            Self::InvalidParam(msg)
        } else {
            Self::Internal(msg)
        }
    }
}

impl From<String> for HostError {
    fn from(value: String) -> Self {
        Self::classify(value)
    }
}

impl From<&str> for HostError {
    fn from(value: &str) -> Self {
        Self::classify(value.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_domain_errors_and_serializes_wire_payload() {
        let busy = HostError::classify("会话正在运行，请加入队列或先停止").to_wire();
        assert_eq!(busy.code, HostErrorCode::SessionBusy);
        assert!(busy.retryable);

        let boundary = HostError::classify("目标路径超出绑定工作区").to_wire();
        assert_eq!(boundary.code, HostErrorCode::WorkspaceBoundary);
        assert!(!boundary.retryable);

        let json = serde_json::to_value(&busy).unwrap();
        assert_eq!(json["code"], "SESSION_BUSY");
        assert_eq!(json["retryable"], true);
    }
}
