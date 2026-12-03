//! Account mapping from c2ly-core 0.1.47 identity.rs (Apache-2.0).
//! The OS entry is opened only for reading. The supervisor gets the preflighted
//! identity on every reconnect, even if the OS entry subsequently disappears.
use base64::{engine::general_purpose::STANDARD, Engine};
use c2ly_protocol::crypto::DeviceKey;
use keyring::credential::{Credential, CredentialApi, CredentialBuilderApi};
use std::{any::Any, sync::Arc};
use zeroize::Zeroizing;

const SERVICE: &str = "com.c2ly.cloud";

pub(super) struct Identity {
    account: String,
    encoded: Arc<Zeroizing<String>>,
    pub device_id: String,
}

fn account(profile: Option<&str>) -> Result<String, &'static str> {
    let profile = profile.ok_or("没有选定连接的 profile")?;
    let suffix: String = profile
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(64)
        .collect();
    Ok(if suffix.is_empty() {
        "device-key".into()
    } else {
        format!("device-key-{suffix}")
    })
}

fn read_error(err: keyring::Error) -> &'static str {
    match err {
        keyring::Error::NoEntry => "系统凭据库中没有此设备身份（NoEntry）",
        #[cfg(target_os = "macos")]
        keyring::Error::PlatformFailure(ref e)
            if e.downcast_ref::<security_framework::base::Error>()
                .is_some_and(|e| matches!(e.code(), -128 | -25293)) =>
        {
            "用户拒绝了钥匙串访问，请重试"
        }
        #[cfg(windows)]
        keyring::Error::PlatformFailure(ref e)
            if e.downcast_ref::<keyring::windows::Error>()
                .is_some_and(|e| matches!(e.0, 5 | 1223)) =>
        {
            "用户拒绝了凭据访问，请重试"
        }
        keyring::Error::BadEncoding(_) => "设备身份编码损坏",
        _ => "系统凭据库读取失败，请检查访问权限",
    }
}

pub(super) fn check_backend() -> Result<(), &'static str> {
    if std::env::var_os("C2LY_KEY_FILE").is_some_and(|v| !v.is_empty()) {
        return Err("内置核心需要系统凭据库，请取消 C2LY_KEY_FILE 后重启");
    }
    Ok(())
}

impl Identity {
    pub fn read(profile: Option<&str>) -> Result<Self, &'static str> {
        check_backend()?;
        let account = account(profile)?;
        // Bypass the process-local read-only adapter used by the running core.
        let cred = keyring::default::default_credential_builder()
            .build(None, SERVICE, &account)
            .map_err(read_error)?;
        let encoded = Zeroizing::new(cred.get_password().map_err(read_error)?);
        Self::decode(account, encoded)
    }

    pub(super) fn decode(
        account: String,
        encoded: Zeroizing<String>,
    ) -> Result<Self, &'static str> {
        let bytes = Zeroizing::new(
            STANDARD
                .decode(encoded.trim())
                .map_err(|_| "设备身份编码损坏")?,
        );
        let seed: &[u8; 32] = bytes
            .as_slice()
            .try_into()
            .map_err(|_| "设备身份长度错误")?;
        Ok(Self {
            device_id: DeviceKey::from_seed(seed).device_id(),
            encoded: Arc::new(encoded),
            account,
        })
    }

    pub fn install(self) {
        keyring::set_default_credential_builder(Box::new(self));
    }
}

fn readonly() -> keyring::Error {
    keyring::Error::NoStorageAccess("read-only device identity".into())
}
struct MemoryEntry(Arc<Zeroizing<String>>);
impl CredentialApi for MemoryEntry {
    fn get_secret(&self) -> keyring::Result<Vec<u8>> {
        Ok(self.0.as_bytes().to_vec())
    }
    fn set_secret(&self, _: &[u8]) -> keyring::Result<()> {
        Err(readonly())
    }
    fn delete_credential(&self) -> keyring::Result<()> {
        Err(readonly())
    }
    fn as_any(&self) -> &dyn Any {
        self
    }
}
impl CredentialBuilderApi for Identity {
    fn build(
        &self,
        target: Option<&str>,
        service: &str,
        user: &str,
    ) -> keyring::Result<Box<Credential>> {
        if target.is_some() || service != SERVICE || user != self.account {
            return Err(readonly());
        }
        Ok(Box::new(MemoryEntry(self.encoded.clone())))
    }
    fn as_any(&self) -> &dyn Any {
        self
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(target_os = "macos")]
    #[test]
    fn cancelled_keychain_read_is_distinct_from_missing_identity() {
        for code in [-128, -25293] {
            let error =
                keyring::macos::decode_error(security_framework::base::Error::from_code(code));
            assert_eq!(read_error(error), "用户拒绝了钥匙串访问，请重试");
        }
        let missing =
            keyring::macos::decode_error(security_framework::base::Error::from_code(-25300));
        assert_eq!(read_error(missing), "系统凭据库中没有此设备身份（NoEntry）");
    }

    #[test]
    fn selected_profile_and_read_only_store() {
        assert!(account(None).is_err());
        assert_eq!(account(Some("")).unwrap(), "device-key");
        assert_eq!(account(Some("p1/../x")).unwrap(), "device-key-p1x");
        let seed = [7; 32];
        let id =
            Identity::decode("device-key".into(), Zeroizing::new(STANDARD.encode(seed))).unwrap();
        assert_eq!(id.device_id, DeviceKey::from_seed(&seed).device_id());
        let entry = id.build(None, SERVICE, "device-key").unwrap();
        assert!(entry.set_password("other").is_err());
        assert!(entry.delete_credential().is_err());
        assert!(id.build(None, SERVICE, "device-key-other").is_err());
        assert!(Identity::decode("device-key".into(), Zeroizing::new("invalid".into())).is_err());
    }
}
