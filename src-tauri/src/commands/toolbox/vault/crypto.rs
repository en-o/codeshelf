// 本地导航与密码本（Vault）底层加密原语：Argon2id 密钥派生 + AES-256-GCM 认证加密 + zeroize 内存擦除。

use aes_gcm::{
    aead::{Aead, KeyInit, Payload},
    Aes256Gcm, Nonce,
};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use zeroize::Zeroize;

use crate::error::{AppError, AppResult};

const VERIFIER_SENTINEL: &[u8] = b"codeshelf-vault-verifier-v1";
const VERIFIER_AAD: &[u8] = b"codeshelf-vault-master";

/// 内存中的 256-bit 派生密钥；Drop 时自动清零，降低内存残留风险。
#[derive(Clone)]
pub struct VaultKey(pub [u8; 32]);

impl Drop for VaultKey {
    fn drop(&mut self) {
        self.0.zeroize();
    }
}

pub fn random_bytes<const N: usize>() -> AppResult<[u8; N]> {
    let mut buf = [0u8; N];
    getrandom::getrandom(&mut buf)
        .map_err(|e| AppError::from(format!("生成安全随机数失败: {}", e)))?;
    Ok(buf)
}

pub fn encode_b64(bytes: &[u8]) -> String {
    B64.encode(bytes)
}

pub fn decode_b64(s: &str) -> AppResult<Vec<u8>> {
    B64.decode(s.trim())
        .map_err(|e| AppError::from(format!("密文 Base64 解码失败: {}", e)))
}

/// 使用 OWASP 推荐参数（Argon2id, 19 MiB, t=2, p=1）派生 32 字节密钥。
pub fn derive_key(password: &str, salt: &[u8; 16]) -> AppResult<VaultKey> {
    let params = Params::new(19_456, 2, 1, Some(32))
        .map_err(|e| AppError::from(format!("初始化 Argon2 参数失败: {}", e)))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut out = [0u8; 32];
    argon2
        .hash_password_into(password.as_bytes(), salt, &mut out)
        .map_err(|e| AppError::from(format!("密钥派生失败: {}", e)))?;
    Ok(VaultKey(out))
}

/// 构造条目的 GCM AAD：绑定 entry_id 与版本号，防止密文在记录间被互换篡改。
pub fn entry_aad(entry_id: &str, version: i64) -> Vec<u8> {
    format!("codeshelf-vault:v{}:{}", version, entry_id).into_bytes()
}

pub fn encrypt_with_key(
    key: &VaultKey,
    plaintext: &[u8],
    aad: &[u8],
) -> AppResult<(String, String)> {
    let nonce_bytes: [u8; 12] = random_bytes()?;
    let cipher = Aes256Gcm::new_from_slice(&key.0)
        .map_err(|e| AppError::from(format!("初始化加密器失败: {}", e)))?;
    let ciphertext = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: plaintext,
                aad,
            },
        )
        .map_err(|e| AppError::from(format!("加密数据失败: {}", e)))?;
    Ok((encode_b64(&ciphertext), encode_b64(&nonce_bytes)))
}

pub fn decrypt_with_key(
    key: &VaultKey,
    ciphertext_b64: &str,
    nonce_b64: &str,
    aad: &[u8],
) -> AppResult<Vec<u8>> {
    let ciphertext = decode_b64(ciphertext_b64)?;
    let nonce_vec = decode_b64(nonce_b64)?;
    if nonce_vec.len() != 12 {
        return Err(AppError::from("加密 Nonce 长度非法".to_string()));
    }
    let cipher = Aes256Gcm::new_from_slice(&key.0)
        .map_err(|e| AppError::from(format!("初始化解密器失败: {}", e)))?;
    cipher
        .decrypt(
            Nonce::from_slice(&nonce_vec),
            Payload {
                msg: &ciphertext,
                aad,
            },
        )
        .map_err(|_| AppError::from("密码错误或数据已被篡改".to_string()))
}

/// 生成主密码校验串（`v1$<nonce_b64>$<ciphertext_b64>`）。
pub fn make_verifier(key: &VaultKey) -> AppResult<String> {
    let (ct, nonce) = encrypt_with_key(key, VERIFIER_SENTINEL, VERIFIER_AAD)?;
    Ok(format!("v1${}${}", nonce, ct))
}

/// 校验主密码派生密钥是否正确。
pub fn verify_key(key: &VaultKey, stored: &str) -> bool {
    let mut parts = stored.split('$');
    if parts.next() != Some("v1") {
        return false;
    }
    let (Some(nonce), Some(ct)) = (parts.next(), parts.next()) else {
        return false;
    };
    match decrypt_with_key(key, ct, nonce, VERIFIER_AAD) {
        Ok(plain) => plain.as_slice() == VERIFIER_SENTINEL,
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encrypt_decrypt_roundtrip_and_aad_binding() {
        let salt = random_bytes::<16>().unwrap();
        let key = derive_key("MyStr0ng!Pass", &salt).unwrap();
        let aad = entry_aad("entry-1", 1);
        let (ct, nonce) = encrypt_with_key(&key, b"pay-pin:123456", &aad).unwrap();

        let plain = decrypt_with_key(&key, &ct, &nonce, &aad).unwrap();
        assert_eq!(plain, b"pay-pin:123456");

        // 错误密码必须解密失败
        let wrong_key = derive_key("WrongPass", &salt).unwrap();
        assert!(decrypt_with_key(&wrong_key, &ct, &nonce, &aad).is_err());

        // 更换 entry_id (AAD 不匹配) 必须拒绝
        let other_aad = entry_aad("entry-2", 1);
        assert!(decrypt_with_key(&key, &ct, &nonce, &other_aad).is_err());

        // 篡改密文必须拒绝
        let mut tampered = decode_b64(&ct).unwrap();
        tampered[0] ^= 0xff;
        assert!(decrypt_with_key(&key, &encode_b64(&tampered), &nonce, &aad).is_err());
    }

    #[test]
    fn verifier_accepts_only_matching_master_password() {
        let salt = random_bytes::<16>().unwrap();
        let key = derive_key("Master#2026", &salt).unwrap();
        let verifier = make_verifier(&key).unwrap();
        assert!(verify_key(&key, &verifier));

        let bad = derive_key("Master#2025", &salt).unwrap();
        assert!(!verify_key(&bad, &verifier));
    }
}
