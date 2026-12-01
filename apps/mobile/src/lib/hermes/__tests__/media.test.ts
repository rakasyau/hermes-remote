import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractEmbeddedDataImages,
  extractMediaSegments,
  extractToolImages,
  extractUserImageDirectives,
  isImageFilePath,
  resolveImageSource,
} from '../media';

test('isImageFilePath accepts common image extensions and rejects non-images', () => {
  assert.equal(isImageFilePath('D:\\out\\chart.png'), true);
  assert.equal(isImageFilePath('/tmp/photo.JPEG'), true);
  assert.equal(isImageFilePath('~/Pictures/shot #1.webp'), true);
  assert.equal(isImageFilePath('https://example.com/a.jpg?size=large'), true);
  assert.equal(isImageFilePath('/tmp/report.pdf'), false);
  assert.equal(isImageFilePath('javascript:alert(1).png'), false);
});

test('extractMediaSegments extracts Hermes MEDIA directives and Markdown images while leaving PDF tags as text', () => {
  assert.deepEqual(extractMediaSegments('MEDIA:D:\\chart.png'), [
    { type: 'image', alt: 'chart.png', src: 'D:\\chart.png' },
  ]);

  assert.deepEqual(extractMediaSegments('MEDIA:"D:\\folder spasi\\plot 1.png"'), [
    { type: 'image', alt: 'plot 1.png', src: 'D:\\folder spasi\\plot 1.png' },
  ]);

  assert.deepEqual(extractMediaSegments('`MEDIA:/tmp/out.webp`'), [
    { type: 'image', alt: 'out.webp', src: '/tmp/out.webp' },
  ]);

  assert.deepEqual(extractMediaSegments('**MEDIA: ~/shot.jpg**'), [
    { type: 'image', alt: 'shot.jpg', src: '~/shot.jpg' },
  ]);

  assert.deepEqual(extractMediaSegments('Lihat MEDIA:/tmp/a.png.'), [
    { type: 'text', text: 'Lihat' },
    { type: 'image', alt: 'a.png', src: '/tmp/a.png' },
    { type: 'text', text: '.' },
  ]);

  assert.deepEqual(extractMediaSegments('Unduh MEDIA:/tmp/doc.pdf'), [
    { type: 'text', text: 'Unduh MEDIA:/tmp/doc.pdf' },
  ]);

  assert.deepEqual(extractMediaSegments('Hasil:\n![grafik](https://example.com/a.png)'), [
    { type: 'text', text: 'Hasil:' },
    { type: 'image', alt: 'grafik', src: 'https://example.com/a.png' },
  ]);
});

test('extractUserImageDirectives handles bare and backtick-quoted @image paths', () => {
  const simple = extractUserImageDirectives('Tolong cek ini @image:D:\\foto.png');
  assert.deepEqual(simple.images, ['D:\\foto.png']);
  assert.equal(simple.cleanedText, 'Tolong cek ini');

  const spaced = extractUserImageDirectives('@image:`C:\\Users\\Public\\my photo.jpg`\nJelaskan isinya');
  assert.deepEqual(spaced.images, ['C:\\Users\\Public\\my photo.jpg']);
  assert.equal(spaced.cleanedText, 'Jelaskan isinya');
});

test('extractToolImages extracts image paths and data URLs from tool payloads', () => {
  const payload = JSON.stringify({
    success: true,
    file_path: '/tmp/gen/cat.png',
    media_tag: 'MEDIA:/tmp/gen/cat.png',
    image_data: 'data:image/png;base64,' + 'A'.repeat(40),
  });
  const imgs = extractToolImages({ name: 'image_generate', detail: payload });
  assert.equal(imgs.length, 2);
  assert.ok(imgs.includes('/tmp/gen/cat.png'), `expected /tmp/gen/cat.png in ${JSON.stringify(imgs)}`);
  assert.ok(imgs.some((u) => u.startsWith('data:image/png;base64,')));
});

test('resolveImageSource builds authenticated bridge /api/host/file URLs and keeps data/external safe', () => {
  const conn = { baseUrl: 'http://192.168.1.10:8765', authMode: 'bearer' as const, token: 'tok-123' };
  const localResolved = resolveImageSource('D:\\dir spasi\\img.png', conn);
  assert.deepEqual(localResolved, {
    uri: 'http://192.168.1.10:8765/api/host/file?path=D%3A%5Cdir%20spasi%5Cimg.png',
    headers: { Authorization: 'Bearer tok-123' },
    label: 'img.png',
    isRemoteUrl: false,
  });

  // External origins never receive bridge bearer token headers
  const thirdParty = resolveImageSource('https://cdn.example.com/pic.png', conn, 'Sampel');
  assert.deepEqual(thirdParty, {
    uri: 'https://cdn.example.com/pic.png',
    label: 'Sampel',
    isRemoteUrl: true,
  });

  const dataUri = `data:image/png;base64,${'B'.repeat(40)}`;
  const embedded = extractEmbeddedDataImages(`Berikut gambar ${dataUri}`);
  assert.equal(embedded.images[0], dataUri);
  assert.equal(embedded.cleanedText, 'Berikut gambar');
});
