// Encrypted credential handoff for the Lovart MCP plugin.
//
// A bundle carries one account's access/refresh token so the same Lovart login can
// be moved to another DSH machine. Two files are written: the encrypted bundle and
// a separate one-time key file. Neither tool ever prints a token or the key.
//
// Format: AES-256-GCM with a scrypt-derived key; the payload is JSON.
// All fields are strings so the file stays diff-friendly and easy to inspect.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'

const FORMAT = 'dsh-lovart-credential'
const VERSION = 1
const SALT_BYTES = 16
const IV_BYTES = 12
const KEY_BYTES = 32

export const BUNDLE_VERSION = VERSION

export function createBundlePayload({ account, label, accessToken, refreshToken, expiresAt }) {
  if (!account) throw new Error('account is required')
  if (!accessToken) throw new Error('accessToken is required')
  return JSON.stringify({
    format: FORMAT,
    version: VERSION,
    account,
    label: label ?? account,
    accessToken,
    refreshToken: refreshToken ?? '',
    expiresAt: expiresAt ?? '',
    issuedAt: new Date().toISOString(),
  })
}

export function seal(payloadText, key) {
  const salt = randomBytes(SALT_BYTES)
  const iv = randomBytes(IV_BYTES)
  const derived = scryptSync(key, salt, KEY_BYTES)
  const cipher = createCipheriv('aes-256-gcm', derived, iv)
  const ciphertext = Buffer.concat([cipher.update(payloadText, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return JSON.stringify({
    format: FORMAT,
    version: VERSION,
    cipher: 'aes-256-gcm',
    kdf: 'scrypt',
    salt: salt.toString('base64url'),
    iv: iv.toString('base64url'),
    tag: tag.toString('base64url'),
    data: ciphertext.toString('base64url'),
  }, null, 2)
}

export function open(bundleText, key) {
  let doc
  try {
    doc = JSON.parse(bundleText)
  } catch {
    throw new Error('bundle is not valid JSON')
  }
  if (doc?.format !== FORMAT) throw new Error('not a Lovart credential bundle')
  if (doc.version !== VERSION) throw new Error(`unsupported bundle version ${String(doc.version)}`)
  let salt, iv, tag, data
  try {
    salt = Buffer.from(String(doc.salt), 'base64url')
    iv = Buffer.from(String(doc.iv), 'base64url')
    tag = Buffer.from(String(doc.tag), 'base64url')
    data = Buffer.from(String(doc.data), 'base64url')
  } catch {
    throw new Error('bundle fields are not valid base64url')
  }
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || tag.length !== 16) {
    throw new Error('bundle header is malformed')
  }
  const derived = scryptSync(key, salt, KEY_BYTES)
  let plaintext
  try {
    const decipher = createDecipheriv('aes-256-gcm', derived, iv)
    decipher.setAuthTag(tag)
    plaintext = Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    throw new Error('wrong key or corrupted bundle')
  }
  let payload
  try {
    payload = JSON.parse(plaintext)
  } catch {
    throw new Error('decrypted payload is not valid JSON')
  }
  if (payload?.format !== FORMAT || payload?.version !== VERSION) {
    throw new Error('decrypted payload is not a Lovart credential')
  }
  if (!payload.account || !payload.accessToken) throw new Error('decrypted payload is missing fields')
  return payload
}

export function newKey() {
  return randomBytes(KEY_BYTES).toString('base64url')
}
