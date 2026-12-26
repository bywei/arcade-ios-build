import Foundation
import CryptoKit

/// ACMF1 清单签名校验，与 Android 的 `ManifestSignature` + `SignedMetadata` 等价。
///
/// 封装格式是九行 LF 结尾 ASCII：`ACMF1 / ES256 / scope / kid / revision / generatedAt / bytes / sha256 / 签名`，
/// 前八行被 ECDSA P-256 + SHA-256 签名（DER 编码后 Base64）。公钥只内置公钥，私钥在发布侧离线保管。
enum ManifestVerifier {
    /// kid -> P-256 SPKI 公钥（Base64）。取值与 `source/manifest-public-keys.json` 一致。
    static let keys: [String: String] = [
        "metadata-2026": "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAESYtAvLHBlVl4glYX3+Lmll1ekRjpQvn+Ra96gUByD07oy9Bk+LbJvA1jO33UxKoptdY/WRbrU9+GRO+lI+xYFA=="
    ]

    struct Signed {
        let scope: String
        let kid: String
        let revision: Int64
        let bytes: Int
        let sha256: String
    }

    /// 校验签名信封并核对正文；返回可信元信息。
    static func verify(envelope: Data, scope: String, body: Data) throws -> Signed {
        guard envelope.count <= 4096 else {
            throw ArcadeError("INVALID_ARGUMENT", "清单签名过大")
        }
        guard let text = String(data: envelope, encoding: .ascii),
              Data(text.utf8).count == envelope.count else {
            throw ArcadeError("INVALID_ARGUMENT", "清单签名编码无效")
        }
        // 末行是空串，所以 split 后应有 10 段（第 10 段为空）。
        let fields = text.components(separatedBy: "\n")
        guard fields.count == 10, fields[9].isEmpty else {
            throw ArcadeError("INVALID_ARGUMENT", "清单签名格式无效")
        }
        guard fields[0] == "ACMF1", fields[1] == "ES256", fields[2] == scope,
              scope == "remote-catalog" || scope == "cheat-index" else {
            throw ArcadeError("INVALID_ARGUMENT", "清单签名格式或用途无效")
        }
        let kid = fields[3]
        guard matches(kid, "^[A-Za-z0-9_-]{1,64}$"),
              matches(fields[4], "^[1-9][0-9]{0,15}$"),
              matches(fields[5], "^[1-9][0-9]{0,12}$"),
              matches(fields[6], "^[1-9][0-9]{0,9}$"),
              matches(fields[7], "^[a-f0-9]{64}$"),
              matches(fields[8], "^[A-Za-z0-9+/]{80,104}={0,2}$"),
              let revision = Int64(fields[4]),
              let bytes = Int(fields[6]) else {
            throw ArcadeError("INVALID_ARGUMENT", "清单签名格式或用途无效")
        }
        guard let encoded = keys[kid] else {
            throw ArcadeError("INVALID_ARGUMENT", "清单签名公钥未知")
        }
        let signatureBase64 = fields[8]
        guard let publicData = Data(base64Encoded: encoded),
              let signatureData = Data(base64Encoded: signatureBase64),
              signatureData.base64EncodedString() == signatureBase64 else {
            throw ArcadeError("INVALID_ARGUMENT", "清单签名编码无效")
        }
        let publicKey: P256.Signing.PublicKey
        let signature: P256.Signing.ECDSASignature
        do {
            publicKey = try P256.Signing.PublicKey(derRepresentation: publicData)
            signature = try P256.Signing.ECDSASignature(derRepresentation: signatureData)
        } catch {
            throw ArcadeError("INVALID_ARGUMENT", "清单公钥必须是 P-256")
        }
        // 被签名的正是签名值之前的全部字节（含分隔换行）。
        guard let signedRange = text.range(of: signatureBase64, options: .backwards) else {
            throw ArcadeError("INVALID_ARGUMENT", "清单签名格式无效")
        }
        let signedText = String(text[text.startIndex..<signedRange.lowerBound])
        guard publicKey.isValidSignature(signature, for: Data(signedText.utf8)) else {
            throw ArcadeError("INVALID_ARGUMENT", "清单签名不匹配")
        }
        guard body.count == bytes else {
            throw ArcadeError("INVALID_ARGUMENT", "清单大小不匹配")
        }
        let digest = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
        guard digest == fields[7] else {
            throw ArcadeError("INVALID_ARGUMENT", "清单摘要不匹配")
        }
        return Signed(scope: scope, kid: kid, revision: revision, bytes: bytes, sha256: fields[7])
    }

    /// 版本防回退：新清单的 revision 不得小于已接受值；同一 revision 必须同摘要。
    static func checkFreshness(_ signed: Signed) throws {
        let saved = accepted(scope: signed.scope)
        let oldRevision = (saved["revision"] as? NSNumber)?.int64Value ?? 0
        let oldSha = saved["sha256"] as? String ?? ""
        guard signed.revision > oldRevision || (signed.revision == oldRevision && signed.sha256 == oldSha) else {
            throw ArcadeError("INVALID_ARGUMENT", "清单版本回退或冲突")
        }
    }

    static func accept(_ signed: Signed) {
        let state: [String: Any] = ["revision": signed.revision, "sha256": signed.sha256]
        guard let data = try? JSONSerialization.data(withJSONObject: state) else { return }
        try? data.write(to: stateURL(signed.scope), options: .atomic)
    }

    private static func accepted(scope: String) -> [String: Any] {
        guard let data = try? Data(contentsOf: stateURL(scope)),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return [:]
        }
        return object
    }

    private static func stateURL(_ scope: String) -> URL {
        Paths.supportRoot.appendingPathComponent("signed-\(scope).json")
    }

    private static func matches(_ value: String, _ pattern: String) -> Bool {
        value.range(of: pattern, options: .regularExpression) != nil
    }
}
