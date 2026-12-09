'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ModelCheck = require('../public/js/model-check.js');

const bytes = (text) => new TextEncoder().encode(text).buffer;

function glb({ version = 2, declaredExtra = 0, size = 28 } = {}) {
  const buffer = new ArrayBuffer(size);
  const view = new DataView(buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, version, true);
  view.setUint32(8, size + declaredExtra, true);
  return buffer;
}

test('accetta un .glb 2.0 integro', () => {
  assert.deepEqual(ModelCheck.inspect(glb()), { ok: true, kind: 'glb' });
});

test('rifiuta .glb troncati o di versione 1', () => {
  assert.equal(ModelCheck.inspect(glb({ declaredExtra: 100 })).ok, false);
  assert.match(ModelCheck.inspect(glb({ version: 1 })).reason, /glTF 1/);
});

test('accetta un .gltf con risorse incorporate', () => {
  const gltf = { asset: { version: '2.0' }, buffers: [{ uri: 'data:application/octet-stream;base64,AAAA', byteLength: 3 }] };
  assert.deepEqual(ModelCheck.inspect(bytes(JSON.stringify(gltf))), { ok: true, kind: 'gltf' });
});

test('rifiuta un .gltf che rimanda a file esterni', () => {
  const gltf = { asset: { version: '2.0' }, buffers: [{ uri: 'scene.bin' }], images: [{ uri: 'texture.png' }] };
  const result = ModelCheck.inspect(bytes(JSON.stringify(gltf)));
  assert.equal(result.ok, false);
  assert.match(result.reason, /scene\.bin, texture\.png/);
});

test('rifiuta file che non sono glTF', () => {
  assert.equal(ModelCheck.inspect(new ArrayBuffer(0)).ok, false);
  assert.equal(ModelCheck.inspect(bytes('ÿØ non un modello')).ok, false);
  assert.equal(ModelCheck.inspect(bytes('{"asset":{"version":"1.0"}}')).ok, false);
});
