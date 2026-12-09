# Image Localizator

Scopri **da dove è stata scattata una foto**. Abbini a mano alcuni punti riconoscibili tra la foto e una mappa 3D; il tool calcola posizione, direzione, inclinazione e campo visivo della fotocamera, e ti fa guardare la scena 3D esattamente da lì, con la foto sovrapposta, per verificare che il risultato torni.

La foto non lascia mai il browser: il server serve solo i file dell'app.

## Avvio

Serve Node.js 20.12 o successivo.

```bash
npm install
```

```bash
npm start
```

Poi apri <http://localhost:3000>.

## Come si usa

1. **Carica la foto.** Se contiene coordinate GPS la mappa si sposta lì; se dichiara la focale (EXIF), il campo visivo viene impostato da solo.
2. **Clicca un dettaglio sulla foto**, poi **lo stesso dettaglio sulla mappa**: lo spigolo di un edificio, un incrocio, la base di un monumento. Ripeti.
3. Da **4 corrispondenze** in su la posa viene calcolata e si aggiorna a ogni modifica. Con 6 o più punti, sparsi nell'inquadratura e a quote diverse, il risultato diventa affidabile.
4. **Controlla.** La colonna «Errore» dice di quanti pixel ogni punto si discosta dalla posa stimata: un valore molto più alto degli altri indica un abbinamento sbagliato. «Guarda dalla fotocamera» porta la mappa nel punto di scatto con la foto in trasparenza.

I punti si correggono trascinandoli sulla foto, con «Riposiziona», oppure modificando la quota a mano. La sessione si salva da sola nel browser e si può esportare e reimportare come JSON.

## Scena 3D: perché serve un token

La precisione dipende da quanto è fedele la scena su cui clicchi.

| Scena | Cosa serve | Cosa offre |
| --- | --- | --- |
| Mappa piatta | niente | Solo punti a terra, tutti a quota 0. Funziona, ma è il caso più debole: le quote vanno corrette a mano. |
| Terreno + edifici OSM | `CESIUM_ION_TOKEN` | Terreno reale ed edifici come volumi estrusi. I monumenti sono scatoloni. |
| Fotorealistica Google 3D | `CESIUM_ION_TOKEN` oppure `GOOGLE_MAPS_API_KEY` | Fotogrammetria reale: si può cliccare qualsiasi dettaglio alla quota giusta. È la scelta consigliata. |

Copia `.env.example` in `.env` e inserisci il token. Senza token puoi comunque importare un modello GLB/GLTF e posizionarlo sulla mappa.

I token finiscono nel browser di chi usa l'app: limita scope e domini dai pannelli di Cesium ion e Google Cloud.

## Come funziona il calcolo

Tutto sta in [`public/js/pose.js`](public/js/pose.js), senza dipendenze:

1. i punti vengono portati in un riferimento locale in metri (est, nord, su) centrato sulla scena;
2. una prima stima arriva dalla DLT normalizzata (almeno 6 punti non complanari) oppure dall'omografia del piano, quando i punti stanno tutti a terra;
3. un raffinamento Levenberg–Marquardt minimizza l'errore di riproiezione su posizione, rotazione e, se richiesto, focale;
4. dai residui si ricava l'incertezza sulla posizione.

Ipotesi: pixel quadrati, punto principale al centro dell'immagine, nessuna distorsione dell'obiettivo.

## Limiti da conoscere

- **Punti tutti a terra:** la focale è poco vincolata, quindi distanza e zoom si confondono. Inserisci il campo visivo reale e disattiva «Stima la focale», oppure aggiungi punti in quota.
- **Foto ritagliate o zoomate in digitale:** la focale EXIF non vale più; riattiva la stima.
- **Grandangoli spinti e action cam:** la distorsione non è modellata, l'errore cresce verso i bordi.
- **Le quote sono ellissoidiche** (WGS84), non sul livello del mare: la differenza può arrivare a decine di metri a seconda della zona.
- L'incertezza mostrata riflette solo la coerenza dei tuoi clic: non vede gli errori della scena 3D.

## Sviluppo

```bash
npm test
```

Esegue i test del solver su scene sintetiche con posa nota, del lettore EXIF e del server.

```bash
npm run dev
```

Avvia il server con riavvio automatico.

| File | Ruolo |
| --- | --- |
| `server.js` | Server Express: file statici, Cesium da `node_modules`, `/api/config` |
| `public/js/pose.js` | Stima della posa |
| `public/js/exif.js` | Lettura di focale e GPS dai JPEG |
| `public/js/app.js` | Interfaccia: foto, mappa, tabella, risultati |
| `public/js/theme.js` | Temi |
