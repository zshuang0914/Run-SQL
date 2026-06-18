import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

export function encryptSecret(value, { secret, env = process.env } = {}) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", credentialEncryptionKey({ secret, env }), iv);
  const encrypted = Buffer.concat([cipher.update(String(value), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), encrypted.toString("base64url")].join(":");
}

export function decryptSecret(value, { secret, env = process.env } = {}) {
  const [version, iv, tag, encrypted] = String(value ?? "").split(":");
  if (version !== "v1" || !iv || !tag || !encrypted) return "";
  const decipher = createDecipheriv(
    "aes-256-gcm",
    credentialEncryptionKey({ secret, env }),
    Buffer.from(iv, "base64url")
  );
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}

export function credentialEncryptionKey({ secret, env = process.env } = {}) {
  return createHash("sha256").update(resolveCredentialSecret({ secret, env })).digest();
}

export function resolveCredentialSecret({ secret, env = process.env } = {}) {
  return (
    stringOrEmpty(secret) ||
    stringOrEmpty(env.RUNSQL_CREDENTIAL_SECRET) ||
    stringOrEmpty(env.RUNSQL_CONTROL_PLANE_SECRET) ||
    stringOrEmpty(env.RUNSQL_MYSQL_PASSWORD) ||
    stringOrEmpty(env.STARROCKS_PASSWORD) ||
    "run-sql-local-development-secret"
  );
}

function stringOrEmpty(value) {
  return String(value ?? "").trim();
}
