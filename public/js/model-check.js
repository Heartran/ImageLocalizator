/*
 * model-check.js — controllo preliminare dei modelli GLB/GLTF importati.
 * Cesium, se il file è rotto, scrive l'errore solo in console e il modello
 * semplicemente non compare: qui si scartano prima i casi riconoscibili,
 * con un messaggio comprensibile.
 * Utilizzabile nel browser (window.ModelCheck) e in Node (require).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.ModelCheck = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const GLB_MAGIC = 0x46546c67; // "glTF" little endian

  function fail(reason) {
    return { ok: false, reason };
  }

  function inspectGlb(view) {
    if (view.byteLength < 20) return fail('Il file .glb è troppo corto per essere un modello.');
    const version = view.getUint32(4, true);
    if (version !== 2) return fail(`Il file è glTF ${version}.x: è supportato solo glTF 2.0.`);
    const declared = view.getUint32(8, true);
    if (declared > view.byteLength) return fail('Il file .glb è troncato: riesportalo o riscaricalo.');
    return { ok: true, kind: 'glb' };
  }

  function inspectGltf(buffer) {
    let json;
    try {
      json = JSON.parse(new TextDecoder().decode(buffer));
    } catch (error) {
      return fail('Il file non è un modello glTF valido (né .glb binario né JSON .gltf).');
    }
    const version = json && json.asset && String(json.asset.version || '');
    if (!version.startsWith('2')) return fail('Il file non dichiara glTF 2.0: è supportato solo glTF 2.0.');
    const external = []
      .concat(json.buffers || [], json.images || [])
      .map((item) => item && item.uri)
      .filter((uri) => typeof uri === 'string' && !uri.startsWith('data:'));
    if (external.length) {
      return fail(
        `Il .gltf rimanda a file esterni (${external.slice(0, 3).join(', ')}${external.length > 3 ? '…' : ''}) che il browser non può leggere: esporta il modello come .glb unico.`
      );
    }
    return { ok: true, kind: 'gltf' };
  }

  /**
   * @param {ArrayBuffer} buffer contenuto completo del file
   * @returns {{ok:true, kind:'glb'|'gltf'}|{ok:false, reason:string}}
   */
  function inspect(buffer) {
    if (!buffer || buffer.byteLength < 4) return fail('Il file è vuoto.');
    const view = new DataView(buffer);
    if (view.getUint32(0, true) === GLB_MAGIC) return inspectGlb(view);
    return inspectGltf(buffer);
  }

  return { inspect };
});
