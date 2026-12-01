
import test from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { Text } from 'react-native';

test('harness renders react-native through web alias', () => {
  assert.equal(renderToStaticMarkup(<Text>halo</Text>).includes('halo'), true);
});
