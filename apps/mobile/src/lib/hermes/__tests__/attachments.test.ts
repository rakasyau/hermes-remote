import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertUploadable,
  attachmentErrorMessage,
  attachmentKind,
  attachmentMime,
  composePromptText,
  formatBytes,
  MAX_ATTACHMENT_BYTES,
  sanitizeAttachmentName,
  submitAttachments,
  uploadAttachment,
} from '../attachments.ts';

const PNG_1PX =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==';

function fakeRpc(answer: (method: string, params: Record<string, unknown>) => unknown) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  return {
    calls,
    request: async (method: string, params: Record<string, unknown> = {}) => {
      calls.push({ method, params });
      return answer(method, params);
    },
  };
}

test('sanitizeAttachmentName keeps only the basename and strips controls', () => {
  assert.equal(sanitizeAttachmentName('/storage/emulated/0/Download/laporan.pdf'), 'laporan.pdf');
  assert.equal(sanitizeAttachmentName('..\\..\\windows\\catatan.txt'), 'catatan.txt');
  assert.equal(sanitizeAttachmentName('bad\u0000name\u001f.txt'), 'bad_name_.txt');
  assert.equal(sanitizeAttachmentName('   '), 'lampiran');
  assert.equal(sanitizeAttachmentName('x'.repeat(400)), 'x'.repeat(120));
});

test('attachment kind and mime come from the extension when the picker is vague', () => {
  assert.equal(attachmentKind('foto.PNG'), 'image');
  assert.equal(attachmentMime('foto.PNG'), 'image/png');
  assert.equal(attachmentKind('catatan.txt', 'text/plain'), 'file');
  assert.equal(attachmentMime('catatan.txt', 'text/plain'), 'text/plain');
  assert.equal(attachmentKind('data.bin', 'application/octet-stream'), 'file');
  assert.equal(attachmentMime('data.bin'), 'application/octet-stream');
});

test('assertUploadable refuses oversize and empty picks before any bytes are read', () => {
  assert.throws(() => assertUploadable(MAX_ATTACHMENT_BYTES + 1, 'besar.zip'), (error: any) => {
    assert.equal(error.code, 'too_large');
    assert.match(error.message, /16\.0 MB/);
    return true;
  });
  assert.throws(() => assertUploadable(0, 'kosong.txt'), (error: any) => error.code === 'unsupported');
  assert.doesNotThrow(() => assertUploadable(1024, 'ok.txt'));
  assert.equal(formatBytes(1536), '2 KB');
});

test('an image is staged with image.attach_bytes and never leaks the device uri', async () => {
  const rpc = fakeRpc((method) => {
    if (method === 'image.attach_bytes') {
      return { attached: true, path: 'C:\\host\\cache\\images\\upload_ab.png', mime: 'image/png', name: 'upload_ab.png', bytes: 70 };
    }
    throw new Error(`unexpected ${method}`);
  });

  const result = await uploadAttachment(rpc, {
    sessionId: 'run-1',
    name: 'foto.PNG',
    mimeType: 'image/png',
    uri: 'content://media/external/images/1',
    size: 70,
    base64: PNG_1PX,
  });

  assert.equal(rpc.calls.length, 1);
  const call = rpc.calls[0];
  assert.equal(call.method, 'image.attach_bytes');
  assert.equal(call.params.session_id, 'run-1');
  assert.equal(call.params.content_base64, PNG_1PX);
  assert.equal(call.params.filename, 'foto.PNG');
  assert.equal('data_url' in call.params, false);
  assert.equal('path' in call.params, false);
  assert.equal(JSON.stringify(call.params).includes('content://'), false);

  assert.equal(result.kind, 'image');
  assert.equal(result.path, 'C:\\host\\cache\\images\\upload_ab.png');
  assert.equal(result.mime, 'image/png');
  assert.equal(result.refText, '');
});

test('a non-image is staged with file.attach and carries the gateway ref', async () => {
  const rpc = fakeRpc((method, params) => {
    if (method !== 'file.attach') throw new Error(`unexpected ${method}`);
    const url = String(params.data_url);
    assert.match(url, /^data:text\/plain;base64,/);
    return { attached: true, name: 'perjanjian.txt', path: 'C:\\host\\attachments\\perjanjian.txt', ref_text: '@file:attachments/perjanjian.txt', uploaded: true };
  });

  const result = await uploadAttachment(rpc, {
    sessionId: 'run-1',
    name: 'file:///tmp/perjanjian.txt',
    mimeType: 'text/plain',
    base64: Buffer.from('halo').toString('base64'),
  });

  assert.equal(result.kind, 'file');
  assert.equal(result.name, 'perjanjian.txt');
  assert.equal(result.refText, '@file:attachments/perjanjian.txt');
});

test('a gateway refusal becomes a typed host_refused error, not a raw RPC string', async () => {
  const rpc = fakeRpc(() => ({ attached: false, message: 'file too large (20000000 bytes; cap is 16 MB)' }));

  await assert.rejects(
    uploadAttachment(rpc, { sessionId: 'run-1', name: 'a.bin', base64: 'AAAA' }),
    (error: any) => {
      assert.equal(error.code, 'host_refused');
      assert.match(error.message, /batas ukuran/i);
      return true;
    },
  );
});

test('oversize bytes are refused without touching the socket', async () => {
  const rpc = fakeRpc(() => {
    throw new Error('rpc must not be called');
  });
  await assert.rejects(
    uploadAttachment(rpc, { sessionId: 'run-1', name: 'besar.zip', base64: 'A'.repeat(4 * 24 * 1024 * 1024) }),
    (error: any) => error.code === 'too_large',
  );
  assert.equal(rpc.calls.length, 0);
});

test('composePromptText puts refs before the typed text and drops empties', () => {
  const image = { kind: 'image' as const, name: 'a.png', refText: '', path: 'p', mime: 'image/png', size: 1 };
  const file = { kind: 'file' as const, name: 'b.txt', refText: '@file:attachments/b.txt', size: 1 };
  assert.equal(composePromptText('  lihat ini  ', [image, file]), '@file:attachments/b.txt\n\nlihat ini');
  assert.equal(composePromptText('', [file]), '@file:attachments/b.txt');
  assert.equal(composePromptText('halo', []), 'halo');
});

test('submitAttachments sends images only, capped at ten', () => {
  const images = Array.from({ length: 12 }, (_, index) => ({
    kind: 'image' as const,
    name: `i${index}.png`,
    refText: '',
    path: `/cache/i${index}.png`,
    mime: 'image/png',
    size: 10,
  }));
  const file = { kind: 'file' as const, name: 'b.txt', refText: '@file:b.txt', size: 4 };

  const payload = submitAttachments([...images, file]);
  assert.equal(payload.length, 10);
  assert.deepEqual(payload[0], { path: '/cache/i0.png', mime: 'image/png' });
  assert.equal(submitAttachments([file]).length, 0);
});

test('attachmentErrorMessage maps gateway codes to Indonesian copy', () => {
  assert.match(attachmentErrorMessage(new Error('attachment too large (31457280 bytes; cap is 25 MB)')), /batas ukuran/i);
  assert.match(attachmentErrorMessage(new Error('data is not valid base64')), /biner/i);
  assert.match(attachmentErrorMessage(new Error('unsupported image: x.txt')), /tidak didukung/i);
  assert.match(attachmentErrorMessage(new Error('koneksi gateway terputus')), /Sambungkan ulang/i);
});
