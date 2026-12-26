import fs from 'node:fs'
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { toHex, utf8 } from '../shared/bytes.ts'
import type { Bytes } from '../shared/bytes.ts'
import { signatureLine } from '../shared/format.ts'

const rawPublicKey = (key: KeyObject): Bytes => new Uint8Array(Buffer.from(key.export({ format: 'jwk' }).x!, 'base64url'))

/** Writes a new private key and returns the public key as hex. */
export function keygen(file: string): string {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  fs.writeFileSync(file, privateKey.export({ type: 'pkcs8', format: 'pem' }), { flag: 'wx', mode: 0o600 })
  return toHex(rawPublicKey(publicKey))
}

export interface Signer {
  publicKey: string
  sign(line: string): string
}

export function loadSigner(file: string): Signer {
  const key = createPrivateKey(fs.readFileSync(file))
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('the key is not an ed25519 key')
  const publicKey = rawPublicKey(createPublicKey(key))
  return { publicKey: toHex(publicKey), sign: (line) => signatureLine(publicKey, new Uint8Array(sign(null, utf8(line), key))) }
}
