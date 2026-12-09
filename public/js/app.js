/*
 * app.js — interfaccia di Image Localizator.
 * La matematica sta in pose.js; qui ci sono foto, mappa Cesium, tabella e risultati.
 */
(function () {
  'use strict';

  const SESSION_KEY = 'imageLocalizator.session';
  const SCENE_KEY = 'imageLocalizator.sceneMode';
  const DEFAULT_VIEW = { lat: 48.85837, lng: 2.29448, range: 1400 };
  const DEFAULT_FOV = 65;
  const MIN_POINTS = 4;
  const COLORS = { linked: '#38bdf8', pending: '#f97316', reprojected: '#a3e635', camera: '#f43f5e' };

  const WARNING_TEXT = {
    PLANAR:
      'I punti sulla mappa stanno tutti sullo stesso piano (tipico se clicchi solo a terra). La stima regge, ma aggiungere punti a quote diverse — tetti, cime di monumenti — la rende molto più solida.',
    FOCAL_WEAK:
      'Con punti complanari la focale è poco vincolata: posizione e zoom si confondono tra loro. Se conosci il campo visivo, inseriscilo e disattiva la stima della focale.',
    FOCAL_ASSUMED:
      'Con 4 punti la focale non si può stimare: è stato usato il campo visivo indicato. Se è sbagliato, lo è anche la distanza della fotocamera.',
    FEW_POINTS: 'Meno di 6 corrispondenze: il risultato non ha margine per assorbire un clic impreciso.',
    HIGH_ERROR:
      'Errore di riproiezione alto: probabilmente un punto è abbinato al posto sbagliato. Guarda la colonna «Errore» e correggi quello più alto.',
    ODD_FOCAL: 'Il campo visivo stimato è anomalo per una fotocamera reale: verifica gli abbinamenti.',
    CLUSTERED: 'I punti sono concentrati in una piccola zona della foto: distribuiscili su tutta l\'inquadratura.'
  };

  const state = {
    points: [], // { id, image: {x, y}, map: {lat, lng, alt, altManual} | null }
    nextId: 1,
    activeId: null,
    reposition: false,
    image: { width: 0, height: 0, name: '', url: null, zoom: 1, exif: null },
    expectedImage: null,
    result: null,
    resultStale: false,
    config: {},
    viewer: null,
    sceneMode: 'map',
    tileset: null,
    markers: new Map(),
    helpers: [],
    models: new Map(),
    nextModelId: 1,
    compare: false,
    focalSource: 'default', // 'default' | 'exif' | 'user' | 'session'
    storage: false,
    solveTimer: null
  };
  const dom = {};

  // ------------------------------------------------------------- utilità

  const $ = (id) => document.getElementById(id);
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  const round = (value, digits) => Number(value.toFixed(digits));

  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.entries(props || {}).forEach(([key, value]) => {
      if (key === 'dataset') Object.assign(node.dataset, value);
      else if (key === 'class') node.className = value;
      else if (key in node) node[key] = value;
      else node.setAttribute(key, value);
    });
    [].concat(children || []).forEach((child) => {
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    });
    return node;
  }

  function setStatus(message, kind) {
    const type = kind || 'info';
    dom.statusBanner.dataset.state = type;
    dom.statusLabel.textContent = type === 'error' ? 'Attenzione:' : type === 'success' ? 'Fatto:' : 'Info:';
    dom.statusMessage.textContent = message;
  }

  const findPoint = (id) => state.points.find((point) => point.id === id) || null;
  const completePoints = () => state.points.filter((point) => point.image && point.map);

  // ------------------------------------------------------------ sessione

  function serializeSession() {
    return {
      app: 'image-localizator',
      version: 1,
      savedAt: new Date().toISOString(),
      image: state.image.width
        ? { name: state.image.name, width: state.image.width, height: state.image.height }
        : state.expectedImage,
      settings: { estimateFocal: dom.estimateFocal.checked, hfov: Number(dom.fovInput.value) || DEFAULT_FOV },
      points: state.points.map((point) => ({
        id: point.id,
        u: round(point.image.x, 2),
        v: round(point.image.y, 2),
        lat: point.map ? point.map.lat : null,
        lng: point.map ? point.map.lng : null,
        alt: point.map ? point.map.alt : null,
        altManual: point.map ? Boolean(point.map.altManual) : false
      })),
      result:
        state.result && !state.resultStale
          ? {
              camera: state.result.camera,
              hfov: state.result.hfov,
              focalPx: state.result.focalPx,
              rms: state.result.rms,
              sigma: state.result.sigma,
              warnings: state.result.warnings
            }
          : null
    };
  }

  function persist() {
    if (!state.storage) return;
    try {
      if (state.points.length) localStorage.setItem(SESSION_KEY, JSON.stringify(serializeSession()));
      else localStorage.removeItem(SESSION_KEY);
    } catch (error) {
      /* spazio esaurito o storage disabilitato: la sessione resta solo in memoria */
    }
  }

  /** Carica punti e impostazioni da un oggetto sessione. Lancia se il formato non è valido. */
  function loadSession(data) {
    if (!data || data.app !== 'image-localizator' || !Array.isArray(data.points)) {
      throw new Error('Il file non è una sessione di Image Localizator.');
    }
    const points = [];
    data.points.forEach((raw) => {
      if (![raw.u, raw.v].every(Number.isFinite)) return;
      const hasMap = [raw.lat, raw.lng].every(Number.isFinite) && Math.abs(raw.lat) <= 90 && Math.abs(raw.lng) <= 180;
      points.push({
        id: points.length + 1,
        image: { x: raw.u, y: raw.v },
        map: hasMap
          ? { lat: raw.lat, lng: raw.lng, alt: Number.isFinite(raw.alt) ? raw.alt : 0, altManual: Boolean(raw.altManual) }
          : null
      });
    });
    removeAllMarkers();
    state.points = points;
    state.nextId = points.length + 1;
    state.activeId = null;
    state.reposition = false;
    state.result = null;
    const image = data.image && data.image.width > 0 && data.image.height > 0 ? data.image : null;
    state.expectedImage = image ? { name: String(image.name || ''), width: image.width, height: image.height } : null;
    if (data.settings) {
      dom.estimateFocal.checked = data.settings.estimateFocal !== false;
      if (data.settings.hfov >= 5 && data.settings.hfov <= 150) dom.fovInput.value = round(data.settings.hfov, 1);
      state.focalSource = 'session';
      dom.focalHint.textContent = dom.estimateFocal.checked
        ? `Impostazioni dalla sessione: si parte da ${dom.fovInput.value}° e la focale viene stimata dai punti.`
        : `Impostazioni dalla sessione: campo visivo fisso a ${dom.fovInput.value}°. Riattiva la stima se non sei sicuro del valore.`;
    }
    points.forEach(syncMarker);
    refreshAll();
    return points.length;
  }

  function restoreSession() {
    if (!state.storage) return;
    try {
      const stored = localStorage.getItem(SESSION_KEY);
      if (!stored) return;
      const count = loadSession(JSON.parse(stored));
      if (count) {
        const name = state.expectedImage && state.expectedImage.name;
        setStatus(
          `Ripristinati ${count} punti dall'ultima sessione. Ricarica la foto${name ? ` «${name}»` : ''} per continuare.`
        );
        flyToPoints();
      }
    } catch (error) {
      localStorage.removeItem(SESSION_KEY);
    }
  }

  function exportSession() {
    if (!state.points.length) {
      setStatus('Non c\'è niente da esportare: aggiungi prima qualche punto.', 'error');
      return;
    }
    const blob = new Blob([JSON.stringify(serializeSession(), null, 2)], { type: 'application/json' });
    const base = (state.image.name || 'sessione').replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_');
    const link = el('a', { href: URL.createObjectURL(blob), download: `image-localizator_${base}.json` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    setStatus('Sessione esportata.', 'success');
  }

  async function importSession(file) {
    try {
      const count = loadSession(JSON.parse(await file.text()));
      const expected = state.expectedImage;
      const sameImage =
        expected && state.image.width === expected.width && state.image.height === expected.height;
      if (state.image.width && expected && !sameImage) {
        setStatus(
          `Importati ${count} punti, ma la sessione era riferita a una foto ${expected.width}×${expected.height}: carica quella giusta.`,
          'error'
        );
      } else {
        setStatus(`Importati ${count} punti.${state.image.width ? '' : ' Ora carica la foto corrispondente.'}`, 'success');
      }
      flyToPoints();
      persist();
      scheduleSolve();
    } catch (error) {
      setStatus(`Importazione fallita: ${error.message}`, 'error');
    }
  }

  // ----------------------------------------------------------------- foto

  async function handleImageSelection(file) {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setStatus('Il file scelto non è un\'immagine.', 'error');
      return;
    }
    let exif = null;
    try {
      exif = window.ExifReader.parse(await file.slice(0, 262144).arrayBuffer());
    } catch (error) {
      exif = null;
    }
    if (state.image.url) URL.revokeObjectURL(state.image.url);
    state.image.url = URL.createObjectURL(file);
    state.image.name = file.name;
    state.image.exif = exif;
    dom.photo.src = state.image.url;
  }

  function handleImageLoaded() {
    const width = dom.photo.naturalWidth;
    const height = dom.photo.naturalHeight;
    const expected = state.expectedImage;
    const keepPoints = state.points.length && expected && expected.width === width && expected.height === height;
    state.image.width = width;
    state.image.height = height;
    state.image.zoom = 1;
    if (!keepPoints && state.points.length) clearPoints(true);
    state.expectedImage = { name: state.image.name, width, height };
    dom.photoStage.hidden = false;
    dom.placeholder.hidden = true;
    exitCompare();

    const exif = state.image.exif;
    const notes = [`${state.image.name} · ${width}×${height} px`];
    let status = keepPoints
      ? 'Foto caricata: i punti della sessione sono stati mantenuti.'
      : 'Foto caricata. Clicca su un dettaglio riconoscibile.';
    if (exif && exif.focal35mm && !keepPoints) {
      const focalPx = window.PoseSolver.focalFrom35mm(exif.focal35mm, width, height);
      dom.fovInput.value = round(window.PoseSolver.fovFromFocal(focalPx, width), 1);
      dom.estimateFocal.checked = false;
      dom.focalHint.textContent = `Campo visivo ricavato dall'EXIF (${exif.focal35mm} mm equivalenti). Se la foto è stata ritagliata o zoomata in digitale, riattiva la stima.`;
      state.focalSource = 'exif';
      notes.push(`${exif.focal35mm} mm eq.`);
    } else if (!keepPoints) {
      // il campo visivo ricavato dall'EXIF della foto precedente non vale per questa:
      // si torna al valore di partenza e alla stima dai punti
      if (state.focalSource === 'exif' || state.focalSource === 'session') {
        dom.fovInput.value = DEFAULT_FOV;
        dom.estimateFocal.checked = true;
        state.focalSource = 'default';
      }
      dom.focalHint.textContent = dom.estimateFocal.checked
        ? 'La foto non dichiara la focale: si parte dal valore indicato e la si stima dai punti. Se conosci l\'obiettivo, inserisci il campo visivo e disattiva la stima.'
        : 'La foto non dichiara la focale: viene usato il campo visivo che hai indicato. Riattiva la stima se non sei sicuro del valore.';
    }
    if (exif && exif.gps) {
      notes.push('GPS nei metadati');
      if (!keepPoints) {
        flyTo(exif.gps.lat, exif.gps.lng, 600);
        status = 'La foto contiene coordinate GPS: la mappa è stata portata lì. Il GPS di un telefono sbaglia spesso di decine di metri: i punti servono a verificarlo e ad aggiungere la direzione.';
      }
    }
    dom.imageInfo.textContent = notes.join(' · ');
    layoutPhoto();
    refreshAll();
    setStatus(status);
    scheduleSolve();
  }

  function layoutPhoto() {
    if (!state.image.width) return;
    const style = getComputedStyle(dom.imageWrapper);
    const availableWidth = dom.imageWrapper.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const availableHeight = Math.max(240, window.innerHeight * 0.68);
    const aspect = state.image.width / state.image.height;
    const fitWidth = Math.max(80, Math.min(availableWidth, availableHeight * aspect));
    dom.photoStage.style.width = `${Math.round(fitWidth * state.image.zoom)}px`;
    drawOverlay();
  }

  function zoomPhoto(factor) {
    if (!state.image.width) return;
    state.image.zoom = factor === 0 ? 1 : clamp(state.image.zoom * factor, 1, 8);
    layoutPhoto();
  }

  function imageCoordinates(event) {
    const rect = dom.photo.getBoundingClientRect();
    return {
      x: clamp(((event.clientX - rect.left) / rect.width) * state.image.width, 0, state.image.width),
      y: clamp(((event.clientY - rect.top) / rect.height) * state.image.height, 0, state.image.height),
      inside:
        event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom
    };
  }

  function setupPhotoInteractions() {
    let gesture = null;
    dom.photoStage.addEventListener('pointerdown', (event) => {
      if (!state.image.width || event.button !== 0) return;
      const rect = dom.photo.getBoundingClientRect();
      const scale = rect.width / state.image.width;
      let hit = null;
      let best = 14; // raggio di presa in pixel schermo
      state.points.forEach((point) => {
        const distance = Math.hypot(
          rect.left + point.image.x * scale - event.clientX,
          rect.top + point.image.y * scale - event.clientY
        );
        if (distance < best) {
          best = distance;
          hit = point;
        }
      });
      gesture = { x: event.clientX, y: event.clientY, hit, dragging: false };
      dom.photoStage.setPointerCapture(event.pointerId);
    });
    dom.photoStage.addEventListener('pointermove', (event) => {
      if (!gesture) return;
      const moved = Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y);
      if (gesture.hit && (gesture.dragging || moved > 4)) {
        gesture.dragging = true;
        const position = imageCoordinates(event);
        gesture.hit.image = { x: position.x, y: position.y };
        markStale();
        drawOverlay();
      }
    });
    const finish = (event) => {
      if (!gesture) return;
      const done = gesture;
      gesture = null;
      if (done.dragging) {
        renderTable();
        persist();
        scheduleSolve();
        return;
      }
      if (event.type === 'pointercancel') return;
      if (Math.hypot(event.clientX - done.x, event.clientY - done.y) > 4) return;
      const position = imageCoordinates(event);
      if (position.inside) handlePhotoClick(position);
    };
    dom.photoStage.addEventListener('pointerup', finish);
    dom.photoStage.addEventListener('pointercancel', finish);
  }

  function handlePhotoClick(position) {
    const active = findPoint(state.activeId);
    if (active && (state.reposition || !active.map)) {
      // il punto attivo non è ancora completo (o è in riposizionamento): si sposta
      active.image = { x: position.x, y: position.y };
      if (state.reposition && active.map) {
        state.activeId = null;
        state.reposition = false;
        setStatus(`Punto #${active.id} spostato sulla foto.`, 'success');
      } else {
        setStatus(`Punto #${active.id} spostato. Ora clicca lo stesso dettaglio sulla mappa.`);
      }
    } else {
      const point = { id: state.nextId++, image: { x: position.x, y: position.y }, map: null };
      state.points.push(point);
      state.activeId = point.id;
      state.reposition = false;
      setStatus(`Punto #${point.id} aggiunto. Ora clicca lo stesso dettaglio sulla mappa.`);
    }
    markStale();
    refreshAll();
    persist();
    scheduleSolve();
  }

  function drawOverlay() {
    const canvas = dom.overlay;
    const rect = dom.photo.getBoundingClientRect();
    if (!state.image.width || !rect.width) return;
    const ratio = window.devicePixelRatio || 1;
    const width = Math.round(rect.width * ratio);
    const height = Math.round(rect.height * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    const scale = rect.width / state.image.width;
    const reprojected = new Map();
    if (state.result && !state.resultStale) {
      state.result.points.forEach((item) => reprojected.set(item.id, item));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '600 11px system-ui, "Segoe UI", sans-serif';
    state.points.forEach((point) => {
      const x = point.image.x * scale;
      const y = point.image.y * scale;
      const projected = reprojected.get(point.id);
      if (projected) {
        const px = projected.u * scale;
        const py = projected.v * scale;
        ctx.strokeStyle = COLORS.reprojected;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(px, py);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(px, py, 5, 0, Math.PI * 2);
        ctx.stroke();
      }
      const isActive = point.id === state.activeId;
      ctx.fillStyle = point.map ? COLORS.linked : COLORS.pending;
      ctx.strokeStyle = isActive ? '#ffffff' : 'rgba(2, 6, 23, 0.75)';
      ctx.lineWidth = isActive ? 3 : 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#04122e';
      ctx.fillText(String(point.id), x, y + 0.5);
    });
  }

  // ---------------------------------------------------------------- mappa

  function initMap() {
    const Cesium = window.Cesium;
    if (state.config.cesiumIonToken) Cesium.Ion.defaultAccessToken = state.config.cesiumIonToken;
    if (state.config.googleMapsApiKey) Cesium.GoogleMaps.defaultApiKey = state.config.googleMapsApiKey;
    const viewer = new Cesium.Viewer('map', {
      baseLayer: new Cesium.ImageryLayer(
        new Cesium.OpenStreetMapImageryProvider({ url: 'https://tile.openstreetmap.org/' })
      ),
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
      baseLayerPicker: false,
      geocoder: false,
      timeline: false,
      animation: false,
      sceneModePicker: false,
      navigationHelpButton: false,
      homeButton: false,
      fullscreenButton: false,
      selectionIndicator: false,
      infoBox: false
    });
    state.viewer = viewer;
    viewer.scene.globe.depthTestAgainstTerrain = true;
    viewer.scene.screenSpaceCameraController.minimumZoomDistance = 2;
    // il doppio clic di default "insegue" l'entità: qui confonde soltanto
    viewer.screenSpaceEventHandler.removeInputAction(Cesium.ScreenSpaceEventType.LEFT_DOUBLE_CLICK);
    lookAt(DEFAULT_VIEW.lat, DEFAULT_VIEW.lng, DEFAULT_VIEW.range);
    setupMapInteractions();
    setupSceneModes();
  }

  function lookAt(lat, lng, range) {
    const Cesium = window.Cesium;
    const camera = state.viewer.camera;
    camera.lookAt(
      Cesium.Cartesian3.fromDegrees(lng, lat, 0),
      new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-50), range)
    );
    camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  }

  function flyTo(lat, lng, range) {
    if (!state.viewer) return;
    const Cesium = window.Cesium;
    exitCompare();
    state.viewer.camera.flyToBoundingSphere(
      new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(lng, lat, 0), 1),
      { offset: new Cesium.HeadingPitchRange(0, Cesium.Math.toRadians(-50), range || 1200), duration: 1.2 }
    );
  }

  function flyToPoints() {
    const linked = completePoints();
    if (!linked.length || !state.viewer) return;
    const lat = linked.reduce((acc, point) => acc + point.map.lat, 0) / linked.length;
    const lng = linked.reduce((acc, point) => acc + point.map.lng, 0) / linked.length;
    flyTo(lat, lng, 1500);
  }

  /** Punto 3D sotto il cursore: geometria 3D se c'è, altrimenti terreno o ellissoide. */
  function pickScene(windowPosition) {
    const Cesium = window.Cesium;
    const scene = state.viewer.scene;
    const picked = scene.pick(windowPosition);
    const entity = picked && picked.id instanceof Cesium.Entity ? picked.id : null;
    const pointId = entity && entity.ilPointId !== undefined ? entity.ilPointId : null;
    const isHelper = Boolean(entity && (pointId !== null || entity.ilHelper));
    let cartesian = null;
    if (Cesium.defined(picked) && !isHelper && scene.pickPositionSupported) {
      cartesian = scene.pickPosition(windowPosition);
    }
    const onGeometry = Cesium.defined(cartesian);
    if (!Cesium.defined(cartesian) && scene.globe.show) {
      const ray = state.viewer.camera.getPickRay(windowPosition);
      cartesian = ray ? scene.globe.pick(ray, scene) : null;
    }
    if (!Cesium.defined(cartesian) && scene.globe.show) {
      cartesian = state.viewer.camera.pickEllipsoid(windowPosition, scene.globe.ellipsoid);
    }
    if (!Cesium.defined(cartesian)) return { pointId, position: null };
    const cartographic = Cesium.Cartographic.fromCartesian(cartesian);
    if (!cartographic) return { pointId, position: null };
    return {
      pointId,
      position: {
        lat: Cesium.Math.toDegrees(cartographic.latitude),
        lng: Cesium.Math.toDegrees(cartographic.longitude),
        // sulla mappa piatta il terreno è l'ellissoide: la quota è 0 per definizione,
        // e la mesh del globo introdurrebbe solo decimetri di rumore
        alt: !onGeometry && state.sceneMode === 'map' ? 0 : snapAltitude(cartographic.height)
      }
    };
  }

  /** Quota al centimetro; il rumore numerico attorno allo zero dell'ellissoide diventa 0. */
  function snapAltitude(height) {
    const value = round(height || 0, 2);
    return Math.abs(value) < 0.05 ? 0 : value;
  }

  function setupMapInteractions() {
    const Cesium = window.Cesium;
    const viewer = state.viewer;
    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    let dragging = null;

    handler.setInputAction((event) => {
      if (state.compare) return;
      const pick = pickScene(event.position);
      if (pick.pointId !== null && !state.activeId) return; // clic su un segnaposto esistente
      if (!pick.position) {
        setStatus('Lì non c\'è niente da cliccare: punta sul terreno o su un edificio.', 'error');
        return;
      }
      handleMapClick(pick.position);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    handler.setInputAction((event) => {
      if (state.compare) {
        exitCompare();
        return;
      }
      if (state.tileset || state.activeId) return; // trascinamento solo sulla mappa piatta
      const pick = pickScene(event.position);
      if (pick.pointId === null) return;
      dragging = { id: pick.pointId, moved: false };
      viewer.scene.screenSpaceCameraController.enableInputs = false;
    }, Cesium.ScreenSpaceEventType.LEFT_DOWN);

    handler.setInputAction((event) => {
      if (!dragging) return;
      const point = findPoint(dragging.id);
      const ray = viewer.camera.getPickRay(event.endPosition);
      const cartesian = ray ? viewer.scene.globe.pick(ray, viewer.scene) : null;
      if (!point || !point.map || !Cesium.defined(cartesian)) return;
      const cartographic = Cesium.Cartographic.fromCartesian(cartesian);
      point.map.lat = Cesium.Math.toDegrees(cartographic.latitude);
      point.map.lng = Cesium.Math.toDegrees(cartographic.longitude);
      if (!point.map.altManual) point.map.alt = 0; // si trascina solo sulla mappa piatta
      dragging.moved = true;
      markStale();
      syncMarker(point);
    }, Cesium.ScreenSpaceEventType.MOUSE_MOVE);

    handler.setInputAction(() => {
      if (!dragging) return;
      const moved = dragging.moved;
      dragging = null;
      viewer.scene.screenSpaceCameraController.enableInputs = true;
      if (moved) {
        refreshAll();
        persist();
        scheduleSolve();
      }
    }, Cesium.ScreenSpaceEventType.LEFT_UP);

    handler.setInputAction(() => exitCompare(), Cesium.ScreenSpaceEventType.WHEEL);
    handler.setInputAction(() => exitCompare(), Cesium.ScreenSpaceEventType.RIGHT_DOWN);
    handler.setInputAction(() => exitCompare(), Cesium.ScreenSpaceEventType.MIDDLE_DOWN);
    handler.setInputAction(() => exitCompare(), Cesium.ScreenSpaceEventType.PINCH_START);
  }

  function handleMapClick(position) {
    const point = findPoint(state.activeId);
    if (!point) {
      setStatus(
        state.image.width ? 'Clicca prima un punto sulla foto, poi il suo corrispondente sulla mappa.' : 'Carica prima una foto.',
        'error'
      );
      return;
    }
    const keepAltitude = point.map && point.map.altManual;
    point.map = {
      lat: position.lat,
      lng: position.lng,
      alt: keepAltitude ? point.map.alt : position.alt,
      altManual: Boolean(keepAltitude)
    };
    state.activeId = null;
    state.reposition = false;
    syncMarker(point);
    markStale();
    refreshAll();
    persist();
    const missing = MIN_POINTS - completePoints().length;
    setStatus(
      missing > 0
        ? `Punto #${point.id} abbinato. Ne ${missing === 1 ? 'manca ancora 1' : `mancano ancora ${missing}`} per la prima stima.`
        : `Punto #${point.id} abbinato.`,
      'success'
    );
    scheduleSolve();
  }

  function syncMarker(point) {
    if (!state.viewer) return;
    const Cesium = window.Cesium;
    let marker = state.markers.get(point.id);
    if (!point.map) {
      if (marker) {
        state.viewer.entities.remove(marker);
        state.markers.delete(point.id);
      }
      return;
    }
    const position = Cesium.Cartesian3.fromDegrees(point.map.lng, point.map.lat, point.map.alt);
    if (!marker) {
      marker = state.viewer.entities.add({
        position,
        point: {
          pixelSize: 14,
          color: Cesium.Color.fromCssColorString(COLORS.pending),
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        },
        label: {
          text: `#${point.id}`,
          font: '600 14px system-ui, sans-serif',
          pixelOffset: new Cesium.Cartesian2(0, -18),
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.fromCssColorString('#020617'),
          outlineWidth: 3,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          disableDepthTestDistance: Number.POSITIVE_INFINITY
        }
      });
      marker.ilPointId = point.id;
      state.markers.set(point.id, marker);
    } else {
      marker.position = position;
    }
  }

  function removeAllMarkers() {
    if (state.viewer) state.markers.forEach((marker) => state.viewer.entities.remove(marker));
    state.markers.clear();
    clearResultHelpers();
  }

  // -- navigazione a pulsanti (comoda su touch o trackpad)

  function orbit(headingDelta, pitchDelta) {
    const Cesium = window.Cesium;
    const viewer = state.viewer;
    if (!viewer) return;
    exitCompare();
    const canvas = viewer.scene.canvas;
    const center = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
    const ray = viewer.camera.getPickRay(center);
    const target =
      (ray && viewer.scene.globe.show && viewer.scene.globe.pick(ray, viewer.scene)) ||
      viewer.camera.pickEllipsoid(center, viewer.scene.globe.ellipsoid);
    if (!Cesium.defined(target)) {
      viewer.camera.lookRight(Cesium.Math.toRadians(headingDelta));
      viewer.camera.lookUp(Cesium.Math.toRadians(pitchDelta));
      return;
    }
    const range = Cesium.Cartesian3.distance(viewer.camera.positionWC, target);
    const heading = viewer.camera.heading + Cesium.Math.toRadians(headingDelta);
    const pitch = clamp(viewer.camera.pitch + Cesium.Math.toRadians(pitchDelta), Cesium.Math.toRadians(-89), Cesium.Math.toRadians(-3));
    viewer.camera.lookAt(target, new Cesium.HeadingPitchRange(heading, pitch, range));
    viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
  }

  function zoomMap(direction) {
    const viewer = state.viewer;
    if (!viewer) return;
    exitCompare();
    const amount = Math.max(5, viewer.camera.positionCartographic.height * 0.3);
    if (direction > 0) viewer.camera.zoomIn(amount);
    else viewer.camera.zoomOut(amount);
  }

  // -- ricerca luoghi

  async function handleSearch(event) {
    event.preventDefault();
    const query = dom.searchInput.value.trim();
    if (!query) return;
    const coordinates = query.match(/^\s*(-?\d+(?:[.,]\d+)?)\s*[,;\s]\s*(-?\d+(?:[.,]\d+)?)\s*$/);
    if (coordinates) {
      const lat = Number(coordinates[1].replace(',', '.'));
      const lng = Number(coordinates[2].replace(',', '.'));
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) {
        flyTo(lat, lng, 1200);
        setStatus(`Mappa centrata su ${lat.toFixed(5)}, ${lng.toFixed(5)}.`);
        return;
      }
    }
    setStatus(`Cerco «${query}»…`);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`;
      const response = await fetch(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const results = await response.json();
      if (!results.length) {
        setStatus(`Nessun risultato per «${query}».`, 'error');
        return;
      }
      const place = results[0];
      flyTo(Number(place.lat), Number(place.lon), 1500);
      setStatus(`Trovato: ${place.display_name}`, 'success');
    } catch (error) {
      setStatus('Ricerca non riuscita. Puoi sempre inserire le coordinate come «lat, lng».', 'error');
    }
  }

  // -- tipi di scena 3D

  function setupSceneModes() {
    const hasIon = Boolean(state.config.cesiumIonToken);
    const hasGoogle = Boolean(state.config.googleMapsApiKey);
    const modes = [['map', 'Mappa piatta (OpenStreetMap)']];
    if (hasIon) modes.push(['osm3d', 'Terreno + edifici OSM']);
    if (hasIon || hasGoogle) modes.push(['photo', 'Fotorealistica (Google 3D)']);
    if (modes.length === 1) return;
    modes.forEach(([value, label]) => dom.sceneMode.append(el('option', { value }, label)));
    dom.sceneMode.hidden = false;
    let preferred = modes[modes.length - 1][0];
    try {
      const stored = localStorage.getItem(SCENE_KEY);
      if (modes.some(([value]) => value === stored)) preferred = stored;
    } catch (error) {
      /* storage non disponibile */
    }
    dom.sceneMode.value = preferred;
    dom.sceneMode.addEventListener('change', () => applySceneMode(dom.sceneMode.value, true));
    applySceneMode(preferred, false);
  }

  async function applySceneMode(mode, announce) {
    const Cesium = window.Cesium;
    const viewer = state.viewer;
    const scene = viewer.scene;
    exitCompare();
    if (state.tileset) {
      scene.primitives.remove(state.tileset);
      state.tileset = null;
    }
    scene.globe.show = true;
    viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
    state.sceneMode = 'map';
    const labels = { map: '(OpenStreetMap)', osm3d: '(terreno + edifici OSM)', photo: '(fotorealistica Google)' };
    try {
      if (mode === 'osm3d') {
        scene.setTerrain(Cesium.Terrain.fromWorldTerrain());
        state.tileset = scene.primitives.add(await Cesium.createOsmBuildingsAsync());
      } else if (mode === 'photo') {
        const tileset = await Cesium.createGooglePhotorealistic3DTileset();
        state.tileset = scene.primitives.add(tileset);
        scene.globe.show = false;
      }
      state.sceneMode = mode;
      try {
        localStorage.setItem(SCENE_KEY, mode);
      } catch (error) {
        /* storage non disponibile */
      }
      if (announce) {
        setStatus(
          state.points.some((point) => point.map)
            ? 'Scena cambiata. Attenzione: le quote dei punti già presi si riferiscono alla scena precedente, ricontrollale.'
            : 'Scena cambiata.'
        );
      }
    } catch (error) {
      console.error('Scena 3D non disponibile', error);
      if (state.tileset) scene.primitives.remove(state.tileset);
      state.tileset = null;
      scene.globe.show = true;
      viewer.terrainProvider = new Cesium.EllipsoidTerrainProvider();
      dom.sceneMode.value = 'map';
      setStatus('Impossibile caricare la scena 3D richiesta (token non valido o rete assente): resto sulla mappa piatta.', 'error');
    }
    dom.mapSubtitle.textContent = labels[state.sceneMode];
  }

  // ------------------------------------------------------- modelli GLB

  async function handleModelSubmit(event) {
    event.preventDefault();
    const Cesium = window.Cesium;
    const file = dom.modelFile.files && dom.modelFile.files[0];
    const lat = Number(dom.modelLat.value);
    const lng = Number(dom.modelLng.value);
    if (!file || !state.viewer) return;
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      setStatus('Inserisci coordinate valide per il modello 3D.', 'error');
      return;
    }
    let check;
    try {
      check = window.ModelCheck.inspect(await file.arrayBuffer());
    } catch (error) {
      check = { ok: false, reason: 'Impossibile leggere il file.' };
    }
    if (!check.ok) {
      setStatus(`Modello «${file.name}» non importato. ${check.reason}`, 'error');
      return;
    }
    const entry = {
      id: state.nextModelId++,
      name: dom.modelName.value.trim() || file.name,
      lat,
      lng,
      alt: Number(dom.modelAlt.value) || 0,
      scale: Math.max(0.01, Number(dom.modelScale.value) || 1),
      heading: Number(dom.modelHeading.value) || 0,
      url: URL.createObjectURL(file)
    };
    const position = Cesium.Cartesian3.fromDegrees(entry.lng, entry.lat, entry.alt);
    entry.entity = state.viewer.entities.add({
      name: entry.name,
      position,
      orientation: Cesium.Transforms.headingPitchRollQuaternion(
        position,
        new Cesium.HeadingPitchRoll(Cesium.Math.toRadians(entry.heading), 0, 0)
      ),
      model: { uri: entry.url, scale: entry.scale }
    });
    state.models.set(entry.id, entry);
    renderModelList();
    dom.modelFile.value = '';
    dom.modelName.value = '';
    flyTo(entry.lat, entry.lng, 600);
    setStatus(`Modello «${entry.name}» aggiunto. Se non lo vedi, controlla scala e quota.`, 'success');
  }

  function removeModel(id) {
    const entry = state.models.get(id);
    if (!entry) return;
    state.viewer.entities.remove(entry.entity);
    URL.revokeObjectURL(entry.url);
    state.models.delete(id);
    renderModelList();
  }

  function renderModelList() {
    dom.modelList.replaceChildren();
    dom.modelList.dataset.empty = state.models.size ? 'false' : 'true';
    if (!state.models.size) {
      dom.modelList.append(el('p', { class: 'model-empty' }, 'Nessun modello caricato.'));
      return;
    }
    state.models.forEach((entry) => {
      dom.modelList.append(
        el('div', { class: 'model-list__item' }, [
          el('div', {}, [
            el('strong', {}, entry.name),
            el(
              'div',
              { class: 'model-meta' },
              `Lat ${entry.lat.toFixed(5)} · Lng ${entry.lng.toFixed(5)} · Quota ${entry.alt.toFixed(1)} m · Scala ${entry.scale}`
            )
          ]),
          el('button', { type: 'button', dataset: { modelRemove: String(entry.id) } }, 'Rimuovi')
        ])
      );
    });
  }

  function useMapCenterForModel() {
    const Cesium = window.Cesium;
    const viewer = state.viewer;
    if (!viewer) return;
    const canvas = viewer.scene.canvas;
    const pick = pickScene(new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2));
    if (!pick.position) {
      setStatus('Il centro della mappa non inquadra il terreno.', 'error');
      return;
    }
    dom.modelLat.value = pick.position.lat.toFixed(6);
    dom.modelLng.value = pick.position.lng.toFixed(6);
    dom.modelAlt.value = pick.position.alt.toFixed(1);
  }

  // --------------------------------------------------------------- tabella

  function renderTable() {
    dom.matchesBody.replaceChildren();
    const hasPoints = state.points.length > 0;
    dom.matchesTable.hidden = !hasPoints;
    dom.emptyState.hidden = hasPoints;
    const errors = new Map();
    let worst = null;
    if (state.result && !state.resultStale) {
      state.result.points.forEach((item) => {
        errors.set(item.id, item.error);
        if (!worst || item.error > worst.error) worst = item;
      });
    }
    const flagWorst = worst && state.result.warnings.includes('HIGH_ERROR');
    state.points.forEach((point) => {
      const active = point.id === state.activeId;
      const row = el('tr', { dataset: { id: String(point.id) }, class: active ? 'is-active' : '' });
      row.append(el('td', {}, el('span', { class: 'badge' }, point.id)));
      row.append(el('td', {}, `${point.image.x.toFixed(0)}, ${point.image.y.toFixed(0)}`));
      row.append(
        el(
          'td',
          {},
          point.map
            ? `${point.map.lat.toFixed(6)}, ${point.map.lng.toFixed(6)}`
            : el('span', { class: 'secondary' }, active ? 'Clicca sulla mappa…' : 'Non abbinato')
        )
      );
      row.append(
        el(
          'td',
          {},
          point.map
            ? el('input', {
                type: 'number',
                class: 'altitude-input',
                step: '0.1',
                value: String(point.map.alt),
                'aria-label': `Quota del punto ${point.id} in metri`,
                dataset: { id: String(point.id) }
              })
            : '–'
        )
      );
      const error = errors.get(point.id);
      row.append(
        el(
          'td',
          { class: flagWorst && worst.id === point.id ? 'error-cell is-worst' : 'error-cell' },
          error === undefined ? '–' : `${error.toFixed(1)} px`
        )
      );
      row.append(
        el('td', { class: 'row-actions' }, [
          el(
            'button',
            { type: 'button', dataset: { action: 'reposition', id: String(point.id) } },
            active ? 'Annulla' : 'Riposiziona'
          ),
          el('button', { type: 'button', dataset: { action: 'remove', id: String(point.id) } }, 'Rimuovi')
        ])
      );
      dom.matchesBody.append(row);
    });
  }

  function handleTableClick(event) {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const id = Number(button.dataset.id);
    const point = findPoint(id);
    if (!point) return;
    if (button.dataset.action === 'remove') {
      state.points = state.points.filter((item) => item.id !== id);
      point.map = null;
      syncMarker(point);
      if (state.activeId === id) {
        state.activeId = null;
        state.reposition = false;
      }
      markStale();
      refreshAll();
      persist();
      setStatus(`Punto #${id} rimosso.`);
      scheduleSolve();
      return;
    }
    if (state.activeId === id) {
      state.activeId = null;
      state.reposition = false;
      setStatus('Riposizionamento annullato.');
    } else {
      state.activeId = id;
      state.reposition = true;
      setStatus(`Punto #${id}: clicca la nuova posizione sulla foto oppure sulla mappa.`);
    }
    refreshAll();
  }

  function handleAltitudeChange(event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.classList.contains('altitude-input')) return;
    const point = findPoint(Number(input.dataset.id));
    const value = Number(input.value);
    if (!point || !point.map || input.value.trim() === '' || !Number.isFinite(value)) {
      if (point && point.map) input.value = String(point.map.alt);
      return;
    }
    point.map.alt = value;
    point.map.altManual = true;
    syncMarker(point);
    markStale();
    persist();
    scheduleSolve();
  }

  function clearPoints(silent) {
    removeAllMarkers();
    state.points = [];
    state.nextId = 1;
    state.activeId = null;
    state.reposition = false;
    state.result = null;
    exitCompare();
    refreshAll();
    persist();
    if (!silent) setStatus('Tutti i punti sono stati cancellati.');
  }

  // ------------------------------------------------------------- calcolo

  function markStale() {
    if (state.result) state.resultStale = true;
  }

  function scheduleSolve() {
    clearTimeout(state.solveTimer);
    state.solveTimer = setTimeout(() => solve(false), 60);
  }

  function updateSolveAvailability() {
    const ready = completePoints().length;
    const hasImage = state.image.width > 0;
    dom.solve.disabled = !hasImage || ready < MIN_POINTS;
    if (!hasImage) {
      dom.solveHint.textContent = state.points.length ? 'Carica la foto a cui si riferiscono i punti.' : 'Carica una foto per iniziare.';
    } else if (ready < MIN_POINTS) {
      const missing = MIN_POINTS - ready;
      dom.solveHint.textContent = `${ready} di ${MIN_POINTS} corrispondenze: ne ${missing === 1 ? 'manca 1' : `mancano ${missing}`}.`;
    } else {
      dom.solveHint.textContent = `${ready} corrispondenze. La posa si aggiorna da sola a ogni modifica.`;
    }
  }

  function solve(manual) {
    clearTimeout(state.solveTimer);
    const usable = completePoints();
    if (!state.image.width || usable.length < MIN_POINTS) {
      state.result = null;
      renderResult();
      if (manual) setStatus(`Servono almeno ${MIN_POINTS} corrispondenze complete e una foto caricata.`, 'error');
      return;
    }
    const fov = clamp(Number(dom.fovInput.value) || DEFAULT_FOV, 5, 150);
    try {
      state.result = window.PoseSolver.solvePose({
        points: usable.map((point) => ({
          id: point.id,
          u: point.image.x,
          v: point.image.y,
          lat: point.map.lat,
          lng: point.map.lng,
          alt: point.map.alt
        })),
        width: state.image.width,
        height: state.image.height,
        focalPx: window.PoseSolver.focalFromFov(fov, state.image.width),
        estimateFocal: dom.estimateFocal.checked
      });
      state.resultStale = false;
      renderResult();
      persist();
      if (manual || !state.activeId) {
        const bad = state.result.warnings.includes('HIGH_ERROR');
        setStatus(
          bad
            ? 'Posa calcolata, ma i punti non tornano fra loro: controlla gli avvisi qui sotto.'
            : `Posa stimata con errore medio di ${state.result.meanError.toFixed(1)} px.`,
          bad ? 'error' : 'success'
        );
      }
    } catch (error) {
      state.result = null;
      renderResult();
      const known = error instanceof window.PoseSolver.PoseError;
      if (!known) console.error(error);
      setStatus(known ? error.message : 'Errore imprevisto nel calcolo della posa.', 'error');
    }
  }

  function formatMeters(value) {
    if (value >= 1000) return `${(value / 1000).toFixed(1)} km`;
    return value >= 10 ? `${value.toFixed(0)} m` : `${value.toFixed(1)} m`;
  }

  const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];

  function renderResult() {
    const result = state.result;
    clearResultHelpers();
    dom.resultsCard.hidden = !result;
    if (!result) {
      exitCompare();
      renderTable();
      drawOverlay();
      return;
    }
    const camera = result.camera;
    dom.resultLat.textContent = `${camera.lat.toFixed(6)}°`;
    dom.resultLng.textContent = `${camera.lng.toFixed(6)}°`;
    dom.resultAlt.textContent = `${camera.alt.toFixed(1)} m`;
    dom.resultSigma.textContent = result.sigma
      ? `± ${formatMeters(result.sigma.horizontal)} (quota ± ${formatMeters(result.sigma.vertical)})`
      : 'non stimabile con così pochi punti';
    dom.resultHeading.textContent = `${camera.heading.toFixed(1)}° (${COMPASS[Math.round(camera.heading / 45) % 8]})`;
    dom.resultPitch.textContent = `${camera.pitch.toFixed(1)}° ${camera.pitch >= 0 ? 'verso l\'alto' : 'verso il basso'}`;
    dom.resultRoll.textContent = `${(Math.abs(camera.roll) < 0.05 ? 0 : camera.roll).toFixed(1)}°`;
    dom.resultFov.textContent = `${result.hfov.toFixed(1)}° × ${result.vfov.toFixed(1)}° (${result.focal35mm.toFixed(0)} mm eq.${result.focalEstimated ? ', stimato' : ''})`;
    dom.resultReproj.textContent = `${result.meanError.toFixed(1)} px medio · ${result.rms.toFixed(1)} px RMS`;
    dom.openInMaps.href = `https://www.openstreetmap.org/?mlat=${camera.lat.toFixed(6)}&mlon=${camera.lng.toFixed(6)}#map=18/${camera.lat.toFixed(6)}/${camera.lng.toFixed(6)}`;
    dom.resultWarnings.replaceChildren(
      ...result.warnings.filter((code) => WARNING_TEXT[code]).map((code) => el('li', {}, WARNING_TEXT[code]))
    );
    if (state.sceneMode === 'map' && camera.alt < -5) {
      dom.resultWarnings.append(
        el('li', {}, 'La fotocamera risulta sotto il livello della mappa: le quote dei punti sono probabilmente sbagliate (sulla mappa piatta valgono tutte 0 finché non le correggi a mano).')
      );
    }
    dom.resultWarnings.hidden = !dom.resultWarnings.children.length;
    drawResultHelpers();
    renderTable();
    drawOverlay();
    if (state.compare) enterCompare(false);
  }

  function clearResultHelpers() {
    if (state.viewer) state.helpers.forEach((entity) => state.viewer.entities.remove(entity));
    state.helpers = [];
  }

  /** Disegna sulla mappa la fotocamera stimata e la piramide del suo campo visivo. */
  function drawResultHelpers() {
    const Cesium = window.Cesium;
    const result = state.result;
    if (!state.viewer || !result) return;
    const position = Cesium.Cartesian3.fromArray(result.ecef.position);
    const direction = Cesium.Cartesian3.fromArray(result.ecef.direction);
    const up = Cesium.Cartesian3.fromArray(result.ecef.up);
    const right = Cesium.Cartesian3.fromArray(result.ecef.right);
    const reach = Math.max(...result.points.map((point) => point.distance)) * 1.05;
    const halfW = state.image.width / 2 / result.focalPx;
    const halfH = state.image.height / 2 / result.focalPx;
    const corner = (sx, sy) => {
      const ray = Cesium.Cartesian3.clone(direction);
      Cesium.Cartesian3.add(ray, Cesium.Cartesian3.multiplyByScalar(right, sx * halfW, new Cesium.Cartesian3()), ray);
      Cesium.Cartesian3.add(ray, Cesium.Cartesian3.multiplyByScalar(up, sy * halfH, new Cesium.Cartesian3()), ray);
      return Cesium.Cartesian3.add(position, Cesium.Cartesian3.multiplyByScalar(ray, reach, ray), new Cesium.Cartesian3());
    };
    const corners = [corner(-1, 1), corner(1, 1), corner(1, -1), corner(-1, -1)];
    const color = Cesium.Color.fromCssColorString(COLORS.camera);
    const material = new Cesium.PolylineDashMaterialProperty({ color: color.withAlpha(0.9), dashLength: 12 });
    const add = (definition) => {
      const entity = state.viewer.entities.add(definition);
      entity.ilHelper = true;
      state.helpers.push(entity);
    };
    corners.forEach((target) => {
      add({ polyline: { positions: [position, target], width: 2, material, arcType: Cesium.ArcType.NONE } });
    });
    add({
      polyline: { positions: corners.concat(corners[0]), width: 2, material: color.withAlpha(0.9), arcType: Cesium.ArcType.NONE }
    });
    add({
      position,
      point: {
        pixelSize: 16,
        color,
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY
      },
      label: {
        text: 'Fotocamera',
        font: '600 14px system-ui, sans-serif',
        pixelOffset: new Cesium.Cartesian2(0, -20),
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.fromCssColorString('#020617'),
        outlineWidth: 3,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        disableDepthTestDistance: Number.POSITIVE_INFINITY
      }
    });
  }

  // ------------------------------------------- confronto foto / scena 3D

  /** Dimensiona la foto sovrapposta e il campo visivo di Cesium perché coincidano. */
  function layoutCompare() {
    const Cesium = window.Cesium;
    const result = state.result;
    if (!state.compare || !result) return;
    const canvas = state.viewer.scene.canvas;
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    const scale = Math.min(cw / state.image.width, ch / state.image.height);
    dom.comparePhoto.style.width = `${state.image.width * scale}px`;
    dom.comparePhoto.style.height = `${state.image.height * scale}px`;
    const focalOnCanvas = result.focalPx * scale;
    const fov = 2 * Math.atan(Math.max(cw, ch) / (2 * focalOnCanvas));
    state.viewer.camera.frustum.fov = clamp(fov, Cesium.Math.toRadians(1), Cesium.Math.toRadians(175));
  }

  function enterCompare(animate) {
    const Cesium = window.Cesium;
    const result = state.result;
    if (!result || !state.viewer) return;
    state.compare = true;
    dom.comparePhoto.src = state.image.url;
    dom.comparePhoto.hidden = false;
    dom.compareBar.hidden = false;
    dom.comparePhoto.style.opacity = String(1 - Number(dom.compareOpacity.value) / 100);
    state.helpers.forEach((entity) => {
      entity.show = false;
    });
    layoutCompare();
    const view = {
      destination: Cesium.Cartesian3.fromArray(result.ecef.position),
      orientation: {
        direction: Cesium.Cartesian3.fromArray(result.ecef.direction),
        up: Cesium.Cartesian3.fromArray(result.ecef.up)
      }
    };
    if (animate) state.viewer.camera.flyTo({ ...view, duration: 1.2 });
    else state.viewer.camera.setView(view);
  }

  function exitCompare() {
    if (!state.compare) return;
    state.compare = false;
    dom.comparePhoto.hidden = true;
    dom.compareBar.hidden = true;
    state.helpers.forEach((entity) => {
      entity.show = true;
    });
    if (state.viewer) state.viewer.camera.frustum.fov = window.Cesium.Math.toRadians(60);
  }

  // ---------------------------------------------------------------- avvio

  function refreshAll() {
    renderTable();
    drawOverlay();
    updateSolveAvailability();
    dom.resultsCard.classList.toggle('is-stale', Boolean(state.result && state.resultStale));
  }

  function cacheDom() {
    [
      'statusBanner', 'statusLabel', 'statusMessage', 'imageInput', 'imageInfo', 'imageWrapper', 'photoStage', 'photo',
      'photoZoomIn', 'photoZoomOut', 'photoZoomFit', 'mapSubtitle', 'searchForm', 'searchInput', 'sceneMode',
      'comparePhoto', 'compareBar', 'compareOpacity', 'compareExit', 'zoomIn', 'zoomOut', 'tiltUp', 'tiltDown',
      'rotateLeft', 'rotateRight', 'resetView', 'modelForm', 'modelName', 'modelFile', 'modelLat', 'modelLng',
      'modelAlt', 'modelScale', 'modelHeading', 'modelUseCenter', 'clearModels', 'modelList', 'exportSession',
      'importSession', 'importFile', 'clearPoints', 'emptyState', 'matchesTable', 'matchesBody', 'estimateFocal',
      'fovInput', 'focalHint', 'solveHint', 'resultsCard', 'viewFromCamera', 'copyCoordinates', 'openInMaps',
      'resultLat', 'resultLng', 'resultAlt', 'resultSigma', 'resultHeading', 'resultPitch', 'resultRoll',
      'resultFov', 'resultReproj', 'resultWarnings'
    ].forEach((id) => {
      dom[id] = $(id);
    });
    dom.overlay = $('photoOverlay');
    dom.placeholder = $('photoPlaceholder');
    dom.solve = $('solveButton');
  }

  function bindEvents() {
    dom.imageInput.addEventListener('change', () => {
      handleImageSelection(dom.imageInput.files[0]);
      dom.imageInput.value = '';
    });
    dom.photo.addEventListener('load', handleImageLoaded);
    dom.photo.addEventListener('error', () => {
      if (dom.photo.getAttribute('src')) setStatus('Il browser non riesce a leggere questa immagine.', 'error');
    });
    // trascina una foto direttamente sul riquadro
    dom.imageWrapper.addEventListener('dragover', (event) => event.preventDefault());
    dom.imageWrapper.addEventListener('drop', (event) => {
      event.preventDefault();
      handleImageSelection(event.dataTransfer.files[0]);
    });
    dom.photoZoomIn.addEventListener('click', () => zoomPhoto(1.5));
    dom.photoZoomOut.addEventListener('click', () => zoomPhoto(1 / 1.5));
    dom.photoZoomFit.addEventListener('click', () => zoomPhoto(0));
    setupPhotoInteractions();
    new ResizeObserver(() => {
      drawOverlay();
      layoutCompare();
    }).observe(dom.photoStage);
    window.addEventListener('resize', () => {
      layoutPhoto();
      layoutCompare();
    });

    dom.searchForm.addEventListener('submit', handleSearch);
    dom.zoomIn.addEventListener('click', () => zoomMap(1));
    dom.zoomOut.addEventListener('click', () => zoomMap(-1));
    dom.tiltUp.addEventListener('click', () => orbit(0, 8));
    dom.tiltDown.addEventListener('click', () => orbit(0, -8));
    dom.rotateLeft.addEventListener('click', () => orbit(-15, 0));
    dom.rotateRight.addEventListener('click', () => orbit(15, 0));
    dom.resetView.addEventListener('click', () => {
      const linked = completePoints();
      if (linked.length) flyToPoints();
      else flyTo(DEFAULT_VIEW.lat, DEFAULT_VIEW.lng, DEFAULT_VIEW.range);
    });

    dom.modelForm.addEventListener('submit', handleModelSubmit);
    dom.modelUseCenter.addEventListener('click', useMapCenterForModel);
    dom.clearModels.addEventListener('click', () => Array.from(state.models.keys()).forEach(removeModel));
    dom.modelList.addEventListener('click', (event) => {
      const button = event.target.closest('[data-model-remove]');
      if (button) removeModel(Number(button.dataset.modelRemove));
    });

    dom.matchesBody.addEventListener('click', handleTableClick);
    dom.matchesBody.addEventListener('change', handleAltitudeChange);
    dom.clearPoints.addEventListener('click', () => {
      if (state.points.length && confirm('Cancellare tutti i punti?')) clearPoints(false);
    });
    dom.exportSession.addEventListener('click', exportSession);
    dom.importSession.addEventListener('click', () => dom.importFile.click());
    dom.importFile.addEventListener('change', () => {
      if (dom.importFile.files[0]) importSession(dom.importFile.files[0]);
      dom.importFile.value = '';
    });

    const settingsChanged = () => {
      markStale();
      persist();
      scheduleSolve();
    };
    dom.estimateFocal.addEventListener('change', settingsChanged);
    dom.fovInput.addEventListener('change', () => {
      state.focalSource = 'user';
      settingsChanged();
    });
    dom.solve.addEventListener('click', () => solve(true));

    dom.viewFromCamera.addEventListener('click', () => {
      enterCompare(true);
      $('mapContainer').scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    dom.compareExit.addEventListener('click', exitCompare);
    dom.compareOpacity.addEventListener('input', () => {
      dom.comparePhoto.style.opacity = String(1 - Number(dom.compareOpacity.value) / 100);
    });
    dom.copyCoordinates.addEventListener('click', async () => {
      if (!state.result) return;
      const text = `${state.result.camera.lat.toFixed(6)}, ${state.result.camera.lng.toFixed(6)}`;
      try {
        await navigator.clipboard.writeText(text);
        setStatus(`Coordinate copiate: ${text}`, 'success');
      } catch (error) {
        setStatus(`Copia non permessa dal browser. Coordinate: ${text}`, 'error');
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (state.compare) exitCompare();
      else if (state.activeId && state.reposition) {
        state.activeId = null;
        state.reposition = false;
        refreshAll();
      }
    });
  }

  /** Inoltra errori e avvisi del browser al server (solo se abilitato lato server). */
  function setupRemoteLog() {
    const send = (level, parts) => {
      const message = parts
        .map((part) => (part instanceof Error ? `${part.name}: ${part.message}` : typeof part === 'string' ? part : JSON.stringify(part)))
        .join(' ');
      fetch('/api/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ level, message }),
        keepalive: true
      }).catch(() => {});
    };
    ['warn', 'error'].forEach((level) => {
      const original = console[level].bind(console);
      console[level] = (...args) => {
        original(...args);
        try {
          send(level, args);
        } catch (error) {
          /* il log remoto non deve mai rompere l'app */
        }
      };
    });
    window.addEventListener('error', (event) => send('error', [event.message, `${event.filename}:${event.lineno}`]));
    window.addEventListener('unhandledrejection', (event) => send('error', ['Promise rifiutata:', String(event.reason)]));
  }

  async function init() {
    cacheDom();
    window.ThemeManager.init();
    try {
      localStorage.setItem('__il_test__', '1');
      localStorage.removeItem('__il_test__');
      state.storage = true;
    } catch (error) {
      state.storage = false;
    }
    try {
      const response = await fetch('/api/config', { cache: 'no-store' });
      if (response.ok) state.config = await response.json();
    } catch (error) {
      state.config = {}; // pagina aperta senza server: si prosegue con la mappa piatta
    }
    if (state.config.clientLog) setupRemoteLog();
    bindEvents();
    dom.modelLat.value = DEFAULT_VIEW.lat.toFixed(6);
    dom.modelLng.value = DEFAULT_VIEW.lng.toFixed(6);
    renderModelList();
    if (!window.Cesium) {
      setStatus('La mappa 3D non si è caricata: avvia l\'app con «npm start» dopo «npm install».', 'error');
      refreshAll();
      return;
    }
    try {
      initMap();
    } catch (error) {
      console.error(error);
      setStatus('Impossibile avviare la mappa 3D: il browser deve supportare WebGL.', 'error');
      refreshAll();
      return;
    }
    refreshAll();
    restoreSession();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  // appiglio per test automatici e debug da console
  window.ImageLocalizator = { state, solve, loadSession, serializeSession };
})();
