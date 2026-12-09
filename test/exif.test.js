'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Exif = require('../public/js/exif.js');

/** Costruisce un JPEG minimo con un segmento EXIF (little endian). */
function buildJpeg({ focal35, focal, gps }) {
  const tiff = [];
  const u16 = (value) => tiff.push(value & 0xff, (value >> 8) & 0xff);
  const u32 = (value) => tiff.push(value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff, (value >>> 24) & 0xff);
  const patch32 = (at, value) => [0, 8, 16, 24].forEach((shift, i) => (tiff[at + i] = (value >>> shift) & 0xff));
  const entry = (tag, type, count, value) => {
    u16(tag);
    u16(type);
    u32(count);
    const at = tiff.length;
    u32(value);
    return at;
  };
  u16(0x4949);
  u16(42);
  u32(8);
  // IFD0: puntatori a EXIF e GPS
  u16(gps ? 2 : 1);
  const exifPointer = entry(0x8769, 4, 1, 0);
  const gpsPointer = gps ? entry(0x8825, 4, 1, 0) : null;
  u32(0);
  // IFD EXIF
  patch32(exifPointer, tiff.length);
  u16(2);
  const focalPointer = entry(0x920a, 5, 1, 0);
  u16(0xa405);
  u16(3);
  u32(1);
  u16(focal35);
  u16(0);
  u32(0);
  patch32(focalPointer, tiff.length);
  u32(Math.round(focal * 100));
  u32(100);
  if (gps) {
    patch32(gpsPointer, tiff.length);
    u16(4);
    const ascii = (tag, char) => {
      u16(tag);
      u16(2);
      u32(2);
      tiff.push(char.charCodeAt(0), 0, 0, 0);
    };
    ascii(1, gps.lat < 0 ? 'S' : 'N');
    const latPointer = entry(2, 5, 3, 0);
    ascii(3, gps.lng < 0 ? 'W' : 'E');
    const lngPointer = entry(4, 5, 3, 0);
    u32(0);
    const dms = (pointer, value) => {
      patch32(pointer, tiff.length);
      const abs = Math.abs(value);
      const d = Math.floor(abs);
      const m = Math.floor((abs - d) * 60);
      const s = (abs - d - m / 60) * 3600;
      u32(d);
      u32(1);
      u32(m);
      u32(1);
      u32(Math.round(s * 10000));
      u32(10000);
    };
    dms(latPointer, gps.lat);
    dms(lngPointer, gps.lng);
  }
  const size = tiff.length + 8;
  const bytes = [0xff, 0xd8, 0xff, 0xe1, size >> 8, size & 0xff, 0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff, 0xff, 0xd9];
  return new Uint8Array(bytes).buffer;
}

test('legge focale e focale equivalente 35 mm', () => {
  const data = Exif.parse(buildJpeg({ focal35: 26, focal: 5.7 }));
  assert.equal(data.focal35mm, 26);
  assert.ok(Math.abs(data.focalLength - 5.7) < 1e-9);
  assert.equal(data.gps, undefined);
});

test('legge le coordinate GPS con il segno giusto', () => {
  const data = Exif.parse(buildJpeg({ focal35: 24, focal: 4.2, gps: { lat: -33.8568, lng: 151.2153 } }));
  assert.ok(Math.abs(data.gps.lat + 33.8568) < 1e-6);
  assert.ok(Math.abs(data.gps.lng - 151.2153) < 1e-6);
  const west = Exif.parse(buildJpeg({ focal35: 24, focal: 4.2, gps: { lat: 40.6892, lng: -74.0445 } }));
  assert.ok(Math.abs(west.gps.lng + 74.0445) < 1e-6);
});

test('file senza EXIF, non JPEG o troncati non fanno danni', () => {
  assert.equal(Exif.parse(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer), null);
  assert.equal(Exif.parse(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).buffer), null);
  assert.equal(Exif.parse(new ArrayBuffer(0)), null);
  const full = new Uint8Array(buildJpeg({ focal35: 26, focal: 5.7, gps: { lat: 45, lng: 9 } }));
  for (let cut = 0; cut < full.length; cut += 7) {
    assert.doesNotThrow(() => Exif.parse(full.slice(0, cut).buffer));
  }
});
