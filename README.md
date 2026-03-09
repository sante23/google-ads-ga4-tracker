# Google Ads & GA4 Tracker — Chrome Extension

Chrome extension per monitorare in tempo reale le conversioni Google Ads, il remarketing e gli eventi GA4 direttamente dal browser, con analisi esperta parametro per parametro.

## Funzionalità

- **Google Ads Conversion Tracking** — Intercetta e analizza i pixel di conversione (`/pagead/conversion/`)
- **Google Ads Remarketing** — Monitora le chiamate di remarketing dinamico (`/pagead/viewthroughconversion/`)
- **GA4 Events** — Cattura tutti gli eventi GA4 (`purchase`, `add_to_cart`, `view_item`, ecc.) con parsing dei dati prodotto in formato compatto tilde
- **Consent Mode v2** — Decodifica completa di `gcs` e `gcd` con tutti e 7 i tipi di consenso e source letter
- **Rilevamento sGTM** — Distingue visivamente tra richieste browser-side e server-side (sGTM) con badge dedicati
- **Rilevamento CAPI** — Identifica le conversioni inviate tramite Conversion API
- **Enhanced Conversions** — Rileva dati di conversione avanzata (email hashata, telefono, indirizzo)
- **Funziona in Shopify Sandbox** — Usa `chrome.webRequest` a livello di rete, funziona dove Tag Assistant fallisce
- **Modalità Registrazione** — REC / STOP / RESET con esportazione JSON degli eventi catturati
- **Side Panel UI** — Pannello laterale persistente (come Meta Pixel Helper), non un popup

## Installazione

1. Clona il repository:
   ```bash
   git clone https://github.com/sante23/google-ads-ga4-tracker.git
   ```
2. Apri `chrome://extensions/` in Chrome
3. Abilita la **Modalità sviluppatore** (toggle in alto a destra)
4. Clicca **Carica estensione non pacchettizzata**
5. Seleziona la cartella del progetto

## Utilizzo

1. Clicca sull'icona dell'estensione nella toolbar di Chrome per aprire il side panel
2. Naviga su un sito con Google Ads / GA4 configurato
3. Gli eventi verranno catturati automaticamente e mostrati nel pannello
4. Usa i filtri (Tutti / Conversion / Remarketing / GA4) per filtrare per tipo
5. Clicca su un evento per vedere l'analisi dettagliata con:
   - Parametri analizzati con indicatori (buono / da verificare / info)
   - Dettaglio Consent Mode
   - Dati prodotto (se presenti)
   - Verdetto finale sull'evento

## Requisiti

- Chrome 114+
- Manifest V3

## Screenshot

*(Coming soon)*

## Licenza

MIT
