# Timeline Bridge

Web app che converte i progetti **Adobe Premiere Pro (`.prproj`)** in **XMEML v4 (FCP7 XML)** e **FCPXML 1.9**, interamente nel browser: il file non viene mai caricato su un server.

## Avvio

Richiede Node.js 22.18 o successivo.

```bash
npm install
npm start          # build di produzione + server su http://localhost:4173
npm run dev        # sviluppo con ricarica automatica (http://localhost:5173)
npm test           # suite di test (Vitest)
npm run typecheck  # controllo dei tipi TypeScript
```

La cartella `dist/` prodotta da `npm run build` è un sito statico: si può pubblicare su qualsiasi hosting statico o servire da una rete interna.

## Funzioni

- Caricamento con selezione file o trascinamento (anche sull'intera finestra), più un progetto di esempio.
- Riconoscimento del contenuto, non dell'estensione: progetti compressi gzip o XML non compressi; messaggi specifici per file vuoti, danneggiati, ZIP, After Effects, binari, FCPXML/XMEML già pronti, XML di altro tipo.
- Analisi: versione di Premiere, sequenze (con contenitori), frequenza, drop-frame, risoluzione, ordine dei campi, timecode di partenza, tracce, clip, media, marker; anteprima grafica della timeline.
- Conversione immediata in XMEML o FCPXML, per una o più sequenze (le annidate sono incluse automaticamente), con rimappatura dei percorsi dei media.
- Anteprima XML con evidenziazione della sintassi, numeri di riga e ricerca; disegna solo le righe visibili, quindi resta fluida anche con file molto grandi.
- Validazione integrata per entrambi i formati, più validazione con uno schema fornito dall'utente: XSD e RelaxNG tramite libxml2 compilato in WebAssembly, DTD tramite il validatore interno.
- Report di conversione con tutto ciò che è stato adattato o omesso.
- Copia negli appunti e download (`.xml`, oppure `.fcpxml` con l'alternativa `.xml`).
- Interfaccia responsive con tema chiaro e scuro, scorciatoie ⌘/Ctrl+O, S, F, Maiusc+C.

## Architettura

```
src/
  core/                    nucleo indipendente dall'interfaccia (testato in Node)
    detect.ts              riconoscimento formato e decompressione gzip
    prproj/                lettura del grafo a oggetti del .prproj → modello neutro
    model.ts               modello di progetto (tempi in tick Premiere, BigInt)
    time.ts                tick, fotogrammi, timecode drop-frame, tempi razionali FCPXML
    exporters/             un modulo per formato di uscita (xmeml.ts, fcpxml.ts)
    validation/            motore a modelli di contenuto, schemi XMEML/FCPXML, DTD, xmllint-wasm
    xml/                   serializzatore e parser XML
  ui/                      interfaccia (TypeScript senza framework)
tests/                     test unitari e di integrazione
scripts/generate-sample.ts rigenera public/esempio/progetto-di-esempio.prproj
fixtures/real/             kit per la verifica manuale con Premiere (vedi sotto)
```

Per aggiungere un formato di uscita basta implementare l'interfaccia `Exporter` (`src/core/exporters/types.ts`) e registrarla in `src/core/exporters/index.ts`; l'interfaccia la mostra automaticamente.

### Precisione

Premiere misura il tempo in tick (254.016.000.000 al secondo); i valori superano 2^53 e vengono trattati come BigInt. Le conversioni in fotogrammi sono esatte; quando un tempo non cade su un fotogramma viene arrotondato e segnalato nel report.

## Regole di conversione e fonti

- **Formato `.prproj`**: non esiste una specifica pubblica. La struttura è stata ricavata dai progetti modello distribuiti con Premiere Pro 2026 e 2027 (Standard, Broadcast, Social Media, anche localizzati), sui quali girano i test quando sono installati.
- **FCPXML 1.9**: DTD di Apple (`FCPXMLv1_9.dtd`) e documentazione di Final Cut Pro; il validatore integrato ne riproduce i modelli di contenuto e gli attributi.
- **XMEML v4**: documentazione "Final Cut Pro XML Interchange Format" di Apple; non esistendo una DTD ufficiale, il validatore controlla struttura, tipi e coerenza (riferimenti `file`/`link`, sovrapposizioni, durate).

### Cosa non viene convertito

Effetti e correzione colore, keyframe, mix audio, livelli di regolazione, sottotitoli e marker delle clip. Le grafiche Essential Graphics diventano titoli segnaposto con lo stesso nome. Tutto compare nel report di conversione.

## Limiti noti

- I progetti modello di Adobe contengono solo grafiche, senza file multimediali. La lettura di clip su file, audio collegato, transizioni, velocità e sequenze annidate è verificata su progetti sintetici che replicano la struttura reale (`tests/helpers/prprojBuilder.ts`): conviene una prova con un proprio progetto prima dell'uso in produzione.
- I file generati sono validati strutturalmente, ma non sono stati importati in Final Cut Pro o DaVinci Resolve durante lo sviluppo.

### Verifica manuale con Premiere

`fixtures/real/` contiene media di prova (generati con ffmpeg) e `source-for-premiere.xml`: importandolo in Premiere e salvando il progetto si ottiene un `.prproj` reale con clip, audio collegato, dissolvenza, velocità e marker, da convertire con l'app e da importare in Final Cut Pro o Resolve. I percorsi nel file XML sono generici: all'importazione Premiere chiederà di ricollegare i media, indica `fixtures/real/media`. Il `.prproj` che salvi conterrà i percorsi reali del tuo computer: `.gitignore` lo esclude dal repository.

---

Strumento indipendente, non affiliato ad Adobe o Apple. Premiere Pro e Final Cut Pro sono marchi dei rispettivi proprietari.
