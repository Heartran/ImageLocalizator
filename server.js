'use strict';

const express = require('express');
const path = require('path');
const fs = require('fs');

// Carica .env se presente (funzione nativa di Node ≥ 20.12, nessuna dipendenza).
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile) && typeof process.loadEnvFile === 'function') {
  try {
    process.loadEnvFile(envFile);
  } catch (error) {
    console.warn(`Impossibile leggere .env: ${error.message}`);
  }
}

const PORT = Number(process.env.PORT) || 3000;
const CLIENT_LOG_ENABLED = /^(1|true|yes)$/i.test(process.env.ENABLE_CLIENT_LOG || '');
const CESIUM_BUILD_DIR = path.join(path.dirname(require.resolve('cesium/package.json')), 'Build', 'Cesium');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));

  // Cesium viene servito dalla copia installata con npm: niente CDN esterne.
  app.use('/vendor/cesium', express.static(CESIUM_BUILD_DIR, { maxAge: '7d', immutable: true }));
  app.use(express.static(path.join(__dirname, 'public')));

  /**
   * Configurazione letta dal client all'avvio. I token finiscono per forza nel
   * browser: limitane scope e domini dai pannelli di Cesium ion e Google Cloud.
   */
  app.get('/api/config', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
      cesiumIonToken: process.env.CESIUM_ION_TOKEN || null,
      googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || null,
      clientLog: CLIENT_LOG_ENABLED
    });
  });

  /**
   * Inoltro opzionale dei log del browser sulla console del server, utile per
   * il debug da dispositivi senza DevTools. Spento di default.
   */
  app.post('/api/log', (req, res) => {
    if (!CLIENT_LOG_ENABLED) {
      return res.status(404).json({ success: false });
    }
    const body = req.body || {};
    const level = ['error', 'warn', 'info'].includes(body.level) ? body.level : 'log';
    // niente ritorni a capo o caratteri di controllo: evita righe di log contraffatte
    const message = String(body.message ?? '')
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .slice(0, 2000);
    console[level](`[client][${new Date().toISOString()}][${level.toUpperCase()}] ${message}`);
    res.json({ success: true });
  });

  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Endpoint inesistente' });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    const status = error.status || error.statusCode || 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: status >= 500 ? 'Errore interno' : error.message });
  });

  return app;
}

if (require.main === module) {
  createApp().listen(PORT, () => {
    console.log(`Image Localizator in ascolto su http://localhost:${PORT}`);
    if (!process.env.CESIUM_ION_TOKEN && !process.env.GOOGLE_MAPS_API_KEY) {
      console.log('Nessun token 3D impostato (vedi .env.example): mappa OpenStreetMap piatta, senza edifici.');
    }
  });
}

module.exports = { createApp };
