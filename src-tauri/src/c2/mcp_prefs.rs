//! MCP 配置可能在环境变量、命令或 URL 里带凭据。
//! 整份列表加密存入 mcp.json，密钥留在系统凭据库，两种运行模式共用。
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN},
    rand::{SecureRandom, SystemRandom},
};
use serde_json::{json, Value};
use std::{fs, path::Path, sync::Mutex};
use zeroize::Zeroizing;

const AAD: &[u8] = b"C2 Desktop mcp.json v1";
const CRYPTO_ERROR: &str = "MCP 设置加密失败";
const VAULT_ERROR: &str = "无法访问 MCP 的系统凭据，请检查系统钥匙串或凭据管理器";
const BAD_FILE: &str = "MCP 设置文件无法读取，请检查 mcp.json";

fn key(create: bool) -> Result<LessSafeKey, String> {
    let cred =
        super::identity::entry("com.c2desktop.app.mcp", "settings-key").map_err(|_| VAULT_ERROR)?;
    let secret = match cred.get_secret() {
        Ok(secret) => Zeroizing::new(secret),
        Err(keyring::Error::NoEntry) if create => {
            let mut secret = Zeroizing::new(vec![0; AES_256_GCM.key_len()]);
            SystemRandom::new()
                .fill(&mut secret)
                .map_err(|_| CRYPTO_ERROR)?;
            cred.set_secret(&secret).map_err(|_| VAULT_ERROR)?;
            secret
        }
        Err(_) => return Err(VAULT_ERROR.into()),
    };
    Ok(LessSafeKey::new(
        UnboundKey::new(&AES_256_GCM, &secret).map_err(|_| VAULT_ERROR)?,
    ))
}

fn store(path: &Path, prefs: &Value, key: &LessSafeKey) -> Result<(), String> {
    let mut nonce = [0; NONCE_LEN];
    SystemRandom::new()
        .fill(&mut nonce)
        .map_err(|_| CRYPTO_ERROR)?;
    let mut data = serde_json::to_vec(prefs).map_err(|_| CRYPTO_ERROR)?;
    let sealed = key.seal_in_place_append_tag(
        Nonce::assume_unique_for_key(nonce),
        Aad::from(AAD),
        &mut data,
    );
    if sealed.is_err() {
        use zeroize::Zeroize;
        data.zeroize();
        return Err(CRYPTO_ERROR.into());
    }
    let encoded = STANDARD.encode([nonce.as_slice(), &data].concat());
    super::settings::store(path, &json!({ "sealedV1": encoded }))
}

fn open(encoded: &str, key: &LessSafeKey) -> Result<Value, String> {
    let mut data = Zeroizing::new(STANDARD.decode(encoded).map_err(|_| BAD_FILE)?);
    let (nonce, sealed) = data.split_at_mut_checked(NONCE_LEN).ok_or(BAD_FILE)?;
    let nonce = Nonce::try_assume_unique_for_key(nonce).map_err(|_| BAD_FILE)?;
    let clear = key
        .open_in_place(nonce, Aad::from(AAD), sealed)
        .map_err(|_| BAD_FILE)?;
    serde_json::from_slice(clear).map_err(|_| BAD_FILE.into())
}

fn apply(path: &Path, next: Option<Value>) -> Result<Option<Value>, String> {
    // 先读旧文件。缺钥匙或文件损坏时保留原件，避免保存操作覆盖它。
    let old: Option<Value> = match fs::read(path) {
        Ok(data) => Some(serde_json::from_slice(&Zeroizing::new(data)).map_err(|_| BAD_FILE)?),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(BAD_FILE.into()),
    };
    let Some(prefs) = old else {
        if let Some(next) = &next {
            store(path, next, &key(true)?)?;
        }
        return Ok(next);
    };
    if let Some(encoded) = prefs.get("sealedV1") {
        let key = key(false)?;
        let clear = open(encoded.as_str().ok_or(BAD_FILE)?, &key)?;
        if let Some(next) = next {
            store(path, &next, &key)?;
            return Ok(Some(next));
        }
        return Ok(Some(clear));
    }
    // 旧版明文文件在第一次读取时迁移，只有加密写入成功才替换。
    let prefs = next.unwrap_or(prefs);
    store(path, &prefs, &key(true)?)?;
    Ok(Some(prefs))
}

#[tauri::command]
pub async fn mcp_prefs(next: Option<Value>) -> Result<Option<Value>, String> {
    static LOCK: Mutex<()> = Mutex::new(());
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().map_err(|_| "MCP 设置暂时无法打开")?;
        apply(&crate::native::data_dir().join("mcp.json"), next)
    })
    .await
    .map_err(|_| "MCP 设置暂时无法打开")?
}
