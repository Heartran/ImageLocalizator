'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createApp } = require('../server.js');

async function withServer(run) {
  const server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test('serve la pagina, gli script e Cesium in locale', async () => {
  await withServer(async (base) => {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Image Localizator/);
    // ogni script e foglio di stile citato dalla pagina deve esistere davvero
    const assets = [...html.matchAll(/(?:src|href)="((?:\/vendor\/|js\/|styles)[^"]*)"/g)].map((m) => m[1]);
    assert.ok(assets.length >= 6);
    for (const asset of assets) {
      const response = await fetch(new URL(asset, `${base}/`));
      assert.equal(response.status, 200, asset);
      await response.arrayBuffer();
    }
  });
});

test('la configurazione non inventa token e le API sconosciute danno 404', async () => {
  await withServer(async (base) => {
    const config = await (await fetch(`${base}/api/config`)).json();
    assert.deepEqual(Object.keys(config).sort(), ['cesiumIonToken', 'clientLog', 'googleMapsApiKey']);
    assert.equal((await fetch(`${base}/api/inesistente`)).status, 404);
    // il log remoto è spento finché non lo si abilita esplicitamente
    const log = await fetch(`${base}/api/log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ level: 'error', message: 'x' })
    });
    assert.equal(log.status, process.env.ENABLE_CLIENT_LOG ? 200 : 404);
    const broken = await fetch(`${base}/api/log`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
    assert.equal(broken.status, 400);
  });
});
