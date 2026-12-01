const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function cleanCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

export function encodeBytesBase32(bytes: Uint8Array): string {
  let buffer = 0;
  let bits = 0;
  let out = '';
  for (const byte of bytes) {
    buffer = (buffer << 8) | (byte & 0xff);
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 31];
    }
  }
  if (bits > 0) {
    out += ALPHABET[(buffer << (5 - bits)) & 31];
  }
  return out;
}

export function decodeBytesBase32(code: string, byteLength: number): Uint8Array {
  const cleaned = cleanCode(code);
  let buffer = 0;
  let bits = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error(`Karakter kode pairing tidak valid: "${ch}"`);
    buffer = (buffer << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  if (out.length < byteLength) {
    throw new Error('Kode pairing tidak lengkap');
  }
  return new Uint8Array(out.slice(0, byteLength));
}

export function formatCode(raw: string, group?: number): string {
  const cleaned = cleanCode(raw);
  const size = group ?? (cleaned.length === 15 ? 5 : cleaned.length === 18 ? 6 : 4);
  const parts: string[] = [];
  for (let i = 0; i < cleaned.length; i += size) {
    parts.push(cleaned.slice(i, i + size));
  }
  return parts.join('-');
}

export function encodeLanPairCode(secret5Bytes: Uint8Array): string {
  if (secret5Bytes.length !== 5) throw new Error('pair secret must be 5 bytes');
  return formatCode(encodeBytesBase32(secret5Bytes), 4);
}

export function encodeDirectPairCode(ip: string, port: number, secret5Bytes: Uint8Array): string {
  if (secret5Bytes.length !== 5) throw new Error('pair secret must be 5 bytes');
  const octets = ip.trim().split('.').map((n) => Number(n));
  if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`IPv4 tidak valid: ${ip}`);
  }
  if (port === 8765) {
    const buf = new Uint8Array(9);
    buf.set(octets, 0);
    buf.set(secret5Bytes, 4);
    return formatCode(encodeBytesBase32(buf), 5);
  }
  const buf = new Uint8Array(11);
  buf.set(octets, 0);
  buf[4] = (port >> 8) & 0xff;
  buf[5] = port & 0xff;
  buf.set(secret5Bytes, 6);
  return formatCode(encodeBytesBase32(buf), 6);
}

export function decodePairInput(raw: string): { kind: 'lan'; code: string } | { kind: 'direct'; url: string; code: string } {
  const cleaned = cleanCode(raw);
  if (cleaned.length === 8) {
    // Validate base32 characters early
    decodeBytesBase32(cleaned, 5);
    return { kind: 'lan', code: cleaned };
  }
  if (cleaned.length === 15) {
    const bytes = decodeBytesBase32(cleaned, 9);
    const ip = `${bytes[0]}.${bytes[1]}.${bytes[2]}.${bytes[3]}`;
    const secret = encodeBytesBase32(bytes.slice(4, 9));
    return { kind: 'direct', url: `http://${ip}:8765`, code: secret };
  }
  if (cleaned.length === 18) {
    const bytes = decodeBytesBase32(cleaned, 11);
    const ip = `${bytes[0]}.${bytes[1]}.${bytes[2]}.${bytes[3]}`;
    const port = (bytes[4] << 8) | bytes[5];
    if (port <= 0 || port > 65535) throw new Error('Port pada kode pairing tidak valid');
    const secret = encodeBytesBase32(bytes.slice(6, 11));
    return { kind: 'direct', url: `http://${ip}:${port}`, code: secret };
  }
  throw new Error('Kode pairing harus 8 karakter (Wi-Fi sama) atau 15/18 karakter (lintas jaringan)');
}
