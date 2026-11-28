import assert from 'node:assert/strict'
import test from 'node:test'
import { createBundlePayload, newKey, open, seal } from '../lib/vault.mjs'

const sample = {
  account: 'a',
  label: 'Lovart A',
  accessToken: 'access-token-value',
  refreshToken: 'refresh-token-value',
  expiresAt: '1795848496340',
}

test('a bundle round-trips with the same key', () => {
  const key = newKey()
  const sealed = seal(createBundlePayload(sample), key)
  const payload = open(sealed, key)
  assert.equal(payload.account, 'a')
  assert.equal(payload.label, 'Lovart A')
  assert.equal(payload.accessToken, 'access-token-value')
  assert.equal(payload.refreshToken, 'refresh-token-value')
  assert.equal(payload.expiresAt, '1795848496340')
})

test('the sealed bundle never contains the plaintext token', () => {
  const key = newKey()
  const sealed = seal(createBundlePayload(sample), key)
  assert.equal(sealed.includes('access-token-value'), false)
  assert.equal(sealed.includes('refresh-token-value'), false)
  assert.equal(sealed.includes(key), false)
  assert.match(sealed, /"cipher": "aes-256-gcm"/)
})

test('a wrong key fails with a clear message', () => {
  const sealed = seal(createBundlePayload(sample), newKey())
  assert.throws(() => open(sealed, newKey()), /wrong key or corrupted bundle/)
})

test('tampered ciphertext is rejected', () => {
  const key = newKey()
  const doc = JSON.parse(seal(createBundlePayload(sample), key))
  const bytes = Buffer.from(doc.data, 'base64url')
  bytes[0] ^= 0xff
  doc.data = bytes.toString('base64url')
  assert.throws(() => open(JSON.stringify(doc), key), /wrong key or corrupted bundle/)
})

test('foreign JSON is rejected before decryption', () => {
  assert.throws(() => open('{"format":"something-else"}', newKey()), /not a Lovart credential bundle/)
  assert.throws(() => open('not json', newKey()), /not valid JSON/)
})

test('payload requires an account and an access token', () => {
  assert.throws(() => createBundlePayload({ accessToken: 'x' }), /account is required/)
  assert.throws(() => createBundlePayload({ account: 'a' }), /accessToken is required/)
})
