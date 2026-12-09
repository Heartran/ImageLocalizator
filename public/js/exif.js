/*
 * exif.js — lettura minimale dei metadati EXIF di un JPEG.
 * Estrae solo ciò che serve alla localizzazione: focale (reale ed equivalente
 * 35 mm) e, se presenti, le coordinate GPS dello scatto.
 * Utilizzabile nel browser (window.ExifReader) e in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ExifReader = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TAG_EXIF_IFD = 0x8769;
  const TAG_GPS_IFD = 0x8825;
  const TAG_FOCAL_LENGTH = 0x920a;
  const TAG_FOCAL_35MM = 0xa405;
  const TYPE_SIZES = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

  /** Trova l'inizio dell'intestazione TIFF dentro il segmento APP1 "Exif". */
  function findTiffStart(view) {
    if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return -1;
    let offset = 2;
    while (offset + 4 <= view.byteLength) {
      if (view.getUint8(offset) !== 0xff) return -1;
      const marker = view.getUint8(offset + 1);
      if (marker === 0xda || marker === 0xd9) return -1; // inizio dati immagine
      const size = view.getUint16(offset + 2);
      if (size < 2) return -1;
      if (
        marker === 0xe1 &&
        offset + 10 <= view.byteLength &&
        view.getUint32(offset + 4) === 0x45786966 && // "Exif"
        view.getUint16(offset + 8) === 0
      ) {
        return offset + 10;
      }
      offset += 2 + size;
    }
    return -1;
  }

  function readIfd(view, tiff, offset, little) {
    const entries = new Map();
    const start = tiff + offset;
    if (offset <= 0 || start + 2 > view.byteLength) return entries;
    const count = view.getUint16(start, little);
    for (let i = 0; i < count; i++) {
      const entry = start + 2 + i * 12;
      if (entry + 12 > view.byteLength) break;
      const tag = view.getUint16(entry, little);
      const type = view.getUint16(entry + 2, little);
      const n = view.getUint32(entry + 4, little);
      const size = TYPE_SIZES[type];
      if (!size || n === 0 || n > 64) continue;
      const total = size * n;
      const dataOffset = total <= 4 ? entry + 8 : tiff + view.getUint32(entry + 8, little);
      if (dataOffset < 0 || dataOffset + total > view.byteLength) continue;
      const values = [];
      for (let k = 0; k < n; k++) {
        const at = dataOffset + k * size;
        if (type === 3) values.push(view.getUint16(at, little));
        else if (type === 4) values.push(view.getUint32(at, little));
        else if (type === 9) values.push(view.getInt32(at, little));
        else if (type === 5) {
          const den = view.getUint32(at + 4, little);
          values.push(den ? view.getUint32(at, little) / den : NaN);
        } else if (type === 10) {
          const den = view.getInt32(at + 4, little);
          values.push(den ? view.getInt32(at, little) / den : NaN);
        } else values.push(view.getUint8(at));
      }
      entries.set(tag, type === 2 ? String.fromCharCode(...values).replace(/\0+$/, '') : values);
    }
    return entries;
  }

  function dmsToDegrees(values, ref, negativeRef) {
    if (!Array.isArray(values) || values.length < 3 || !values.every(Number.isFinite)) return null;
    const degrees = values[0] + values[1] / 60 + values[2] / 3600;
    return typeof ref === 'string' && ref.toUpperCase().startsWith(negativeRef) ? -degrees : degrees;
  }

  /**
   * @param {ArrayBuffer} buffer i primi byte del file (bastano ~128 kB)
   * @returns {{focalLength?:number, focal35mm?:number, gps?:{lat:number,lng:number,alt?:number}}|null}
   */
  function parse(buffer) {
    try {
      const view = new DataView(buffer);
      const tiff = findTiffStart(view);
      if (tiff < 0 || tiff + 8 > view.byteLength) return null;
      const order = view.getUint16(tiff);
      if (order !== 0x4949 && order !== 0x4d4d) return null;
      const little = order === 0x4949;
      if (view.getUint16(tiff + 2, little) !== 42) return null;
      const ifd0 = readIfd(view, tiff, view.getUint32(tiff + 4, little), little);
      const result = {};

      const exifPointer = ifd0.get(TAG_EXIF_IFD);
      if (exifPointer) {
        const exif = readIfd(view, tiff, exifPointer[0], little);
        const focal = exif.get(TAG_FOCAL_LENGTH);
        if (focal && focal[0] > 0) result.focalLength = focal[0];
        const focal35 = exif.get(TAG_FOCAL_35MM);
        if (focal35 && focal35[0] > 0) result.focal35mm = focal35[0];
      }

      const gpsPointer = ifd0.get(TAG_GPS_IFD);
      if (gpsPointer) {
        const gps = readIfd(view, tiff, gpsPointer[0], little);
        const lat = dmsToDegrees(gps.get(2), gps.get(1), 'S');
        const lng = dmsToDegrees(gps.get(4), gps.get(3), 'W');
        const plausible =
          lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0);
        if (plausible) {
          result.gps = { lat, lng };
          const alt = gps.get(6);
          if (alt && Number.isFinite(alt[0])) {
            const below = gps.get(5);
            result.gps.alt = below && below[0] === 1 ? -alt[0] : alt[0];
          }
        }
      }
      return Object.keys(result).length ? result : null;
    } catch (error) {
      return null; // file troncato o EXIF malformato: si prosegue senza metadati
    }
  }

  return { parse };
});
