/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export const GZIP_MAGIC_BYTE_0 = 0x1f;
export const GZIP_MAGIC_BYTE_1 = 0x8b;
export const DEFAULT_MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024; // 64 MB guard

export interface BackupCompressionStats {
  encoding: 'gzip' | 'utf8';
  prettyRawBytes: number;
  rawBytes: number;
  compressedBytes: number;
  savedBytes: number;
  savedVsPrettyBytes: number;
  compressionRatioPercent: number;
  savedVsPrettyPercent: number;
  compressedSha256: string;
  rawSha256: string;
  verified: boolean;
}

export interface CompressedBackupPayload {
  encoding: 'gzip' | 'utf8';
  base64?: string;
  utf8?: string;
  bytes: Uint8Array;
  stats: BackupCompressionStats;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: false });

export function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length >= 2 && bytes[0] === GZIP_MAGIC_BYTE_0 && bytes[1] === GZIP_MAGIC_BYTE_1;
}

export function isGzipFileName(name: string): boolean {
  return /\.gz$/i.test(name.trim());
}

export function isGzipStreamSupported(): boolean {
  return typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';
}

export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function base64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(cleaned, 'base64'));
  }
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

async function computeBytesSha256Hex(bytes: Uint8Array): Promise<string> {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi?.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await cryptoApi.subtle.digest('SHA-256', copy);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback for environments without WebCrypto
  const nodeCrypto = await import('node:crypto');
  return nodeCrypto.createHash('sha256').update(bytes).digest('hex');
}

async function runTransformStream(
  input: Uint8Array,
  transform: TransformStream<Uint8Array, Uint8Array>,
  maxOutputBytes?: number,
): Promise<Uint8Array> {
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const writer = transform.writable.getWriter();
  const reader = transform.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  const readPromise = (async () => {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (maxOutputBytes && total > maxOutputBytes) {
          await reader.cancel().catch(() => undefined);
          throw new Error('decompressed_size_exceeded');
        }
        chunks.push(value);
      }
    }
  })();

  await writer.write(copy);
  await writer.close();
  await readPromise;

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (!isGzipStreamSupported()) {
    throw new Error('gzip_unsupported');
  }
  return runTransformStream(bytes, new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>);
}

export async function gunzipBytes(
  bytes: Uint8Array,
  maxOutputBytes = DEFAULT_MAX_DECOMPRESSED_BYTES,
): Promise<Uint8Array> {
  if (!isGzipStreamSupported()) {
    throw new Error('gzip_unsupported');
  }
  return runTransformStream(
    bytes,
    new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>,
    maxOutputBytes,
  );
}

/**
 * Minified UTF-8 JSON -> GZIP -> round-trip decompress & SHA-256 verification.
 * Falls back cleanly to UTF-8 minified JSON only if CompressionStream is unavailable
 * (still saving indentation bloat) or if gzip does not shrink tiny payloads.
 */
export async function compressAndVerifyJsonBackup(
  minifiedJson: string,
  prettyRawBytesOverride?: number,
): Promise<CompressedBackupPayload> {
  const rawBytesArr = textEncoder.encode(minifiedJson);
  const rawBytes = rawBytesArr.byteLength;
  const prettyRawBytes = Math.max(rawBytes, prettyRawBytesOverride ?? rawBytes);
  const rawSha256 = await computeBytesSha256Hex(rawBytesArr);

  if (isGzipStreamSupported() && rawBytes > 0) {
    const gz = await gzipBytes(rawBytesArr);
    const verifiedBytes = await gunzipBytes(gz, Math.max(DEFAULT_MAX_DECOMPRESSED_BYTES, rawBytes * 2));
    const verifiedSha = await computeBytesSha256Hex(verifiedBytes);
    if (verifiedSha !== rawSha256 || verifiedBytes.byteLength !== rawBytes) {
      throw new Error('gzip_roundtrip_integrity_failed');
    }
    const compressedBytes = gz.byteLength;
    // Keep GZIP whenever it saves space (almost always 60%-90% on JSON backups)
    if (compressedBytes < rawBytes) {
      const compressedSha256 = await computeBytesSha256Hex(gz);
      const savedBytes = Math.max(0, rawBytes - compressedBytes);
      const savedVsPrettyBytes = Math.max(0, prettyRawBytes - compressedBytes);
      return {
        encoding: 'gzip',
        base64: bytesToBase64(gz),
        bytes: gz,
        stats: {
          encoding: 'gzip',
          prettyRawBytes,
          rawBytes,
          compressedBytes,
          savedBytes,
          savedVsPrettyBytes,
          compressionRatioPercent: rawBytes > 0 ? Math.round((savedBytes / rawBytes) * 1000) / 10 : 0,
          savedVsPrettyPercent: prettyRawBytes > 0 ? Math.round((savedVsPrettyBytes / prettyRawBytes) * 1000) / 10 : 0,
          compressedSha256,
          rawSha256,
          verified: true,
        },
      };
    }
  }

  return {
    encoding: 'utf8',
    utf8: minifiedJson,
    bytes: rawBytesArr,
    stats: {
      encoding: 'utf8',
      prettyRawBytes,
      rawBytes,
      compressedBytes: rawBytes,
      savedBytes: 0,
      savedVsPrettyBytes: Math.max(0, prettyRawBytes - rawBytes),
      compressionRatioPercent: 0,
      savedVsPrettyPercent: prettyRawBytes > 0 ? Math.round(((prettyRawBytes - rawBytes) / prettyRawBytes) * 1000) / 10 : 0,
      compressedSha256: rawSha256,
      rawSha256,
      verified: true,
    },
  };
}

/**
 * Decodes either raw GZIP bytes, base64 GZIP string, or legacy plain UTF-8 JSON.
 * Always strips a leading UTF-8 BOM if present.
 */
export async function decodeBackupPayloadToJson(input: {
  content?: string;
  base64?: string;
  bytes?: Uint8Array;
  fileName?: string;
}): Promise<{ json: string; wasCompressed: boolean; rawBytes: number }> {
  let decodedBytes: Uint8Array | null = null;
  if (input.bytes) {
    decodedBytes = input.bytes;
  } else if (input.base64) {
    decodedBytes = base64ToBytes(input.base64);
  }

  if (decodedBytes && isGzipBytes(decodedBytes)) {
    const out = await gunzipBytes(decodedBytes);
    const json = textDecoder.decode(out).replace(/^\uFEFF/, '');
    return { json, wasCompressed: true, rawBytes: out.byteLength };
  }

  if (decodedBytes) {
    const json = textDecoder.decode(decodedBytes).replace(/^\uFEFF/, '');
    return { json, wasCompressed: false, rawBytes: decodedBytes.byteLength };
  }

  const text = (input.content || '').replace(/^\uFEFF/, '');
  return { json: text, wasCompressed: false, rawBytes: textEncoder.encode(text).byteLength };
}
