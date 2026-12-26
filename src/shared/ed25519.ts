import { concat, fromHex, toHex } from './bytes.ts'
import type { Bytes } from './bytes.ts'

// Signature check for browsers without Ed25519 in WebCrypto. Public data only, so nothing here is constant time.
const Q = 2n ** 255n - 19n
const ORDER = 2n ** 252n + 27742317777372353535851937790883648493n
const mod = (n: bigint) => ((n % Q) + Q) % Q

function power(base: bigint, exponent: bigint): bigint {
  let result = 1n
  for (base = mod(base); exponent > 0n; exponent >>= 1n) {
    if (exponent & 1n) result = (result * base) % Q
    base = (base * base) % Q
  }
  return result
}
const inverse = (n: bigint) => power(n, Q - 2n)
const D = mod(-121665n * inverse(121666n))
const SQRT_M1 = power(2n, (Q - 1n) / 4n)

/** Extended coordinates [X, Y, Z, T] with x = X/Z, y = Y/Z, T = XY/Z. */
type Point = readonly [bigint, bigint, bigint, bigint]
const ZERO: Point = [0n, 1n, 1n, 0n]

function add([x1, y1, z1, t1]: Point, [x2, y2, z2, t2]: Point): Point {
  const a = (y1 - x1) * (y2 - x2)
  const b = (y1 + x1) * (y2 + x2)
  const c = ((2n * t1 * t2) % Q) * D
  const d = 2n * z1 * z2
  const [e, f, g, h] = [mod(b - a), mod(d - c), mod(d + c), mod(b + a)]
  return [mod(e * f), mod(g * h), mod(f * g), mod(e * h)]
}

function multiply(point: Point, scalar: bigint): Point {
  let result = ZERO
  for (; scalar > 0n; scalar >>= 1n) {
    if (scalar & 1n) result = add(result, point)
    point = add(point, point)
  }
  return result
}

const littleEndian = (bytes: Uint8Array) => BigInt('0x' + toHex(bytes.slice().reverse()))

function decode(bytes: Uint8Array): Point | null {
  const encoded = littleEndian(bytes)
  const y = encoded & (2n ** 255n - 1n)
  if (y >= Q) return null
  const [u, v] = [mod(y * y - 1n), mod(D * y * y + 1n)]
  let x = mod(u * v ** 3n * power(u * v ** 7n, (Q - 5n) / 8n))
  if (mod(v * x * x) !== u) x = mod(x * SQRT_M1)
  if (mod(v * x * x) !== u) return null
  const odd = encoded >> 255n
  if (x === 0n && odd) return null
  if ((x & 1n) !== odd) x = Q - x
  return [x, y, 1n, mod(x * y)]
}

function encode([x, y, z]: Point): string {
  const i = inverse(z)
  const n = mod(y * i) | ((mod(x * i) & 1n) << 255n)
  return toHex(fromHex(n.toString(16).padStart(64, '0')).reverse())
}

/** Points of order 1, 2, 4 or 8, for which signatures can be made without a private key. */
const isSmall = (point: Point): boolean => encode(multiply(point, 8n)) === encode(ZERO)

/** A key or R for which verification proves nothing; platforms differ in whether they refuse these. */
function isWeak(bytes: Uint8Array): boolean {
  const point = decode(bytes)
  return !point || isSmall(point)
}

const BASE = decode(fromHex('58' + '66'.repeat(31)))

export async function verifyEd25519Slow(publicKey: Bytes, signature: Bytes, message: Bytes): Promise<boolean> {
  if (publicKey.length !== 32 || signature.length !== 64) return false
  const r = signature.slice(0, 32)
  const s = littleEndian(signature.slice(32))
  const a = decode(publicKey)
  if (!a || !BASE || s >= ORDER || isWeak(publicKey) || isWeak(r)) return false
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', concat([r, publicKey, message])))
  const k = littleEndian(digest) % ORDER
  const minusA: Point = [mod(-a[0]), a[1], a[2], mod(-a[3])]
  return encode(add(multiply(BASE, s), multiply(minusA, k))) === toHex(r)
}

export async function verifyEd25519(publicKey: Bytes, signature: Bytes, message: Bytes): Promise<boolean> {
  if (publicKey.length !== 32 || signature.length !== 64) return false
  let key: CryptoKey
  try {
    key = await crypto.subtle.importKey('raw', publicKey, 'Ed25519', false, ['verify'])
  } catch {
    return verifyEd25519Slow(publicKey, signature, message)
  }
  return !isWeak(publicKey) && !isWeak(signature.slice(0, 32)) && crypto.subtle.verify('Ed25519', key, signature, message)
}
