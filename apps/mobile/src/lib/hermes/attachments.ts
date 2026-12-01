/**
 * Attachment protocol for the mobile composer.
 *
 * The phone never names a host path: picked bytes travel inline and the gateway
 * stages them into its own session store (`image.attach_bytes` / `file.attach`).
 * Everything here is platform-independent so it can run under `node --test`.
 */

/** Mirrors `hermes_constants.WEBAPP_ATTACHMENT_MAX_BYTES` (the tightest host cap). */
export const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024;

export type RpcLike = {
  request: (method: string, params?: Record<string, unknown>, timeoutMs?: number) => Promise<any>;
};

export type PickedAttachment = {
  name: string;
  /** Bytes, as reported by the picker or read from the file. */
  size: number;
  mimeType?: string;
  uri: string;
};

export type UploadedAttachment = {
  kind: 'image' | 'file';
  /** Basename the host stored, echoed back for the chip. */
  name: string;
  /** `@file:` reference to append to the prompt (files only; images ride `attachments`). */
  refText: string;
  /** Host-side path, needed by `prompt.submit` for images. Never sent back to the picker. */
  path?: string;
  mime?: string;
  size: number;
};

export type AttachmentErrorCode =
  | 'too_large'
  | 'unsupported'
  | 'read_failed'
  | 'host_refused'
  | 'offline';

export class AttachmentError extends Error {
  readonly code: AttachmentErrorCode;

  constructor(code: AttachmentErrorCode, message: string) {
    super(message);
    this.name = 'AttachmentError';
    this.code = code;
  }
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
};

/** Bytes the picker may not name reliably still get a type for the `data:` header. */
const FALLBACK_MIME = 'application/octet-stream';

export function sanitizeAttachmentName(raw: string): string {
  const base = String(raw ?? '')
    .replace(/\\/g, '/')
    .split('/')
    .pop() ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f]+/g, '_')
    .replace(/^[.\s]+/, '')
    .trim();
  return cleaned.slice(0, 120) || 'lampiran';
}

export function extensionOf(name: string): string {
  const clean = sanitizeAttachmentName(name);
  const index = clean.lastIndexOf('.');
  return index > 0 ? clean.slice(index + 1).toLowerCase() : '';
}

export function attachmentMime(name: string, mimeType?: string): string {
  const declared = String(mimeType ?? '').trim().toLowerCase();
  if (declared && declared !== FALLBACK_MIME) return declared;
  return IMAGE_MIME_BY_EXT[extensionOf(name)] || declared || FALLBACK_MIME;
}

export function attachmentKind(name: string, mimeType?: string): 'image' | 'file' {
  return attachmentMime(name, mimeType).startsWith('image/') ? 'image' : 'file';
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Refuse before any bytes are read, so a huge pick cannot exhaust the JS heap. */
export function assertUploadable(size: number, name = 'lampiran'): void {
  if (size > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentError(
      'too_large',
      `${sanitizeAttachmentName(name)} terlalu besar (${formatBytes(size)}). Batas ${formatBytes(MAX_ATTACHMENT_BYTES)}.`,
    );
  }
  if (size <= 0) {
    throw new AttachmentError('unsupported', `${sanitizeAttachmentName(name)} kosong.`);
  }
}

/** Best-effort, error-message-only translation of a gateway refusal. */
export function attachmentErrorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error ?? '');
  if (/gateway terputus|websocket|tidak menjawab|timeout/i.test(text)) {
    return 'Koneksi ke komputer terputus. Sambungkan ulang lalu coba lagi.';
  }
  if (/too large|413|4018/i.test(text)) return 'Berkas melebihi batas ukuran gateway.';
  if (/4017|invalid data_url|invalid base64|not valid base64/i.test(text)) {
    return 'Berkas tidak bisa dibaca sebagai data biner.';
  }
  if (/4016|unsupported image/i.test(text)) return 'Format gambar tidak didukung.';
  if (/4015|required/i.test(text)) return 'Berkas tidak lengkap.';
  if (/not found|session_id/i.test(text)) return 'Sesi tidak ditemukan. Muat ulang sesi.';
  return text || 'Gagal melampirkan berkas.';
}

function b64Bytes(base64: string): number {
  const clean = base64.replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.floor((clean.length * 3) / 4) - padding;
}

function dataUrl(mime: string, base64: string): string {
  return `data:${mime};base64,${base64}`;
}

/**
 * Stage one attachment on the host.
 *
 * `base64` is the whole file. The caller must have run `assertUploadable` first;
 * this repeats the check on the decoded length so a lying picker size cannot slip
 * past it.
 */
export async function uploadAttachment(
  rpc: RpcLike | null | undefined,
  input: {
    sessionId: string;
    name: string;
    mimeType?: string;
    size?: number;
    uri?: string;
    base64: string;
    profile?: string;
  },
): Promise<UploadedAttachment> {
  if (!rpc) throw new AttachmentError('offline', 'Belum terhubung ke gateway.');
  const name = sanitizeAttachmentName(input.name);
  const mime = attachmentMime(name, input.mimeType);
  const kind = attachmentKind(name, mime);
  const bytes = b64Bytes(input.base64);
  assertUploadable(bytes, name);
  if (typeof input.size === 'number' && input.size > MAX_ATTACHMENT_BYTES) {
    throw new AttachmentError(
      'too_large',
      `${name} terlalu besar (${formatBytes(input.size)}). Batas ${formatBytes(MAX_ATTACHMENT_BYTES)}.`,
    );
  }

  const base = {
    session_id: input.sessionId,
    ...(input.profile ? { profile: input.profile } : {}),
  };

  try {
    if (kind === 'image') {
      // Host sniffs the type from magic bytes; `filename` only hints the extension.
      const result = (await rpc.request(
        'image.attach_bytes',
        { ...base, content_base64: input.base64, filename: name },
        120000,
      )) as any;
      const path = typeof result?.path === 'string' ? result.path : '';
      if (!result?.attached || !path) {
        throw new AttachmentError('host_refused', attachmentErrorMessage(result?.message || 'gambar ditolak gateway'));
      }
      return {
        kind: 'image',
        name: sanitizeAttachmentName(result?.name || name),
        refText: '',
        path,
        mime: typeof result?.mime === 'string' && result.mime ? result.mime : mime,
        size: Number(result?.bytes) > 0 ? Number(result.bytes) : bytes,
      };
    }

    const result = (await rpc.request(
      'file.attach',
      { ...base, name, data_url: dataUrl(mime, input.base64) },
      120000,
    )) as any;
    if (!result?.attached || typeof result.ref_text !== 'string' || !result.ref_text) {
      throw new AttachmentError('host_refused', attachmentErrorMessage(result?.message || 'berkas ditolak gateway'));
    }
    return {
      kind: 'file',
      name: sanitizeAttachmentName(result.name || name),
      refText: result.ref_text,
      path: typeof result.path === 'string' ? result.path : undefined,
      mime,
      size: bytes,
    };
  } catch (error) {
    if (error instanceof AttachmentError) throw error;
    throw new AttachmentError('host_refused', attachmentErrorMessage(error));
  }
}

/** Prompt text with the staged `@file:` refs in front of what the user typed. */
export function composePromptText(text: string, attachments: readonly UploadedAttachment[]): string {
  const refs = attachments
    .map((item) => item.refText)
    .filter(Boolean)
    .join('\n');
  const body = text.trim();
  return [refs, body].filter(Boolean).join('\n\n');
}

/** `prompt.submit` attachments param: images only, `{path, mime}`, max 10 per the contract. */
export function submitAttachments(attachments: readonly UploadedAttachment[]): { path: string; mime: string }[] {
  return attachments
    .filter((item): item is UploadedAttachment & { path: string; mime: string } =>
      item.kind === 'image' && Boolean(item.path) && Boolean(item.mime))
    .slice(0, 10)
    .map((item) => ({ path: item.path, mime: item.mime }));
}

/** Remove a staged image from the session queue before the user submits the turn. */
export async function detachAttachment(
  rpc: RpcLike | null | undefined,
  input: { sessionId: string; attachment: UploadedAttachment; profile?: string },
): Promise<void> {
  if (!rpc || input.attachment.kind !== 'image' || !input.attachment.path) return;
  await rpc.request('image.detach', {
    session_id: input.sessionId,
    path: input.attachment.path,
    ...(input.profile ? { profile: input.profile } : {}),
  }).catch(() => {});
}
