# WAW — arkitekturöversikt (nuläge)

Det här dokumentet beskriver hur appen faktiskt är byggd, som den ser ut
just nu. `WAXML-Workstation-spec.md` (samma mapp) var den ursprungliga
planen inför bygget — mycket har hänt sedan dess, så se det dokumentet som
historik/utgångspunkt och det här som fakta om nuläget. Ett syskondokument,
[components-reference.md](components-reference.md), går igenom varje fil
för sig i mer detalj; det här dokumentet fokuserar på hur delarna hänger
ihop.

Ett tredje dokument, [mixer-solo-engine-todo.md](mixer-solo-engine-todo.md),
listar vad som fortfarande saknas i `waxml.js` för att Mixerns solo-funktion
ska fungera live — värt att läsa om du jobbar vidare på Mixern.

## Vad appen är

WAW ("Web Audio Workstation") är ett rent klient-baserat verktyg (Steg 0 —
inget backend än) för att bygga och förhandslyssna på "transmutable"/
adaptiv musik i formatet WAXML, som sen spelas upp av ett separat,
fristående bibliotek (`waxml.js`, i projektroten) som Hans bygger parallellt.
Appen själv skriver eller läser aldrig ljud direkt — den genererar/redigerar
WAXML-XML och skickar den till `waxml.js` för uppspelning.

Ingen ramverk: Custom Elements (`class extends HTMLElement`) + native ES
modules, inget bygg-steg (filerna serveras precis som de ligger på disk).

## De fem panelerna (utökat, 2026-09-22)

`index.html` lägger upp fem `<wa-panel>`-element sida vid sida i
`<main class="app-panels">`, var och en med ett stabilt `id` (används av
`workstation-state.js`, se nedan):

| Panel (`id`)   | Komponent            | Vad den visar |
|----------------|-----------------------|----------------|
| `inputPanel`   | `<wa-input-panel>`    | Externa live-signaler (idag: webbkamera) mappade mot `<Var>`, se eget avsnitt nedan |
| `fileManager`  | `<wa-file-manager>`   | Filträd över det virtuella filsystemet (VFS) |
| `xmlEditor`    | `<wa-xml-editor>`     | Trädvy över XML-dokumentet + Inspector för markerad nod |
| `preview`      | `<wa-preview>`        | Kontext-beroende förhandsvisning av markerad nod |
| `xmlCode`      | `<wa-xml-code>`       | Rå XML-text, tvåvägssynkad med trädet |

`inputPanel` är, precis som Code-panelen, kollapsad som standard i ett nytt
projekt — den lägger sig längst till vänster, före File Manager.

`<wa-panel>` själv (`js/components/wa-panel.js`) är en generisk
visa/dölj/resize-wrapper — kollapsad blir den en smal ikonrand och lämnar
sin bredd till närmaste expanderade panel till vänster. Har en publik
`collapsed`-getter och skickar `"collapse-change"`- och `"width-change"`-
event vid kollaps/expand respektive breddändring — båda läses av
`workstation-state.js` (se nedan) för att spara layouten.

Utöver panelerna finns `<header class="app-header">` med tre menyer —
`<wa-file-menu>` (New/Open/Save/Save As/Share...), `<wa-edit-menu>` (Undo/
Redo/Copy/Cut/Paste) och `<wa-view-menu>` (Workstation/Library (DEMO), se
eget avsnitt nedan) — men **ingen** spelkontroll längre: den globala
Play/Stop-ytan flyttade ut ur headern till en egen, alltid synlig rad
längst ner i fönstret, se nästa avsnitt.

## Bottom bar — Triggers/Variables flyttade ut ur headern (nytt, 2026-09-20)

Den globala transportytan (Play/Stop, CSS-trigger-selectorn, trigger-
shortcuts, Var-rattar) satt tidigare i `<wa-player-bar>` i app-headern.
Den ytan finns kvar (och `wa-player-bar.js` som fil är oförändrad) men
används numer **bara** av Library (DEMO)-vyns egen, minimala bottom bar
(se nästa avsnitt) — headerns instans är borta. I stället finns en ny,
alltid synlig `<wa-bottom-bar id="bottomBar">` fastspikad längst ner i
fönstret (utanför `<main>`, se `index.html`), byggd i
`js/components/wa-bottom-bar.js`, som `app.js` döljer/visar tillsammans
med `<main>` beroende på vilken top-level-vy som är aktiv (se View-menyn
nedan — bottom bar hör bara hemma i Workstation-vyn).

Två staplade rader, var och en delad i en Triggers- och en Variables-
kolumn av en gemensam vertikal delare:

- **Global rad** (alltid synlig): Play/Stop/selector-fältet och varje
  root-nivå `<Command>` (nu **både** `type="trig"` och `type="set"` — en
  "set"-knapp visar `variable=value` och anropar
  `playerStore.setVariable()` direkt, ett litet `=`-ikon skiljer den
  visuellt från en trig-knapps play-triangel) till vänster, varje
  root-nivå `<Var>`-ratt (via `<wa-var-knobs>`, se nedan) till höger.
- **Lokal rad** (visas bara när den aktuella XML-markeringen själv har
  egna `<Command>`/`<Var>`-barn): samma två kolumner, men scopeade till
  det markerade elementet i stället för dokumentroten, utan egna
  "+"-knappar. Markerar man rotelementet självt visas aldrig en
  redundant lokal rad som ändå bara skulle visa samma sak som den
  globala.

Bredden mellan Triggers- och Variables-kolumnen balanseras dynamiskt
efter faktiskt innehåll (`_recalcLayout`, körd på varje render och
fönster-resize) — mäter varje kolumns egen "ovikta" naturliga bredd
(över båda raderna) och delar tillgänglig bredd proportionellt, med golv
satt av kolumnens egna fasta kontroller (Play/Stop/fältet, eller
"+"-knappen för Var). Målet (per Hans) är att bottom bar aldrig ska
behöva scrolla i någon riktning — allt som inte får plats radbryts inom
sin egen kolumn i stället, så baren bara växer på höjden.

`wa-var-knobs.js` (`js/components/wa-var-knobs.js`) generaliserades i
samma veva till att ta ett godtyckligt scope-nod i stället för att alltid
läsa dokumentroten — `setScopeNode(nodeId)` (`null` = root) — så både den
globala och lokala raden kan återanvända samma komponent, bara riktad mot
olika `<Var>`-listor. En ratts eget värde lever aldrig i `xmlStore` (ett
`<Var>`s XML-attribut ändras aldrig av att vrida på ratten) utan bara i
komponentens egen `_values`-`Map`, och skrivs direkt till
`playerStore.setVariable()` — samma mönster som `live-property.js`s
sidokanal, se "Live-ljud utan att stoppa uppspelningen" nedan.

## De centrala singletons-modulerna

Allt state i appen går genom ett litet antal moduler som exporterar en
enda delad instans (`export const x = new X()`), var och en ett
`EventTarget` som skickar `"change"` när något ändras. Varje
komponent/panel prenumererar på de den bryr sig om och ritar om sig själv
från grunden vid varje ändring (ingen virtual-DOM-diffning, ingen
reaktivitets-framework — bara "lyssna, rendera om helt").

### `xmlStore` (js/xml-editor/xml-store.js)

Den viktigaste modulen. Håller:
- `root` — hela XML-dokumentet som ett rent, immutable-format
  träd av vanliga objekt: `{ id, tagName, attributes, children, textContent,
  parent }`. **`id` här är ett internt, sessionslokalt löpnummer**
  (`"node_7"`, från `xml-tree-ops.js`s `generateNodeId()`) — **inte** samma
  sak som XML-elementets `id`-*attribut* (`node.attributes.id`, det
  användarsynliga/redigerbara `id="Foo"`). Det interna id:t återställs och
  delas ut på nytt varje gång dokumentet omtolkas från text (`parseXmlString`),
  så det är **aldrig** stabilt över tid — spara/referera alltid via
  `attributes.id` om referensen ska överleva ett reload eller en
  text-redigering. Se `workstation-state.js` för ett konkret exempel på just
  den fällan.
- `schema` — ett parsat XSD-schema (se `schema-parser.js` nedan), driver
  Inspector-fälten, trädets "lägg till barn"-meny, m.m.
- `selectedNodeId` — internt trädid (se ovan) för vilken nod som är markerad.
  Delas av alla paneler (Inspector, Preview, XML-kod-highlight, ...).
- `codeValue` / `lineMap` — den levande genererade XML-texten plus vilka
  textrader som hör till vilken nod (för XML-kod-panelens
  markering/synk).

Alla mutationer (`updateAttributes`, `insertNewChild`, `removeNode`,
`updateTagName`, `updateTextContent`, `reparentNode`, `setCodeValue`, ...)
går via rena funktioner i `xml-tree-ops.js` och slutar med
`_syncCode()`/`_emit()`, som skickar ett `"change"`-event med ett
`detail.structural`-flagga:

- **`structural = true`** (default): kan ha ändrat *formen* på dokumentet
  (nod tillagd/borttagen/omordnad/omdöpt) eller ett attribut som den
  levande grafen inte kan ta emot utan ombyggnad. `player-store.js` stoppar
  då uppspelningen och laddar om grafen (`updateFromString`) efter 400 ms.
- **`structural = false`**: bara ett *kontinuerligt* attributvärde ändrades.
  Uppspelningen fortsätter ostört — det är därför man kan dra i en
  Mixer-ratt eller Inspector-slider *medan* musiken spelas.

Vad som räknas som det senare avgörs av en tillåtelselista i
`js/waxml-integration/live-attributes.js` (ändrad 2026-10-28, efter att
studenter väntat minuter på att ändringar skulle höras): bara kända
kontinuerliga parametrar (`gain`, `frequency`, `Q`, `pan`, `delayTime`, ...)
med ett rent numeriskt värde, filtrets `type`, WaveShapers `oversample`,
`label` (som aldrig angår motorn) och borttagning av Mixerns `solo` hoppar
över omladdningen. Allt annat — `id`/`class`, `src`, övriga enum/text,
uttryck, och *borttagning* av ett attribut — ger omladdning, eftersom
värdet annars bara hamnar i XML:en och inte hörs. Ett attribut med tom
sträng behålls aldrig (`updateAttributes` tar bort det). Inuti en
`<Composition>` gäller i stället `LIVE_NUDGE_ALLOWED_ATTRS` i `xml-store.js`.
Ändringar som hoppar över omladdningen skickas in i de levande objekten av
`player-store.js` (`liveAttributes` i eventets detail), oavsett vilken editor
som gjorde dem.

Kodfönstret (`setCodeValue(text, { onlyIfChanged: true })`) laddar bara om
när texten är giltig XML som faktiskt skiljer sig från dokumentet; en
halvskriven tagg eller en ren blankstegsändring stoppar inte musiken.
Misslyckas en omladdning (fel eller timeout efter 8 s) försöker
`player-store.js` igen efter 1,5, 4 och 10 s, och därefter visar
bottenfältet en röd "Audio failed to load — Retry"-knapp (`loadState`).

### `selection` (js/state/selection.js)

Litet, separat state: vilken **VFS-nod** (fil/mapp i File Manager) som är
markerad. Helt skild från `xmlStore.selectedNodeId` (som är XML-*element*
markering) — de råkar bara heta liknande saker. Kopplingen mellan de två
görs av `document-sync.js` (se nedan): markera en `.xml`/`.waxml`-fil i File
Manager öppnar den filen för redigering i XML-panelerna.

### `vfs` (js/vfs/VFS.js)

Ett rent minnesbaserat virtuellt filsystem (mappar/filer), med samma
metodsignaturer som den tänkta framtida PHP-backend-API:n (Steg 1) ska få
— så bara implementationen behöver bytas ut sen, inte GUI-anropen. Varje
fil-nod slår in ett riktigt `File`-objekt plus en `sessionUrl`
(`URL.createObjectURL`, en `blob:`-URL) för uppspelning under sessionen.
Skickar `"change"` och `"path-change"` (den senare när en flytt/omdöpning
ändrar en fils exportsökväg — `document-sync.js` lyssnar på detta för att
hålla `src`/`source`-attribut i XML-dokumentet pekande rätt).

### `playerStore` (js/waxml-integration/player-store.js)

Globalt uppspelningsläge, oberoende av vilken Preview-vy som visas just nu
— att byta från att titta på en `<Section>` till en `<Mixer>` ska aldrig
avbryta pågående uppspelning (`wa-bottom-bar.js` äger nu start/stopp-
kontrollerna, se eget avsnitt nedan — tidigare `wa-player-bar.js` i
headern, som numer bara lever vidare i Library (DEMO)-vyns egen minimala
bottom bar; alla andra vyer bara *läser* det här state:t). Lyssnar på
`xmlStore`s `"change"`-event: en strukturell ändring stoppar uppspelning
och schemalägger en omladdning av den levande grafen (proaktivt, inte
bara lat vid nästa Play — se "Live-ljud utan att stoppa uppspelningen"
nedan, punkt 8); en icke-strukturell ändring stör aldrig pågående ljud,
men kan bära en `liveNudge`-detalj som nudgar ett Composition-sidans
levande objekt direkt (samma avsnitt, punkt 4).

`WaxmlBridge` (js/waxml-integration/waxml-bridge.js) är det enda stället
som pratar direkt med det globala `window.waxml`-objektet (biblioteket
`waxml.js` skapar). Central regel därifrån: `waxml.init()` (som startar
`AudioContext`) får bara anropas inifrån en riktig user-gesture-handler
(klick), aldrig proaktivt.

## Live-ljud utan att stoppa uppspelningen

Två saker samverkar för att en pågående dragrörelse (en Mixer-ratt, en
Inspector-slider) ska kunna både committa kontinuerligt till `xmlStore`
**och** höras direkt i den redan spelande ljudgrafen, utan att någotdera
avbryter det andra:

1. **`applyLiveProperty(nodeId, propName, value)`**
   (js/waxml-integration/live-property.js) — sätter ett värde direkt på
   motsvarande levande waxml-objekt, om ett sådant finns just nu
   (`playerStore.isPlaying`). Helt separat från `xmlStore`; `xmlStore`
   förblir alltid sanningskällan, det här är bara en "peta även på det som
   redan låter"-sidokanal. Delad mellan `wa-mixer-view.js` och
   `wa-node-inspector.js`.

2. **`gain-units.js`** — bara för *visning*. `gain`-attributet i XML är
   antingen en linjär amplitud-ratio 0–1, en `"XdB"`-sträng (amplitud-dB,
   `10^(dB/20)`, alltså −6 dB ≈ 0.5) eller — bara för
   `BiquadFilterNode`, vars Web Audio-param redan är dB-nativt — ett bart
   dB-tal. **`waxml.js` äger all enhetsomräkning** (beslutat med Hans
   2026-10-04), så ett projekt låter likadant inbäddat utan appen: appen
   skickar aldrig ett omräknat tal till motorn, utan *samma sträng* som
   skrivs i XML:en (`formatGainAttribute`) — via `applyLiveProperty` eller
   `xmlStore`s live-nudge. `gain-units.js` konverterar bara för UI:t
   (faderposition ↔ dB, "−6.0 dB"-etiketter). `volume` finns inte längre
   som attribut — bara `gain`. På `<Layer>`/`<Stinger>` är `gain` smalare
   (`musicGain`: ratio eller dB, inga `$var`-uttryck) tills variabelsystemet
   fungerar för musicEngine.

3. **`_isLocalEdit`-guard-mönstret** — det stora, återkommande knepet i
   hela kodbasen. Varje panel bygger om sig själv *helt* (`innerHTML = ""`
   + återuppbyggnad) vid varje `xmlStore`-`"change"`. Det är enkelt och
   robust — utom när panelen SJÄLV precis skrev ändringen som orsakade
   eventet, och användaren fortfarande håller in musknappen på en kontroll
   som nu skulle rivas och byggas upp på nytt mitt i draget (webbläsarens
   pointer-capture följer inte med till det nya elementet — draget bryts
   tyst halvvägs). Lösningen, redan etablerad i `wa-node-inspector.js`
   innan Mixern fick sin egen, återanvänd i `wa-mixer-view.js`:
   ```js
   this._isLocalEdit = true;
   xmlStore.updateAttributes(node.id, { ...attrs, foo: v }); // "change" fires synchronously
   this._isLocalEdit = false;
   ```
   och i panelens egen `"change"`-lyssnare:
   ```js
   xmlStore.addEventListener("change", () => {
       if (this._isLocalEdit) return; // skippa bara SITT EGET återritande
       this.render();
   });
   ```
   Skriften går ut som vanligt till `xmlStore` och alla ANDRA lyssnare
   (kodpanelen, trädet, andra preview-paneler) — bara panelens egen
   rebuild hoppas över. Gäller bara kontroller med en egen, oberoende
   visuell uppdateringsväg (en ratt som roterar sig själv via CSS-transform,
   en slider vars `value` redan är satt av webbläsaren) — inte
   klick/select-baserade kontroller vars visuella korrekthet helt beror på
   en full omritning (en `<select>`, en knapp med `.active`-klass satt vid
   byggtid).

4. **Live-nudge-`ALLOWLIST` för Composition-sidan** (utökat, 2026-09-08/09)
   — utöver Mixerns/Inspectorns `applyLiveProperty`-sidokanal (punkt 1)
   finns en *andra*, nyare live-väg specifikt för `<Section>`/`<Layer>`/
   `<Stinger>` (`XmlStore.LIVE_NUDGEABLE_COMPOSITION_TAGS`), som numer
   alla exponerar ett generiskt `.set(param, value)` på `waxml.js`-sidan.
   `xmlStore.updateAttributes()` bygger en `liveNudge`-detalj
   (`_buildLiveNudge`) på `"change"`-eventet när ändringen stannar
   icke-strukturell, och `player-store.js` läser den och anropar
   `.set()` direkt på det levande objektet (`_applyLiveNudge`) — ingen
   omladdning. Vilka attributnamn som faktiskt får nudgas live är en
   **allowlist**, inte en denylist (`XmlStore.LIVE_NUDGE_ALLOWED_ATTRS`:
   `changeOnNext`, `cuePoint`, `randomOffset`, `upbeat`, `active`,
   `fadeTime`, `tags`, `blockRetrig`, `release`, `pan`, `filter`, `delay`,
   plus `gain` — skickad som rå attributsträng via `.set("gain", ...)`;
   `waxml.js` äger all enhetsomräkning, appen konverterar aldrig åt
   motorn, bara för visning i `gain-units.js`) — per Hans (2026-09-09): ett tidigare
   denylist-baserat försök missade tyst `length` (ingen case för det i
   `waxml.js`s egen `.set()`-switch), så designen vändes om: allt som
   inte är känt säkert tvingar i stället fram en full ombyggnad
   (`_attributeChangeNeedsRebuild`). `mute` är ett särfall — den går
   alltid via `<Section>`/`<Stinger>`-vyns egen dedikerade
   `setMuteState(0|1)`-anrop (se Section Preview nedan), aldrig genom det
   här generiska spåret. `loopEnd` togs medvetet BORT från allowlistan
   igen (2026-09-10) — `waxml.js`s `Track`-konstruktor löser bara ett
   *ärvt* `loopEnd` en gång, vid konstruktion, så en live `.set()` på en
   förälder aldrig når ett redan spelande, ärvande barn.
5. **`$var`-referenser tvingar alltid full ombyggnad.** Ett attribut vars
   värde blir (eller slutar vara) en `"$namn"`-referens till ett `<Var>`
   (`isVariableControlled`, `xml-editor/variable-references.js`) räknas
   som strukturellt även om det annars skulle kvalat för en live-nudge —
   `waxml.js` kopplar bara upp den där referensens egen Watcher genom att
   gå igenom hela dokumentet på nytt (`Parser.parseXML`/
   `updateFromString`); en ren live-property-nudge skickar bara den
   bokstavliga `"$namn"`-strängen till nodens egen setter, som tyst
   avvisar den. Samma mekanism gäller `ROUTING_REBUILD_ATTRS`
   (`output`/`input`/`bus`) och `OscillatorNode`s `type` — inget av det
   har en fungerande live-motsvarighet i `waxml.js` alls.
6. **`xmlStore`s enda UI-koppling: `"notice"`-eventet** (nytt, 2026-09-22).
   Modulen är annars strikt UI-agnostisk (varje vy bara lyssnar på sitt
   eget `"change"`) — ett undantag: `_applyActiveFadeTimeWorkaround`
   (nästa punkt) skickar `dispatchEvent(new CustomEvent("notice", ...))`
   för ett meddelande som måste nå användaren direkt, inte bara trigga en
   omritning. `app.js` kopplar in den mot `showNotice()`
   (`wa-notice-dialog.js`, en enkel OK-popup, samma
   backdrop+dialog-stomme som `wa-file-conflict-dialog.js`).
7. **`active`/`fadeTime`-workaround för `<Layer>`** (nytt, 2026-09-22):
   en känd `waxml.js`-bugg gör att `active` bara faktiskt slår igenom när
   `fadeTime` är exakt `"0"`. Varje ändring av `active` på en `<Layer>`
   (aldrig ett värde den redan hade, aldrig ett borttaget `active`) sätter
   därför `fadeTime="0"` i **samma** attributskrivning
   (`_applyActiveFadeTimeWorkaround`) — och forceras dessutom till en
   full omladdning i stället för en live-nudge
   (`_attributeChangeNeedsRebuild`s egen kod för samma fall), eftersom en
   ren `.set("active", ...)` inte räcker för ett redan spelande spår.
   Första gången det händer i en session visas en engångspopup via
   `"notice"`-eventet ovan, så fadeTime-ändringen inte misstolkas som en
   egen, oavsiktlig redigering.
8. **`playerStore` laddar grafen proaktivt, inte bara vid första Play**
   (utökat). `isDocumentLoaded` (skild från `isPlaying`) är det nya,
   bredare "finns det en levande graf att läsa/skriva mot alls"-läget —
   varje strukturell `xmlStore`-ändring schemalägger en omladdning
   (400ms debounce, `_scheduleReload`) oavsett om något spelar. Det gör
   att t.ex. Mixerns VU-mätare, solo-lampor och `wa-var-knobs.js`s rattar
   är meningsfulla även innan användaren någonsin tryckt Play. `play()`
   väntar in en redan pågående omladdning i stället för att bara
   konstatera att en var på gång — en bugg (per Hans, 2026-09-04) lät
   Play/trig köra före grafen faktiskt var redo.

## Projektets livscykel (Ny / Öppna / Spara / Dela) (utökat, 2026-09-03/18)

Allt går genom `js/project/project-manager.js`, anropat från
`wa-file-menu.js` (New/Open/Save/Save As/Share...) och, för Export, från
Share-dialogens `wa-api-view.js`:

- **`createDefaultProject()`** — nollställer `vfs`, skapar ett tomt
  `wa.xml` (rot-elementet läses från schemats `rootElements[0]`, inte
  hårdkodat), lägger en `audio/`-mapp, och initierar
  `workstation-state.json` (se nedan).
- **`openProjectFromFile(file, handle)`** — `.zip`: packas upp via
  `js/vfs/zip-import.js` (JSZip, whitelist av filändelser — se
  `SUPPORTED_EXTENSIONS`), letar sen efter `wa.xml` i roten (case-
  insensitive, med fallback till första `.xml`/`.waxml`-filen den hittar).
  En enstaka `.xml`-fil: laddas direkt utan zip-uppackning. `loadTemplate(name)`
  gör motsvarande men från `templates/`-mappen i stället för en zip — se
  "File-menyn" nedan för varför den funktionen numer saknar en anropande
  meny-post.
- **`saveProject()` / `saveProjectAs()`** (nytt, 2026-09-03) — den vanliga
  "Save"/"Save As...": bygger projektets **egna** zip
  (`buildProjectZipBlob()` — hela `vfs`-trädet, `workstation-state.json`
  inkluderat, för en senare återöppning i Workstation) och skriver den via
  File System Access API (`showSaveFilePicker`) där webbläsaren stödjer
  det (Chrome/Edge), annars klassisk `<a download>`. Ett projekt öppnat via
  native filväljaren behåller sitt filhandtag (`savedFileHandle`,
  modul-privat state i `project-manager.js`) så en vanlig Save skriver
  tillbaka direkt utan att fråga igen; Save As frågar och minns alltid.
- **`exportProjectAsZip()`** — separat väg, bara nådd via Share-dialogens
  Export-knapp (nytt, 2026-09-18) — bygger i stället
  `buildWebExportZipBlob()`: samma `vfs`-vandring men **utan**
  `workstation-state.json` (Workstations egen editor-state hör inte hemma
  på en live-sajt) och **med** en färsk kopia av det körande `waxml.js`
  bifogad, hämtad via `fetch("waxml.js")` — allt en webbutvecklare behöver
  för att droppa in projektet i en egen sida. Frågar alltid efter plats
  och minns den aldrig (till skillnad från Save As) — Export är till för
  att lämna över en kopia, Save/Save As är för den egna arbetsfilen.

`document-sync.js` håller **exakt en** VFS-fil "utcheckad" som det
dokument som just nu är öppet i `xmlStore`/XML-panelerna — markera en
annan `.xml`-fil i File Manager (t.ex. en `<include>`-fil) byter vilken
som är "levande", med en 400ms debounce innan ändringar skrivs tillbaka
till `vfs`.

## Workstation-state (nytt, 2026-08-30)

`js/project/workstation-state.js` sparar GUI-tillstånd (öppna paneler,
markerat element) i en egen fil, `workstation-state.json`, **bredvid**
`wa.xml` i `vfs` — aldrig inuti `wa.xml` själv, som ska förbli ren
"leverans"-XML utan UI-skräp (se instruktionsdokumentet
`~/Downloads/workstation-state-instructions.md` som initierade det här).

Samma mönster som `document-sync.js` använder för `wa.xml`: en riktig
`vfs`-fil, hålls levande synkad (400ms debounce, `xmlStore`s `"change"` +
varje panels `"collapse-change"`/`"width-change"`-event, plus numer
`wa-webcam-input.js`s eget `"state-change"`, se Input-panelen nedan).
Fångas av `saveProject()`/`saveProjectAs()`s vanliga `vfs`-vandring
(`buildProjectZipBlob`) utan någon specialkod där (bara en
`flushWorkstationState()`-flush innan, för att garantera att den sparade
filen är helt aktuell) — **inte** av `exportProjectAsZip()`, som numer
(se "Projektets livscykel" ovan) medvetet utesluter den här filen ur sin
egen zip, eftersom den byggs för en live-sajt, inte för återöppning i
Workstation.

Viktigt: `selectedElementId` i JSON-filen är **XML-`id`-attributet**
(`node.attributes.id`), inte `xmlStore`s interna, sessionslokala trädid —
se förklaringen under `xmlStore` ovan för varför. Vid inläsning slås det
upp mot det just laddade dokumentets träd (`findNodeByAttributeId`); hittas
ingen träff (borttaget element, eller ett `wa.xml` redigerat utanför
Workstation) ignoreras det tyst — kraschar aldrig laddningen.

`js/vfs/zip-import.js`s filändelse-whitelist (`SUPPORTED_EXTENSIONS`)
fick `.json` tillagt för att den här filen faktiskt ska packas upp ur en
zip — annars hade den tyst hoppats över vid import.

## Input-panelen och webbkameran (nytt, 2026-09-22)

Den nya, längst-till-vänster `inputPanel` (se "De fem panelerna" ovan)
hostar staplade, kollapsbara "input-kanal"-sektioner som mappar externa
live-signaler mot WAXML `<Var>`-element — idag bara en sektion, **Web
Camera** (`js/components/wa-webcam-input.js`), som kör MediaPipes hand-/
pose-/face-landmark-spårning i webbläsaren (hämtad som ett CDN-modul-
skript, `@mediapipe/tasks-vision`, ingen extra backend). `wa-input-panel.js`
själv äger bara sektions-listans layout (kollapsa/expandera var och en) —
tanken är att MIDI/OSC/"External JavaScript" ska bli fler sektioner här
senare, var och en med samma "driv ett `<Var>` live"-mönster.

**Arkitektoniskt central regel** (per Hans): hela INPUT-lagret ligger
medvetet **utanför** WAXML-dokumentet/schemat — inga nya XML-element, inga
schemaändringar. Det enda den skriver till är ett helt vanligt root-nivå
`<Var>`, via `playerStore.setVariable()` — samma anrop `wa-var-knobs.js`s
rattar redan använder. Panelens egen state (vilka landmärkes-kombinationer
som är sparade, vilken metrik som mappar mot vilket `<Var>`, vilka
MediaPipe-modeller som är påslagna, vald kamera) persisteras **bara** i
`workstation-state.json` — aldrig i `wa.xml`, precis som panel-layouten i
övrigt (se `workstation-state.js` ovan). `wa-webcam-input.js` exponerar
`getState()`/`applyState()`, kopplade in via `workstation-state.js`s
`registerLayoutExtras({ webcamInput: ... })` och ett `"state-change"`-event
(`composed: true`, samma mönster som `columns-change`/`split-change` från
andra paneler).

**Interaktion** (nära verbatim porterad från Hans egen referens-
implementation, https://msw.waxml.org/): kameran/modellerna laddas bara
efter en explicit Start-knapp — aldrig automatiskt bara för att panelen
är synlig, samma "aldrig återuppta AudioContext utan en riktig user-
gesture"-regel som `waxml-bridge.js` följer för ljudmotorn. Klick på en
landmärkespunkt i videobilden väljer den; en, två, tre eller fler valda
punkter tolkas automatiskt som punkt (x/y/z), avstånd (dist2d/dist3d),
triangel (area/omkrets) respektive polygon. Varje beräknad metrik kan
mappas mot ett befintligt eller nytt root-`<Var>` via en popup,
`wa-var-picker.js` (`js/components/wa-var-picker.js`, samma
imperativa `openVarPicker()`-mönster som `wa-voice-picker.js`s
`openVoicePicker()`) — "New Variable..." skapar `<Var>`:et direkt via en
ny hjälpare, `xmlStore.addRootVar(name)`, som återanvänder samma
gruppering-med-övriga-root-Vars-logik `wa-bottom-bar.js`s egen "+"-knapp
redan hade (faktoriserad dit den nu bor). Bara mappade metriker skickas
någonsin vidare till `playerStore.setVariable()` — allt annat är rent
visningsläge.

**Autostart vid projektöppning, gest-timing-bugg fixad (2026-09-29)**: ett
projekt sparat med kameran igång startade den inte om automatiskt vid
återöppning — `applyState()` ropade visserligen `_start()`, men den laddade
MediaPipes tre modellfiler (nätverksfetchar, kan ta flera sekunder) FÖRE
`getUserMedia()`, så webbläsaren hann sluta räkna anropet som utlöst av den
ursprungliga fil-öppnings-klicket. Fixat genom att begära kameran och ladda
modellerna parallellt i stället för seriellt (`_start()`) — kameran begärs
nu så nära klicket som möjligt, och det är dessutom strikt snabbare.

## Data (CSV) i INPUT-panelen (nytt, 2026-11-17)

Andra sektionen i `inputPanel` (`js/components/wa-data-input.js`, bredvid Web
Camera): en CSV-fil vars serier spelas upp längs en tidslinje och styr parametrar
på samma sätt som kameraraderna — varje serie är en rad som kan mappas till vilken
parameter (eller rot-`<Var>`) som helst och alltid skickar 0–1. Som övriga INPUT
ligger den utanför WAXML-dokumentet.

- **Import** (`wa-csv-import-dialog.js`, `openCsvImportDialog()`): förhandsvisar
  första raderna som tabell med namn och tidsaxel markerade och visar hur många
  serier × värden som blir av det. Allt som gissats kan ändras: teckenkodning
  (auto: BOM, sedan UTF-8, annars Windows-1252 som svenska Excel skriver),
  skiljetecken, citattecken, radslut (radbrytning eller `;`), decimaltecken (punkt och
  komma läses båda som decimal, även blandat i samma fil; valet avgör bara `1,234`), vilket
  håll serierna löper (rad eller kolumn), om första kolumnen/raden är namn och om
  första serien är en tidsaxel. Tills layouten ändrats för hand gissas den om när
  formatet ändras. Filen läggs som vanlig fil i projektet (File Manager) och
  tolkningen sparas — dialogen kan öppnas igen (kugghjulet) utan att raderna och
  deras mappningar tappas (de följer `sourceIndex`).
- **Ren logik utan DOM** (`js/input/`): `csv-parse.js` (avkodning, delning i celler,
  `sniffCsv()`, `parseNumber()`), `data-series.js` (`guessLayout()`, `buildDataset()`,
  `sampleSeries()`, `normalize()`, `waveformColumns()`), provade med
  `node scripts/test-csv.mjs` (alla format som nämnts ovan, gissningarna och
  uppläsningen). Luckor (tomma celler) fylls: linjärt mellan värden, håller i kanterna.
  Värdena fördelas jämnt över hela speltiden, eller placeras efter en tidskolumn.
  Mellan värdena glider det (linear) eller hålls (step).
- **Transport** (`js/input/input-transport.js`, `inputTransport`; baren är
  `wa-input-transport.js` överst i INPUT-panelen, synlig så länge en sektion har något
  tidsbaserat — `inputTransport.use(nyckel)`): en gemensam klocka för allt tidsbaserat i
  INPUT — PLAY/paus, STOP (till början), loop (ikon), **hastighet** (en ratt, ½×–2×,
  logaritmisk så att mitten är normal fart; dubbelklick = 1×), positionen, längden vid vald
  hastighet, scrub och zoom (förstoringsglas och en "fit"-ikon; `input-view.js`, gemensam för
  alla rader i alla sektioner). Hastigheten (`inputTransport.rate`) styr klockan och, när en
  video är tidskälla, videons `playbackRate` — så videon, dess ljud och datan följs åt och
  allt tar `längd / hastighet` sekunder. `position` och `duration` är filens egna sekunder,
  `effectivePosition`/`effectiveDuration` det en lyssnare upplever; ett skrivet *Length*
  betyder tiden vid vald hastighet. Längd, loop och hastighet sparas i `inputs.json` under
  `"transport"` (zoomen sparas inte — den är bara hur vågformerna ses). Videon tar över klockan via `setTimebase()` (se
  nedan), så att bild och data aldrig glider isär.
- **Rad** (`js/input/series-row.js`, `SeriesRow` + `SERIES_ROW_CSS`): delas av CSV-
  sektionen och videosektionen. Omfånget för 0 och 1 är som standard seriens lägsta och
  högsta; en meny väljer i stället ett **percentilomfång** (1–99, 2–98 eller 5–95 %) som
  lämnar de mest extrema värdena i vardera änden utanför, så att en enstaka felavläsning inte
  avgör skalan (`percentileRange()` i `data-series.js`, `entry.percentile`; egna "0 =" och
  "1 =" går före). Vågform: per rad i radens färg (auto ur `COLOR_PALETTE`, sedan gyllene vinkeln;
  fri färg via `wa-color-picker`), normaliserad 0–1 efter radens eget omfång (tomt =
  datats min/max, annars egna "0 =" och "1 ="; invert) och med ett vertikalt streck där
  vi är. Zoomen är gemensam för alla rader (knapparna, Ctrl/⌘ + hjul, nyp; sidleds
  hjul panorerar); många punkter ritas som min/max per pixelkolumn, få som linje.
  Man drar i en vågform (eller reglaget) för att scrubba; värdena skickas också vid scrub.
- **Mappning**: raderna återanvänder kamerans mappningsdel, utbruten till
  `js/input/target-pills.js` (`renderTargetPills`, `armMapping`, `writeVarReference`,
  `TARGET_PILL_CSS`) — pillerna, Map…-läget (`input-map-mode.js`) och `<Var>` som skapas
  för en parameter. Kameran använder nu samma kod. En rot-`<Var>` matas under
  `data_<nyckel>` (nyckeln fastställs när raden skapas så att en senare namnändring i
  filen inte bryter länken).
- **Sparas** i `inputs.json` under `"data"` (`getProject()`/`applyProject()`; filens
  sökväg följer en omdöpning via VFS `path-change`); `inputs-store.js` följer nu båda
  källorna (`webcam`, `data`). Ett projekt som öppnas flyttar inget av sig självt —
  värden skickas först vid uppspelning, scrub eller när en mappning görs.
- `.csv`, `.tsv` och `.txt` är tillagda i zip-importens och File Managers listor.
- **Inte med än:** Stage/viewer (källan registreras som `"data"` i `input-sources.js`
  med samma gränssnitt som kameran, så det blir ett eget steg).

### Rita om en vågform och ta bort spikar (CSV- och videorader)

Dubbelklick på en rads vågform går in i ritläget (`SeriesRow.setEditing`, `js/input/series-row.js`): pekaren blir en penna, vågformen blir högre (120 px), raden får en ram i sin färg och en **OK**-knapp. OK, Esc eller ett nytt dubbelklick avslutar (de två prickar som dubbelklicket ritade tas bort). Bara en rad ritas på åt gången. En rad får funktionen när dess `ctx.edit` finns (CSV-rader och videorader).

- Ett drag sätter värdena under pekaren till höjden den är på (0–1 efter radens eget omfång och invert, tillbaka till rått värde); en snabb rörelse fylls i mellan punkterna (`indexesBetween` i `data-series.js`). Värden hamnar alltid inom radens 0=/1=-omfång.
- När draget slutar skrivs de nya värdena in i CSV-filen: `js/input/csv-edit.js` (`writeCells`, delad av båda sektionerna) ändrar cellerna i den inlästa tabellen (`cellAddress` ger rätt cell för både rader och kolumner), läser om serien (`refreshSeries`: luckor fylls, min/max och percentilcache räknas om) och skriver tillbaka tabellen med `stringifyCsv` med filens egna avgränsare, citattecken, radslut och decimaltecken. Andra celler och serier rörs inte. Filen skrivs alltid som UTF-8 (importinställningen sätts till utf-8 om den var något annat), och `state-change` sparar `inputs.json`.
- Cmd/Ctrl+Z tar tillbaka ett drag i taget (cellens ursprungliga text sätts tillbaka, även för tomma celler).
- **Spike-filter** (rullgardinen "Spikes: off / light / medium / strong" = fönster om ±2/4/8 bilder, sparas som `spikes` på raden): ett filter, inte en redigering. `SeriesRow._view()` läser raden genom `despike()` (`data-series.js`): värden som ligger längre från grannarnas median än några typiska steg (bruset och kurvans lutning räknas in, så vanligt brus flaggas inte; spikarna själva påverkar inte stegmåttet) får den medianen. Filtret syns i vågformen, i auto-omfånget och i det som skickas, och "off" visar datan som den är. Det rör inte filen, så en videorad lyfts inte ut av det. Börjar du rita med filtret på skrivs det filtrerade resultatet först in i filen (`_bakeSpikes`, ett steg för ångra) och filtret slås av.
- Auto-omfånget (lägsta/högsta i datan) räknas om efter en ändring och med spike-filtret, så när spikarna är borta fyller kurvan 0–1 igen. Skriv in 0=/1= för att hålla det fast.

**Videorader.** Första ändringen (första ritdraget, inte dubbelklicket) lyfter radens uppmätta spår ut till `Data/<video>.<rad>.csv` (`time` + värde 0–1 per bild, `_detach` i `wa-video-input.js`). Därefter läser raden sina värden från filen (sparas som `track` på raden i `inputs.json`), raden märks "edited · Revert", och en ny analys av videon rör den inte. **Revert** raderar filen och mäter från analystabellen igen (kräver att analysen finns kvar). Filen kan också öppnas i ett kalkylprogram; den läses då i det format den sparats i (`sniffCsv`) och skrivs tillbaka likadant. Ett borttaget rad-spår lämnar filen kvar i `Data` (som analystabellerna).

### Inställningar per mappning (målknappar)

Knappen för en mappning (en "pill" med parameterns namn, `js/input/target-pills.js`) markeras med ett klick (blå ram, inget nytt mappningsläge). Då visas en rad knappar under den, och ett klick utanför (när ingen mappning pågår) lägger bort dem. Raden har: **invertera** (⇅), **f′ / f″ / f‴** (1:a–3:e derivatan), **gate** (⊓) och **remap** (sikte; det klick på knappen gjorde förut, och inställningarna följer med). De valda inställningarna syns som små tecken på knappen. En mappning är `{ varName, direct?, inputVar?, invert?, mode? }` med `mode` = `"d1" | "d2" | "d3" | "gate"` (inget = värdet), sparas som vanligt i `inputs.json`.

- `mappingOutput(mapping, norm, derivative)` avgör vad som skickas: värdet, derivatan eller gate (1 när värdet är över ca 0,55, 0 under 0,45 — hysteres så att ett värde på gränsen inte fladdrar), och sedan, vid invert, 1 − det. Radens egen invert gäller först och mappningens ovanpå, så är båda på blir det normalt igen. Skickas bara när det ändrats.
- Derivatan (`SeriesRow._derivatives`) räknas på radens värden efter omfång, invert och spike-filter, med centrala differenser längs spelfältet (upprepat för 2:a och 3:e), och skalas så att de 1 % brantaste hamnar vid ändarna: 0,5 = ingen förändring, över = stiger, under = faller. Räknas om bara när något av det ändras. Spikar i datan gör alltså derivatan platt: använd spike-filtret.
- Dataraderna och videoraderna har alla fem; kamerarader har bara invert och gate (en derivata behöver en historia).

### Video (2026-11-17)

Tredje sektionen (`wa-video-input.js`): en videofil som inputkälla, vid sidan av live-
kameran. Samma trackers (hand/body/face, `js/input/mediapipe.js` delas med kameran) körs
över hela filen en gång, punkterna för varje bildruta sparas som CSV, och en rad —
gjord som en kamerarad: "+", hand|body|face, klicka en eller flera punkter, `map…` — läser
sina värden ur tabellen och fungerar som en CSV-rad.

- **Analys** (`js/input/video-analysis.js`): **per modell, över hela videon, vid första
  användningen**, med förloppsindikator och Cancel. Kostnaden är detektorn per bildruta,
  oavsett hur många punkter som önskas, så alla modellens punkter sparas och varje senare
  rad är gratis och direkt. Bilderna tas genom seek per bildruta (exakt, till skillnad från
  snabbspolning), i ordning med en egen tracker i VIDEO-läge. Hastighet 30/15/10 bilder per
  sekund. "Analyse again" kör om och räknar om raderna. Vänster/höger hand följer samma
  byte som kameran (MediaPipe antar spegelvänd bild). Blir det ändå fel väg för en video (en spegelvänd inspelning, till exempel) byter knappen **Swap left/right** på handanalysen plats på de två händerna i tabellen (`swapHands`), skriver om CSV-filen och räknar om raderna. En webm från MediaRecorder saknar
  längd i headern; `ensureDuration()` hittar den.
- **Lagring** (`js/input/landmark-table.js`): `Data/<video>.<modell>.csv` — `time` i
  sekunder, sedan `<punkt>x/y/z` (ansiktet bara x/y, tre decimaler; övriga fyra), tomt där
  en punkt inte hittades. Mappen `Data` skapas vid behov. Filen läses också av CSV-sektionen
  (tidsaxeln hittas av sig själv). En uppladdad video läggs i en mapp `video` om det finns en,
  annars överst; över 100 MB visas en varning (VFS ligger i RAM).
- **Rader** (`js/input/video-series.js`, `measures.js`): samma mått som kameran (en punkt
  horisontellt/vertikalt/båda, avstånd, area) men omfånget är det hela videon täcker, så
  inget behöver kalibreras genom att röra sig; en videofil visas som den är, så punkter
  speglas inte. `measures.js` är utbruten ur kamerakoden (provas av `scripts/test-measures.mjs`).
- **Luckor**: en punkt som saknas en kort stund (≤ 0,5 s) överbryggas med en linje, en längre
  frånvaro håller sista värdet tills punkten kommer tillbaka (`fillGaps` med `times`,
  `MAX_GAP_SECONDS`). Filen behåller luckorna.
- **Klockan**: videon blir spelfältets tidskälla (`inputTransport.setTimebase`), så längden
  är videons och PLAY/STOP/scrub/zoom flyttar bild och data tillsammans; videons ljud spelas
  (högtalarknappen stänger av det). Punkterna visas över bilden ur tabellen, också vid scrub.
- **Sparas** i `inputs.json` under `"video"` (`videos: [ … ]` — en video i taget i gränssnittet,
  strukturen är en lista). Provas med `node scripts/test-landmarks.mjs`.
- **Spela in från kameran** (`● Rec` bredvid Start i Web Camera, aktiv när kameran går;
  `js/input/video-recorder.js`, `video-files.js`): MediaRecorder på kamerans ström, bara bild
  (kameran öppnas utan ljud; mikrofonen läggs till på begäran), kamerans egen ospeglade bild (så som en videofil läses och
  analyseras), MP4 där webbläsaren kan annars WebM, 2,5 Mbit/s. Rutan "sound" intill Rec tar
  med mikrofonen (frågas först då; 128 kbit/s; vald inställning minns på den här datorn,
  `localStorage`); nekas mikrofonen spelas bilden in ändå och det sägs under sparfilen. Stoppar man (eller stänger av
  kameran) sparas filen som `video/recording-<datum>-<tid>.<ext>` — mappen `video` skapas om
  den saknas (hittas oavsett versaler). Över 100 MB varnar en ruta; vid 500 MB stoppar
  inspelningen själv och sparas. Under inspelningen visas tid och storlek (orange över 100 MB).
  "Use as video input" öppnar filen i Video-sektionen (frågar först om en video med rader redan
  är öppen) och fäller upp sektionen; filen finns också alltid under *From the project…*.
- **Ljud i WAXML-grafen — förberett, väntar på waxml.js (2026-11-24):** videons ljud ska gå in
  i grafen via ett eget `<MediaElementAudioSourceNode element="#video"/>` (inte via
  `MediaStreamAudioSourceNode`, som ber om mikrofonen). Förslaget till waxml.js-ändringarna
  ligger i `docs/waxml-audio-sources-spec.md`. WAW-sidan (`js/waxml-integration/video-sound.js`,
  rena delen i `sound-node.js`, prov `node scripts/test-video-sound.mjs`) är stum tills
  `window.waxml.mediaElements` är en `Map` och schemat känner elementet; då registreras
  `<video>` under nyckeln `video`, ett element läggs på rotnivå om inget pekar på det, och
  högtalarknappen sätter `muted` på elementet (vilket tystar grafen). Transporten anropar
  `waxml.init()` vid PLAY så att kontexten är vaken. Mikrofonen berörs inte.

## View-meny, Library (DEMO) och Share-dialogen (nytt, 2026-09-10/13)

`js/state/view.js` exporterar `viewState`, ett minimalt singleton-state
(`"workstation"` | `"library"`) helt fristående från `xmlStore`/`vfs`/
`playerStore` — poängen (per Hans) är att det riktiga projektet ska
fortsätta köra live i bakgrunden precis som i Workstation oavsett vilken
vy som visas, ett vy-byte river eller laddar aldrig om något, det bara
togglar vilken del av DOM:en som är synlig (`app.js`s `applyView`, som
döljer/visar `<main>`, `<wa-bottom-bar>` och `<wa-library-view>` i tur och
ordning och byter `<title>`).

`<wa-view-menu>` (`js/components/wa-view-menu.js`) är headerns tredje meny
och togglar mellan de två vyerna. **Library (DEMO)**
(`js/components/wa-library-view.js`) är en medveten sketch av en framtida
publicerings-/distributionsvy — ett Spotify-likt bibliotek av
"produktioner" där det riktigt öppna projektet alltid ligger mitt i en
lista av tio påhittade produktioner (namn/skapare/beskrivning — allt
genererat, inga externa tjänster inblandade) och alltid är markerat som
"Your project"/aktivt. Projektets egen beskrivning i högerspalten är
**inte** slumpad text utan en riktig, genererad sammanfattning
(`describeRealProject`) som räknar Sections/transitions/Layers/Stingers/
ljudfiler/Mixer-kanaler direkt ur `xmlStore.root`. Bottombaren återanvänder
`<wa-player-bar minimal>` rakt av (samma delade `xmlStore`/`playerStore`-
singletons gör att den automatiskt skickar exakt samma
`trig()`/`setVariable()`-anrop som header-instansen tidigare gjorde) —
`minimal` är ett rent CSS-attribut på `wa-player-bar.js` som döljer
Play-knappen/selector-fältet/"+"-knapparna och bara visar Stop, de
befintliga shortcuts-knapparna och Var-rattarna.

**Share-dialogen** (File-menyns "Share..."-post, `wa-share-dialog.js`) är
en modal overlay ovanpå Workstation som wrappar `wa-api-view.js` — den
komponenten var tidigare en egen top-level "API"-vy (View-menyn hade en
tredje post för den), men bor numer bara här. Innehållet är i övrigt
oförändrat: instruktioner + fyra genererade kod-exempel (HTML-`<script>`-
tagg, HTML-attribut, JavaScript-API) byggda live från det öppna
projektets root-nivå `<Command type="trig">` och `<Var>`, plus en riktig
**Export...**-knapp (nytt, 2026-09-18) som faktiskt bygger och laddar ner
ett embeddningsbart zip-paket via `exportProjectAsZip()` — se
"Projektets livscykel" ovan för hur den skiljer sig från Save/Save As.

## Schemat (XSD)

`js/xml-editor/schema-parser.js` tolkar `schemas/waxml.xsd` (laddas som
appens default-schema i `app.js`) till ett enkelt JS-objekt
(`{ rootElements, elements: { TagName: { allowedChildren, allowedAttributes,
allowsText, allowsAnyAttribute } } }`), inklusive upplösning av namngivna
`simpleType`/`attributeGroup`/`group`-referenser och `xs:union`-typer (en
attributtyp som kan vara flera annars orelaterade former, t.ex. `gain`:
ett 0–1-tal ELLER en `"-XdB"`-sträng ELLER ett matematiskt uttryck).
Schemat driver praktiskt taget hela redigeringsupplevelsen: Inspectorns
kontroller per attributtyp, trädets "lägg till barn"-meny, Mixerns
filter-typ-meny (samma `type`-enum som `<BiquadFilterNode>` deklarerar).

En redan hittad och fixad bugg här (2026-08-30): `applyBaseKeyword` satte
en förvald `minValue=0, maxValue=100` på alla decimal/heltal-attribut
**innan** de riktiga `xs:minInclusive`/`maxInclusive`-facetterna lästes,
vilket gjorde att `applyFacets`s "bara fyll i om `undefined`"-koll aldrig
fick chansen att ta över — `gain`s riktiga 0–1-gräns (`gainValue`-typen i
XSD:t) syntes aldrig i Inspectorns slider, som visade 0–100 istället.

## Mixer-vyn (den mest komplexa panelen)

`js/components/wa-mixer-view.js` (~3100 rader) är en egen, stor arkitektur
värd att känna till separat — se
[components-reference.md](components-reference.md#wa-mixer-viewjs) för
detaljer om channel-strip-layouten, filter/insert/send-sektionerna, och
solo/blend/quantize-designet. Motorsidan (`waxml.js`) för solo/blend/
quantize är **inte** byggd än — se
[mixer-solo-engine-todo.md](mixer-solo-engine-todo.md).

**Bara element med ett riktigt ljudsignalvärde får en egen channel strip**
(nytt, 2026-09-21) — `<Mixer>`s barn filtreras genom `hasAudioSignal()`
(`MIXER_NO_SIGNAL_TAGS = {Var, Send, Envelope}`): en variabeldeklaration,
ett aux-send (hör hemma inuti en `<Chain>`, inte som egen kanal) respektive
en automationskurva är inga egna ljudkällor. `<Include>` räknas **inte**
hit (rättat efter en första felaktig gissning) — den drar in ett helt
annat WAXML-dokument och har ett riktigt eget ljudutflöde, som en
sub-master.

**Var-styrd solo** (nytt, 2026-09-05): när `<Mixer solo="$namn">` pekar på
ett `<Var>` (`isVariableControlled`, se `variable-references.js`) låses
både den stora crossfade-slidern och varje kanals egen Solo-knapp mot
direkta klick — `waxml.js`s Watcher äger redan positionen, ett klick här
skulle bara slåss med den. Bugg som täpptes till i samma veva: de
per-kanal-lamporna tände aldrig vid `$var`-styrd solo (räknades tidigare
bara som "aktiv" om `soloRaw` gick att `parseFloat`:a), och slidern läste
aldrig tillbaka det verkliga live-värdet alls.

## Undo/Redo (nytt, 2026-09-01)

`js/project/edit-history.js` är en enda kombinerad ångra/gör om-stack som
täcker **både** `xmlStore` och `vfs` tillsammans (en fil-drag och en
attributändring hamnar på samma logiska "steg" om de händer nära i tid).
Snabba ändringar i följd (t.ex. att dra i en slider) coalescas till ett
enda ångra-steg via en 500ms idle-debounce, keyed på den *första*
ändringen i en burst — `commitBurst()` kan tvingas fram tidigt av
`undo()`/`redo()` själva, så Cmd+Z direkt efter en enda klick-ändring
ångrar rätt sak istället för att vänta in debouncen. `applyingHistory`
gate:ar bort att en ångra/gör om-operation själv råkar spelas in som ett
nytt steg. Historiken nollställs (`resetEditHistory()`) vid varje nytt/
öppnat projekt.

Tangentbordsgenvägarna (Cmd/Ctrl+Z, Cmd/Ctrl+Shift+Z eller +Y) är globala
men hoppar över redigerbara fält — letar igenom shadow-DOM-gränser
(`while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;`)
för att hitta det *faktiska* fokuserade elementet, så native textfälts-
ångra inte kapas.

## Multi-select, kopiera/klipp ut/klistra in (nytt, 2026-09-06/07)

`xmlStore` fick en riktig multi-selektion (`selectedNodeIds`, en `Set` som
alltid innehåller `selectedNodeId` när den är satt) utöver den gamla
enkel-`selectedNodeId` — `toggleNodeSelection(id)` (Cmd/Ctrl-klick) och
`selectRange(ids)` (Shift-klick, den *synliga* rad-ordningen räknas ut av
den anropande vyn, t.ex. `wa-xml-tree.js`s `_flatten()` eller
`wa-file-manager.js`s `_flattenVisibleIds()` — `xmlStore` självt har ingen
uppfattning om vad som är synligt just nu). `wa-edit-menu.js` (headerns
tredje meny, se ovan) driver Undo/Redo/Copy/Cut/Paste, med samma
Cmd/Ctrl+C/X/V-genvägar, skippade i redigerbara fält
(`isEditableContext()`, samma vakt `edit-history.js`s Undo/Redo redan
använder).

- **Copy** snapshottar den aktuella markeringen by reference (ingen
  kloning än) — `_topLevelSelection()` filtrerar bort en markerad nod vars
  förälder också är markerad (en förälder drar redan med sig sina barn).
- **Cut** rör **inte** dokumentet alls förrän en lyckad paste — bara
  id:n markeras som "väntar på flytt" (`clipboardCutIds`, läst av
  `wa-xml-tree.js` för en streckad "markerad för klipp"-stil); Escape
  släpper en väntande cut utan att flytta något (`clearPendingCut`).
- **Paste** validerar varje klippbords-nods tagg mot målets
  `schema.allowedChildren` **innan** något rör dokumentet — antingen
  landar alla noder, eller ingen (`wa-edit-menu.js` visar en
  `showToast()`-varning vid avslag, `js/ui/toast.js`, ny minimal
  toast-modul, se komponentreferensen). En kopia klonas fräscht per
  paste (nya id:n varje gång, samma `idMap` som `wa-xml-tree.js` läser
  för att bära över hopfällt/expanderat state till klonen) — en cut
  reparenterar i stället noden på plats med samma id, en gång, sen töms
  klippbordet.

## File Manager: multi-select, mappdrop och namnkollisioner (nytt, 2026-09-15/18)

`wa-file-manager.js` fick sin egen, separata Finder/Explorer-stil
multi-selektion (`_selectedIds`, samma Cmd/Ctrl/Shift-klick-konvention som
`xmlStore`s ovan, men en helt egen `Set` — filträdet har ingen koppling
till XML-editorns markering). Skild från den delade `selection`-singleton
(`state/selection.js`), som fortfarande bara pekar på **en** "aktiv" fil
(drivet av File Managers senaste klick) — `_setActiveSelection` håller de
två synkade utan att en extern `selection`-ändring kollapsar en pågående
multi-markering.

- **Namnkollision vid uppladdning/flytt** (nytt, 2026-09-18): droppar man
  en eller flera filer (från Finder, eller genom att dra dem till en annan
  mapp internt) på en mapp som redan har en fil med samma namn, frågar
  appen en gång — `wa-file-conflict-dialog.js`, samma imperativa
  `await openFileConflictDialog(names)`-mönster som `wa-voice-picker.js`
  — Replace/Keep both (Finder-stil omdöpning, `"kick.wav"` →
  `"kick (2).wav"`)/Cancel (hela batchen, inte bara de kolliderande
  filerna). En `.zip` packas alltid upp direkt och kan aldrig kollidera
  på det här sättet — den blir aldrig själv en fil i mappen.
- **Riktigt mapp-drop från OS** (nytt, 2026-09-16): `dataTransfer.items`
  + `webkitGetAsEntry()` läser en riktig `FileSystemEntry` (rekursivt för
  en katalog) i stället för `dataTransfer.files`, som annars plattar till
  en dropped mapp till en oanvändbar noll-byte-"fil". Läses av synkront,
  innan något `await`, eftersom `dataTransfer`s egen item-lista bara är
  giltig under själva drop-eventets synkrona körning.
- **Ljudfil-förhandsvisning kräver nu dubbelklick** (nytt, 2026-09-16):
  ett enkelklick väljer bara; dubbelklick på just en ljudfil (`.mp3/.wav/
  .ogg/.m4a`, `isPreviewableAudioFile`) visar OCH startar uppspelning av
  dess waveform-preview i en ny, alltid monterad `wa-file-preview.js`
  (panel 1-oberoende, lyssnar direkt på `selection`) — allt annat
  (mappar, `.xml`-filer) aktiverar/öppnas fortfarande på ett enkelklick,
  precis som förut. Ett rent klick-och-dra (ingen föregående separat
  klick) uppdaterar bara File Managers egen lokala highlight, aldrig den
  delade `selection` — annars bytte Preview-panelen fil så fort
  drag-tröskeln passerades, innan användaren ens släppt.

## Section Preview — DAW-vyn för `<Section>` (nytt, 2026-08–09)

`js/components/wa-section-view.js` (stor fil, se
[components-reference.md](components-reference.md) för detaljer) är den
mest komplexa vyn i Preview-panelen: ett Logic/Ableton-likt arrangefönster
för en markerad `<Section>`, med egen transport, zoom och drag-redigering.
Centrala drag:

- **Layout**: en rad per `<Layer>` (LAYERS) och en rad per `<Stinger>`
  (STINGERS), delat 80/20 med en dragbar delare (`.stinger-divider`) —
  Layer-arean har alltid minst en rads höjd reserverad, Stinger-arean
  minst en linjals höjd.
- **Zoom**: H/V-knappar (fasta steg) plus pinch/Ctrl+scroll (kontinuerlig,
  `_onWheelZoom`) — pinchens `deltaX`/`deltaY` styr H (`pxPerSecond`) och V
  (`rowHeight`) **oberoende av varandra**, och horisontell zoom håller
  tidspositionen under muspekaren visuellt fast (läses av före, återställs
  som ny `scrollLeft` efter omritning).
- **Tidslinjen växer dynamiskt** (`_ensureTimelineCovers`) istället för
  att vara hårdkodad till ett fast antal takter — triggas av scroll nära
  högerkanten och av uppspelningens egen autoscroll, så en loopande
  `<Layer>` fortsätter rendera repriser istället för att ta slut i tomrum.
- **Loop-markören** (repristecken: tunt+tjockt streck + två prickar,
  vitt) sitter vid en `<Layer>`s effektiva `loopEnd` — dragbar (skriver
  `loopEnd` som musikalisk position, `bar.beat.offbeat`), dubbelklick i
  en Layer-rad sätter `loopEnd` direkt till klickpositionen (grid-snappad).
- **`<Segment>`s längd** är dragbar från högerkanten
  (`_buildSegmentResizeHandle`) — skriver `length` i sekunder.
- **Namnbyte** (Layer/Stinger radetikett, Segments box, Section-labeln i
  transportraden, samt tempo/taktart) är dubbelklicks-redigerbara inline,
  samma mönster som Mixerns egen channel-strip-namnbyte — skriver `label`
  (eller `tempo`/`timeSign`/`id` för transportradens fält) direkt på
  `xmlStore`.
- **`<Stinger>`**: en dragbar "anchor"-linje styr `quantize`; fyra
  referensstreck (takt 0, anchor, och två till i samma avstånd) visas
  permanent, inte bara under drag. Ett triggat `<Stinger>` (dubbelklick,
  bara under uppspelning) får en egen live positionspekare
  (`_activeStingerTriggers`), beräknad relativt takt 0 i dess eget
  quantize-raster.
- **Filsläpp**: en fil släppt på ett `<Segment>` eller `<Stinger>` i den
  här vyn lägger till en ny `<Option>` (befintlig bar `src` på
  elementet blir automatiskt en egen `<Option>` före den nya) — skiljer
  sig medvetet från XML-trädet, där samma drop bara skriver om `src`
  rakt av.
- **Schema-validering vid drag-and-drop** i XML-trädet (`wa-xml-tree.js`):
  ett drop visar aldrig en dropp-indikator och committar aldrig en
  omflyttning som skulle bryta mot `allowedChildren` (t.ex. en `<Layer>`
  i en `<Layer>`).
- **Per-rad Layer/Stinger-kontroller** (`_buildLayerControls`, nytt
  2026-09-11, delvis pausat 2026-09-15): tänkt att vara en volymfader+VU,
  Mute/Solo-knappar och en output-routingknapp, identiska för `<Layer>`
  och `<Stinger>` (samma attributnamn `gain`/`mute`/`output` på båda).
  **Just nu är bara output-knappen faktiskt synlig** — fader/Mute/Solo är
  medvetet avstängda i koden (`wrap.appendChild(...)`-anropen är
  utkommenterade) tills en känd bugg är åtgärdad; koden för dem finns kvar
  intakt (`_buildGainFader`/`_buildMuteButton`/`_buildSoloButton`) och slås
  på igen med en enrads-ändring. Solo saknar ett eget XML-attribut helt —
  klick mutear alla ANDRA syskon av samma tagg (Layer/Stinger är separata
  solo-pooler) via samma `_writeMute` Mute-knappen använder, så resultatet
  är oskiljbart från att ha mutat alla andra för hand; bara S-knappens
  egen highlight lever i minnet, aldrig sparat.
- **"Reveal"-gest** (nytt, 2026-09-08): `xmlStore.selectNode(id, { reveal:
  true })` är ett tredje, explicit läge utöver vanlig markering/`open` —
  ber `wa-xml-tree.js` expandera varje hopfälld förälder till noden och
  scrolla in den i vyn. Bara satt av en dubbelklickning på en Layer-etikett
  eller en Segment/Option-box här (och motsvarande i Composition-vyn) —
  aldrig av en vanlig enkelklickning eller ett filsläpp, som inte får rycka
  undan trädets egen scroll-/fäll-state under användaren.

### Färger i Section Preview (nytt, 2026-12-17)

Utseendet följer Logic: mellangrå spårrubriker och linjal, mörkare spelyta med en linje vid
varje takt (mörk) och slag (svag), och regioner i spårets färg. Ett spår (`<Layer>`, `<Stinger>`)
får en slumpmässig färg första gången det visas. Paletten (`REGION_PALETTE`) har 16 dämpade,
sobra toner, några ljusa och några mörka. Slumpen (`pickColor`) väljer bland färger som skiljer
sig tydligt från syskonspårens (CIE Lab-avstånd, `colorDistance` ≥ `MIN_COLOR_DISTANCE`); finns
ingen sådan tas en av de tre som kommer närmast, aldrig en redan använd så länge någon är oanvänd.
Sparade färger från äldre projekt (den första, starkare paletten) ändras inte. Spårets nummer visas i färgen längst
till vänster i rubriken. En `<Segment>`/`<Option>` visar spårets färg om den inte fått en egen.

- **Region:** helfärgad box med ett namnband överst (`BOX_HEAD`, 13 px) och vågformen under.
  Vågformen och namnet är svarta på en ljus region och vita på en mörk (`isLight`, den nivå där
  svart har mer kontrast än vitt). Markerad region blir ljusare, och vågformen väljs för den
  ljusare färgen. Allt detta räknas ut i `js/utils/colors.js` (`regionStyle`), utan DOM, och
  provas av `node scripts/test-colors.mjs`. Rutorna får sina färger som CSS-variabler
  (`--box-fill`, `--box-head`, `--box-border`, `--box-fg`).
- **Färgväljaren** ligger i verktygsraden till vänster om rutnät och zoom (`<wa-color-picker>`
  med `palette` satt till `REGION_PALETTE`; ny egenskap och `disabled`). Den är släckt tills
  något färgbart är markerat och sätter färgen på allt markerat (Layer, Segment, Option,
  Stinger). Ett spårs färg ändrar det som ärver den; ett segment som fått en egen färg behåller den.
- **Loopområdet** (2026-12-17, ersätter repristecknet): i mellanrummet ovanför varje Layer ligger
  en tjock linje i Layerns färg med en liten hake i vardera änden (`_buildLoopArea`, byggd av
  `_buildDropZone`; gapet över Layer *i* hör till zon *i*). Området börjar alltid på takt 1 och
  högerhaken dras (snäpper mot rutnätet, minst en rutnätsenhet) och skriver Layerns egna `loopEnd`.
  Ett klick stänger av loopen: `loopEnd="off"` skrivs i XML, området blir nästan genomskinligt och
  slutläget sparas i `workstation-state.json` under `"sectionLoops"` (`{ layerId: "3.1.00" }`,
  `getLoopMemory()`/`applyLoopMemory()`, händelsen `loops-change`). Ett nytt klick sätter tillbaka
  det sparade slutet. Saknas ett sparat slut (loopen var `off` i XML från början, eller Layern har
  ingen loop) visas och används, i den ordningen: Sectionens/Compositionens `loopEnd`, annars
  Layerns innehåll avrundat uppåt till hel takt. Ett drag aktiverar också loopen. Posterna
  gäller bara avstängda loopar och rensas vid aktivering; raderade Layers rensas inte.
- **Sparas** i `workstation-state.json` under `"sectionColors"`: `{ "<elementets id>": "#rrggbb" }`
  (`getColors()`/`applyColors()`, händelsen `colors-change`). Nyckeln är elementets `id`-attribut,
  det som överlever sparande och inläsning; byter man `id` förlorar elementet sin färg. Posterna
  för borttagna element rensas inte. Ett nytt eller öppnat projekt (`project-reset`) börjar utan färger.

## Composition Preview — vy för spelsekvensen av Sections (nytt, 2026-09-05→21)

`js/components/wa-composition-view.js` (~1770 rader) är en syster-vy till
Section Preview på samma nivå i `wa-preview.js`s state-`Map` (`"section"`
respektive en ny egen state för Composition) — samma grundlayout (linjal
överst, rader nedanför, pinch/knapp-zoom) men raderna visar hela
`<Composition>`s `<Section>`-barn i spelordning i stället för en enskild
Sections `<Layer>`-spår. Ingenting importeras från `wa-section-view.js`
självt (den filen är en enda stor, hopkopplad klass) — bara den DOM-fria
matten i `section-model.js` återanvänds, zoom/linjal/drag-teknikerna är
avskrivna, inte importerade.

- **Reguljära Sections** (utan `from`/`to`) loopar tills en annan Section
  triggas; **"transition"-Sections** (`from`/`to` satta) spelar
  automatiskt mellan två reguljära Sections vid en synk-punkt
  (`syncTo`-attributet — schemats gamla `quantize` döptes om till
  `syncTo` 2026-09-07, se `schemas/waxml.xsd`). Motorsidans egna
  auto-val av rätt transition (`from`/`to`/`syncTo`) byggs parallellt av
  Hans i `waxml.js`, med delvis annan/placeholder-syntax — den här vyn
  producerar bara schema-korrekt XML och gör sitt bästa för
  live-trigger-/pending-feedback tills båda sidor är i mål.
- **`tempo`/`timeSign`-arv vid skapande** (nytt, 2026-09-21): en ny
  reguljär Section kopierar `tempo`/`timeSign` explicit från sin
  `<Composition>`-förälder redan vid infogning (`xmlStore.insertNewChild`),
  inte bara via den vanliga live-attributarvskedjan (se
  `attribute-inheritance.js`). En ny **transition** gör tvärtom och ärver
  i stället från sin "to"-Sections *effektiva* värde (`_insertTransition`)
  — per Hans ska en transition spela i den takt/taktart den *anländer
  till*, även när "to"-Sectionen själv overridar Compositionens värde.
- **`<Composition>` är nu raderbar** (nytt, 2026-09-21): Backspace/Delete
  på en direkt markerad `<Composition>` tar bort den — tidigare hanterade
  bara `wa-section-view.js`s egen `_onKeyDown` Section-radering (även av
  en Section vald inifrån sig själv), ingen vy lyssnade på en direkt
  markerad Composition. Samma `defaultPrevented`-vakt som
  `wa-player-bar.js`/`wa-bottom-bar.js` använder, av samma skäl: flera
  oberoende `keydown`-lyssnare på `document` måste stoppa varandra så
  inte en enda Backspace kaskadar (`removeNode` väljer den borttagna
  nodens *förälder* som ny markering, vilket annars skulle trigga den här
  vyns egen Composition-raderingslogik en gång till, direkt efter).
- **Multi-select + kopiera/klipp ut/klistra in**: samma delade
  `xmlStore`-mekanik som resten av XML-editorn (se eget avsnitt nedan) —
  ingen egen implementation här.
- **Playhead** följer den riktiga motorn, inte bara det senast
  app-triggade valet — `_onSectionTrig` lyssnar på `waxml.js`s egen
  "en Section är på väg att låta"-event (`section`/`time`/`delay`), ingen
  gissning eller klient-sidig uppskattning av väntetid längre.

## WAM-inserts och IO-routing (nytt, 2026-08–09)

- **WAM-inserts** (`js/wam/wam-catalog.js`, `wa-wam-picker.js`,
  `wa-wam-stack.js`, `wam-gui.js`, `wa-wam-view.js`): en channel strip i
  Mixern kan få ett eller flera `<Wam>`-insert. Vid val från katalogen
  förhandsdeklareras **alla** modulens parametrar som `<Parameter>`-barn i
  en enda batch (`ensureParametersDeclared`) så att första ratt-touchen
  inte triggar en störande strukturell ombyggnad. `getLiveObjects`
  matchar mot XML-`id`-**attributet** (`[id='...']`), inte det interna
  trädid:t — lätt att blanda ihop.
- **IO-routing** (`js/xml-editor/io-routing.js`, `wa-io-picker.js`): ett
  klick på `output`/`input`/`bus` i Inspector öppnar en förankrad,
  hierarkisk popup (samma expand/collapse-konvention som XML-trädet) för
  att välja mål-`id` istället för att skriva `#id` för hand. Dessa tre
  attribut (plus `<OscillatorNode>`s `type`) tvingar alltid en full
  graf-ombyggnad vid ändring (`XmlStore.ROUTING_REBUILD_ATTRS`) — waxml.js
  har ingen live-property-koppling för routing.
- **Attribut-arv**: `Layer`/`Section` visar och tillåter redigering av
  ärvda värden (`fadeTime`/`loopEnd`/`changeOnNext`/`tempo`/`timeSign`)
  från närmaste förälder (Section → Composition), enligt waxml.js egna
  defaultvärden (`js/xml-editor/attribute-inheritance.js`).

## File-menyn — Save/Save As/Share (nytt, 2026-09-03; förenklad 2026-09-14)

`js/components/wa-file-menu.js` + `js/project/project-manager.js`:

- **New/Open/Save/Save As/Share...** med standardgenvägar (⌘N/O/S, ⇧⌘S —
  Cmd/Ctrl beroende på plattform) för de fyra första. Cmd/Ctrl+N/O kan inte
  alltid ta över webbläsarens egna reserverade genvägar; Save/Save As gör
  det tillförlitligt.
- **Native filväljare** (File System Access API, `showOpenFilePicker`/
  `showSaveFilePicker`) används där webbläsaren stödjer det (Chrome/Edge),
  med den klassiska `<a download>`-varianten som fallback. Ett projekt
  öppnat via den native väljaren behåller sitt filhandtag, så en vanlig
  Save skriver tillbaka direkt utan att fråga igen.
- **Share...** öppnar `<wa-share-dialog>` (se eget avsnitt ovan) — dit
  flyttade den gamla "Export Project..."-posten (bygger nu ett annat zip
  än Save/Save As, se "Projektets livscykel" ovan).
- Nya `<Section>`-element får en unik `class` automatiskt (A–Z, sen
  A1/B1/…) så de är direkt användbara som PLAY/STOP-trigger-selektor.

**Templates borttaget ur menyn (2026-09-14):** File-menyn hade tidigare
även en Templates-sektion (en post per undermapp i `templates/`, listad
via `templates/manifest.json`) — den togs bort i samma förenkling som
flyttade Export till Share-dialogen. `js/project/template-loader.js` och
`project-manager.js`s `loadTemplate()`/`listTemplates()` finns kvar i
koden och fungerar, men har **ingen anropande UI längre** — död kod tills
något (Templates-menyn igen, eller en ny ingång) faktiskt kallar dem.

## Panel-layout: öppna/stäng och zoom (nytt, 2026-09-03/04)

- Att öppna en panel (t.ex. Code eller File Manager) tar nu synligt plats
  från grannpanelerna istället för att osynligt klämmas ihop till
  ingenting — men **inte** via kontinuerlig CSS `flex-shrink` (gjorde
  bredd-draget i resize-handtaget märkbart laggigt), utan via en
  engångs, explicit breddöverföring från en specifik granne vid
  öppning/stängning (`wa-panel.js`).
- Generisk pinch-zoom på panelnivå (`wa-panel.js`) är borttagen — fanns
  bara kvar i Preview-panelen (`wa-preview.js`), där den ser bra ut för
  Mixer/övriga vyer som inte har egen semantisk zoom (Section Preview har
  sin egen, se ovan, och stoppar propagering dit den generiska aldrig
  når).
- Horisontell svep-navigering som råkade trigga webbläsarens bakåt/framåt
  är blockerad globalt (`overscroll-behavior-x: none`).

## Var-mappningseditorn och nodbaserade parameter-förhandsvisningar (nytt, 2026-09-24/28)

Markerar man ett `<Var>` visar Preview-panelen numer en egen, nodbaserad
editor för hela dess mappnings-pipeline (`js/components/wa-var-view.js`,
alltid monterad och `xmlStore`-lyssnande, samma "sticky"-mönster som
`wa-mixer-view.js`/`wa-section-view.js`) — en vertikal kedja av kort:
**Mapping** (en interaktiv X/Y-graf för `mapin`/`mapout`, med **Curve**- och
**Pattern**-underkort i samma box, i den ordningen), en pil ner till ett
separat **Convert**-kort (dropdown/graf), plus vita/blå live-värdefält för
in-/utvärde direkt ovanpå/under respektive graf. All mappnings-matte
(`mapStage1`, `applyCurveFn`, `applyConvertFn`, punkt-hit-testning) är
porterad rent till `js/xml-editor/var-mapper-math.js` — en egen, DOM-fri
reimplementation av `waxml.js`s `Mapper`-klass (verifierad rad-för-rad mot
källan), aldrig `waxml.js` självt. En reell bugg hittades och fixades här:
`mapStage1` ignorerade tidigare ett kommaseparerat per-segment-`curve`-värde
helt (skrev alltid samma kurva oavsett segment). `js/utils/number-format.js`
(`decimalsForMax`/`formatValue`) är den delade "hur många decimaler ska ett
levande värde visa"-regeln (0–1 → 2 decimaler, 0–10 → 1, 100+ → 0) — tänkt
att gälla för alla liknande värdefält i hela appen, inte bara den här vyn
(se Chain-vyn nedan för nästa användning).

`xml-store.js`s `VAR_MAPPING_ATTRS`-regel (`mapin`/`mapout`/`curve`/
`pattern`/`convert`) tvingar fram en full ombyggnad vid varje ändring här —
ingen av dessa var tidigare kopplad till `waxml.js`s live-nudge-maskineri,
så en redigering skulle annars tyst ha gjort ingenting.

### Map-läget: koppla en `<Var>` direkt till valfri parameter (nytt, 2026-09-27/29)

`js/state/var-map-mode.js` exporterar ett minimalt, delat `EventTarget`-
singleton (`varMapMode`) med `arm(varName)`/`disarm()`/`armed`/`varName` —
ingen av modulerna som faktiskt använder det behöver importera varandra.
Varje `<Var>`-ratt (`wa-var-knobs.js`) har en liten **Map...**-knapp bredvid
namnet; att klicka den väpnar/avväpnar läget för just den variabeln (en
blinkande CSS-animation på knappen visar att det är aktivt). Medan väpnat
**claimar** varje "mappningsbar" kontroll i appen ett klick innan dess egen
vanliga interaktion hinner starta (`stopImmediatePropagation`, registrerat
före kontrollens egen drag-/klick-lyssnare) och skriver `"$namn"` till sitt
attribut i stället — samma mönster överallt:
`wa-node-inspector.js`s attributrader, varje ratt/kort i Chain-vyn (se
nedan), och `wa-mixer-view.js`s knobbar/fader. Läget **stannar väpnat**
efter en lyckad koppling (bara `stopPropagation`, inte `disarm()`) — så en
enda variabel kan kopplas till många parametrar i rad utan att klicka
Map... om och om igen. Ett klick som INTE claimas av något (`document`s
egen bubble-fas-lyssnare i `var-map-mode.js`, sist registrerad) eller
Escape avväpnar.

## Chain-vyn: nodbaserade förhandsvisningar för Web Audio-noder (nytt, 2026-09-27/29)

Markerar man en `<Chain>` (eller ett av dess barn direkt) visar Preview-
panelen `js/components/wa-chain-view.js` — samma "alltid monterad, lyssnar
själv på `xmlStore`"-vy-mönster som Mixer/Var-editorn ovan. En vertikal,
pilkopplad stapel av små kort, ett per element i kedjan i XML-ordning
(samma ordning `waxml.js`s egen `Chain.connect()` kopplar signalen i) — med
riktiga, interaktiva editorer för `OscillatorNode` (fast vågforms-graf),
`BiquadFilterNode` (riktig frekvensrespons-kurva, se nedan),
`GainNode` (en enda grå ratt, samma `.knob`-utseende som Mixerns
filter-rattar), `DynamicsCompressorNode` (klassisk soft-knee transfer-kurva
+ rattar för knee/attack/release), `WaveShaperNode` (en 4-punkts
bezierkurve-editor), plus två enkla bonus-typer (`StereoPannerNode`,
`DelayNode`). Allt annat (`<Var>`, `<Send>`, `<Mixer>`, ...) får ett
neutralt fallback-kort — medvetet inga WAXML-specifika element här.
Matten bor i tre egna, DOM-fria moduler: `js/xml-editor/biquad-math.js`,
`compressor-math.js`, `waveshaper-math.js` — samma "aldrig `waxml.js`, bara
en egen ren reimplementation" princip som `var-mapper-math.js`.

**Biquad-kurvans handtag sitter exakt på kurvan** (nytt, 2026-09-29, per
Hans-önskemål): den dragbara punkten för Q/gain placerades först på en
egen, oberoende linjär skala — visuellt fel, satt vid sidan av den
faktiskt ritade kurvan. Numeriskt verifierat (`node`-testat mot
`biquadMagnitudeDb`) att kurvans dB-höjd vid brytfrekvensen har en exakt
sluten form för 5 av 8 filtertyper: `20*log10(Q)` för lowpass/highpass,
`gain/2` för lowshelf/highshelf, `gain` rakt av för peaking — handtaget
använder nu den formeln både för att rita sig själv och för att lösa ut
Q/gain baklänges från en dragen pixelposition, så det ligger exakt på
kurvan och följer muspekaren 1:1. Bandpass/notch/allpass har medvetet INGEN
sådan koppling (deras respons vid exakt brytfrekvensen är Q-oberoende per
definition — bandpass är alltid ~0dB där, notch alltid en djup nolla,
allpass har ingen amplitud-kurva alls) och behåller en enkel oberoende
Q-skala istället.

**Q som bandbreddsruta** (nytt, 2026-10-17, per Hans — efter Logic Pros EQ): för
de typer där Q betyder bandbredd (peaking, bandpass, notch — `BIQUAD_BAND_TYPES`)
ritas ett band runt frekvensen som en ruta; dras dess vänster- eller högerkant
i sidled ändras Q och den andra kanten följer med (rutan är symmetrisk i
oktaver). Rutan syns bara när pekaren är över punkten och blir kvar medan
pekaren är inne i rutan (så kanterna går att nå) och medan punkten dras; med
touch väljs punkten genom ett tryck (rutan blir kvar) och släpps med ett tryck
någon annanstans på grafen. Kanterna ligger exakt där en peaking-kurva är
halvvägs till sin topp (dB), bandpass/notch där de är 3 dB ner: Q ↔ bandbredd
är RBJ-sambandet `1/Q = 2·sinh(ln2/2 · BW · w0/sin w0)` i `biquad-math.js`
(`qToBandwidthOctaves`/`bandwidthOctavesToQ`), `node`-testat mot den faktiska
frekvensresponsen (avvikelse < 0,02 oktav även vid 10 kHz). Lowpass/highpass
(där Q är resonans) och allpass har ingen ruta och behåller sina gamla
handtag. Samma kort används på Stage.

### Delade rattmoduler: samma drag-beteende och typad inmatning överallt (nytt, 2026-09-28/29)

Två nya, delade `js/utils/`-moduler, framtvingade av upprepade buggrapporter
om att rattar i olika vyer betedde sig olika:

- **`knob-drag.js`** (`wireKnobDrag`): den tvåriktade drag-logiken (upp
  ELLER höger ökar, ner ELLER vänster minskar, båda axlarna bidrar till
  samma delta) som ursprungligen bara fanns i `wa-var-knobs.js`, nu den
  **enda** implementationen — `wa-mixer-view.js`s `_wireVerticalDrag` och
  Chain-vyns egen motsvarighet är numer tunna wrappers runt den. En riktig
  visuell bugg hittades och fixades i samma veva: en enskild rattas
  `.knob-wrap` som satt direkt i ett vanligt block (inte en flex-rad)
  sträckte ut sig till hela kortets bredd, vilket drog dess absolut-
  positionerade tick-markeringar bort från själva ratten (som centrerades
  för sig via `align-items:center`) — fixat genom att alltid placera en
  enskild ratt i samma `.knob-row`-flexcontainer flerknopps-korten redan
  använde.
- **`param-binding.js`** (`buildParamChip`/`wireMapClaim`/
  `wireInlineTextEdit`/`isParamVarControlled`): svaret på att man inte
  kunde skriva ett variabelnamn eller matteuttryck som värde på t.ex.
  `frequency` i någon av de nya specialiserade vyerna, bara i XML-editorns
  Inspector (samma frihet schemats union-typer redan tillåter där). Chain-
  vyns kort visar nu en liten klickbar "chip" per parameter (dubbelklick
  för att skriva valfri rå text); Mixerns rattar är för trånga för en egen
  synlig etikett så där sitter samma förmåga direkt på ratten,
  **högerklick** i stället för dubbelklick (som redan var upptaget av
  "återställ till default", se `wireKnobDrag` ovan). Samma modul driver
  också Map-lägets klick-claiming (se ovan) på alla dessa kontroller. En
  parameter som just nu är en `"$namn"`-referens låser sin ratt/handtag mot
  drag (samma `.remote-controlled`-resonemang `wa-mixer-view.js`s
  `_lockRemoteControlled` redan hade) men lämnar chippen/högerklicket kvar,
  så den går att skriva om eller mappa om ändå.

## `waxml.js`-buggar hittade under Section-preview/Mixer-arbetet (2026-09)

Utöver bugglistan i `WAXML-Workstation-spec.md` avsnitt 3 (från den
ursprungliga arkitekturgenomgången) hittades och åtgärdades ett antal till
under det här arbetet — alla i `waxml.js`, alla Hans egna fixar (den här
appen redigerar aldrig `waxml.js` själv):

- **WAM host-init kördes aldrig** — fel case (`querySelector("wam")` vs
  schemats `<Wam>`) plus en ordningsbugg (`initWAMsWhenAllAreLoaded()`
  kördes innan `parseXML()` hunnit fylla `this.imports`).
- **`Music.getPosition()` returnerade en fryst stub** när `pos` var
  odefinierad — löst genom att delegera till
  `this.currentSection.getPosition()` istället för att skriva om `pos`.
- **`Bus`/`Motif.prototype.remove`** var pilfunktioner — fel `this`-bindning,
  kraschade vid teardown.
- **Distorsion vid ny `<Layer>`** — iMus-sidan av grafen hade ingen
  teardown mellan ombyggnader (ingen `.disconnect()` på Track/Bus) —
  löst med en `remove()`-kaskad genom hela musikEngine-trädet.
- **Allvarlig positionsbugg**: en `<Section>` som spelades upp efter att
  en `<Mixer>`-routad `<Layer>` (`output="#MixChan-N"`)  fanns i
  dokumentet startade positionräkningen från fel ställe (räknade i takt
  med `audioContext.currentTime` istället för från takt 1). Root cause:
  en synkron "XXX really bad hack"-rad i `Parser`s generiska nod-genomgång
  anropade `musicEngine.parseXML()` **innan** `WebAudio`s eget `_xml`
  hunnit sättas — kraschade tyst (fångades av `player-store.js`s eget
  reload-felhantering, syntes aldrig för användaren). Löst genom att ta
  bort den hacken och istället trigga `<Composition>`-parsningen efter
  `initAudio()` är klar; ett par följdfel (null-koll i `Connector.connect`,
  `iMus.stop("all")` som inte återställde `playing`/`sectionStart`
  korrekt) hittades och åtgärdades i samma veva.

## Konventioner värda att känna till innan man ändrar kod

- **Full omritning, inte diffning.** Nästan varje panel gör
  `container.innerHTML = ""` + bygger om alltifrån från `xmlStore`s
  aktuella state vid varje relevant `"change"`. Enkelt och robust, men
  betyder att DOM-referenser till "samma" element inte överlever ett
  `xmlStore`-event om du inte explicit skyddar dig med `_isLocalEdit`.
- **Strukturell vs. attribut-ändring är en medveten, genomgående
  distinktion** — påverkar om uppspelningen stoppas (`player-store.js`)
  och om en panel behöver bry sig alls.
- **Internt trädid ≠ XML `id`-attribut.** Den här distinktionen dyker upp
  på flera ställen (se `xmlStore`-avsnittet ovan) och är lätt att glömma —
  leta efter `node.id` (internt, `"node_N"`) kontra `node.attributes.id`
  (XML-attributet, det enda som är meningsfullt att spara/dela/referera
  över tid).
- **`_wireVerticalDrag`/kontinuerlig commit + `_isLocalEdit`** är det
  etablerade svaret på "dra i en kontroll → committa varje tick → höras
  live → utan att draget går sönder". Kopiera det mönstret för nya
  drag-baserade kontroller istället för att uppfinna nåt eget.

## Stage (nytt, 2026-10-15)

`<wa-panel id="stagePanel">` med `<wa-stage-view>` (`js/components/wa-stage-view.js`):
hierarkifria sidor ("vyer") där projektets författare lägger det en användare
ska se och spela med — rubrik, instruktion och valda objekt ur audio-grafen —
på x/y-positioner i en fast logisk scen (960 px bred, skalas till panelen).
Ett projekt har valfritt antal vyer (flikar överst; t.ex. en per uppgift) som
delar projektets enda audio-graf. Tänkt att återanvändas av en separat
viewer-sida (`view-id`-attributet låser en instans till en vy och slår av alla
redigeringshjälpmedel) och senare av LTI-lagret.

- **Data:** `stage.json` i projektets rot (`js/project/stage-store.js`,
  singleton `stageStore`), `{ version: 2, views: [{ id, name, items }] }`.
  Vyns `id` är slumpmässigt (hamnar i dess URL, får aldrig härledas ur namnet).
  Filen skapas först när författaren ändrat Stage; innan dess beräknas en
  default-vy = root-nivåns `<Command>`s och `<Var>`s. Elementen refereras med
  sitt `id`-*attribut* (aldrig trädets interna id). Höjd lagras aldrig. Data
  behandlas som oföränderlig (varje ändring bygger nya objekt).
- **Undo/dirty:** Stage är projektinnehåll — ingår i undo-ögonblicksbilden
  (`edit-history.js`, via storens `snapshot()`/`restore()` och händelsen
  `"edit"`) och i "osparade ändringar" (till skillnad från
  `workstation-state.json`, som är editorlayout och medvetet undantaget).
- **Item-typer:** `heading`, `text`, `command` (knapp), `var` (ratt via
  `wa-var-knobs` `setOnlyElementId`), `element` (kort via `wa-chain-view`
  `setCardNode` — samma kort som Chain-previewn, men utan kedja runt).
- **Lägga till:** dra från XML-trädet, eller från "add to Stage"-greppet i
  rubriken på ett Preview-kort (klick = lägg på aktuell vy, dra = släpp var du
  vill; samma `text/plain`-nyttolast som trädet). En Chain ger sina element
  sida vid sida. `stageStore.addNode()` är den enda vägen in.
- **Redigering:** `+ Heading`/`+ Instruction`, flytta via greppet, bredd via
  högerkanten, dubbelklick = redigera text (flikar: byta namn, duplicera,
  ta bort), Backspace = ta bort.
- **Vad en betraktare får ändra** (nytt, 2026-10-17): ett `element`-item kan ha
  `editable: [attribut…]` — de attribut den som ser sidan får ändra. Alla andra
  kontroller (reglage, chips, rullgardiner, dragpunkter, Q-rutan) ritas inte alls,
  inte bara låsta; saknas listan får betraktaren ändra allt, som förut. Kortet
  läser det via `wa-chain-view` `setCardNode(id, { editable, publicLabels })` och
  `_locked(attr)` i varje kortbyggare; `CARD_ATTRIBUTES` anger vilka attribut varje
  korttyp har kontroller för (och därmed kryssrutorna). I Stage-panelen visar en
  rad under flikarna kryssrutor för det markerade elementet (inget kryss = låst
  och dolt); Stage-panelen visar alltså samma sak som eleven. Kurvor ritas som
  vanligt (annars blir de obegripliga), men punkten på filterkurvan kan bara röra
  sig längs de ändringsbara axlarna och siffror för låsta attribut visas inte.
  Panner-kortet (3D) är bara en bild när varken `positionX` eller `positionZ` får
  ändras, annars är hela 3D-vyn rörlig.
- **Liggande och stående layout** (nytt, 2026-10-17): en vy kan ha en andra layout
  för ett högt fönster (en telefon). Varje item har då en egen placering, bredd och
  skala för varje läge; allt annat är gemensamt. Toppnivåns `x/y/w` (och `s`, skalfaktor,
  standard 1) är den liggande layouten, `portrait: { x, y, w, s }` på ett item den
  stående, och `portrait: true` på vyn säger att den har en. Liggande Stage är 960 bred,
  stående 540. Knapparna Landscape/Portrait i verktygsfältet väljer vilken layout man
  redigerar; första gången man väljer Portrait skapas den (`createPortraitLayout`: alla
  items i en kolumn i samma ordning som i liggande, i sin bredd och skala). Nya items
  hamnar sist i den andra layouten. En publik sida (`readonly`/`view-id`) väljer själv:
  `matchMedia("(orientation: portrait)")` — stående fönster ger den stående layouten
  (om vyn har en), annars den liggande — och byter live när fönstret vrids.
- **Skala och storlek:** högerkanten av ett item ändrar bredden (innehållet flyter om),
  hörnet nere till höger skalar hela itemet (`transform: scale`, 0,25–3, aldrig större än
  att det ryms), och Stage blir högre efter behov. Piltangenterna flyttar det markerade
  itemet 1 px (10 med Skift).
- **Hjälplinjer som i Apple Pages** (`js/utils/stage-snap.js`, ren modul): när ett item
  flyttas dras det mot kanter och mittlinjer hos andra items och sidan (mitt och en
  marginal på 24 px in från kanten) inom 6 skärmpixlar, och mot samma mellanrum som
  redan finns mellan andra items (efter, före, eller mitt emellan två); gula linjer
  och gap-markeringar visar vad det ligger i linje med. Samma vid breddändring (högerkanten).
  Håll Cmd/Ctrl för att slå av det under draget.
- **Markering exklusivt** (`js/state/selection-surface.js`): Stage-item och dokument-
  markering (Preview/trädet) är olika instanser, så bara en är aktiv. Väljer man något på
  Stage är Stage aktiv: Backspace/Delete och piltangenterna tas av Stage (capture-fasen,
  `stopImmediatePropagation`) och Previewns kort visas inte markerade (`surface-inactive`
  i `wa-chain-view`, bara där); ett tryck någon annanstans ger tillbaka aktiviteten till
  dokumentet. XML-editorn och Previewn delar fortfarande markering, som förut.
- **Dragbild:** när ett kort dras från Preview (eller en INPUT-rad) till Stage följer en
  liten kopia av kortet (60 %) pekaren, inte en bild av greppet (`js/utils/drag-image.js`).
- **Etiketter på Stage:** kortets id-text visar bara elementets egen `label` (aldrig
  id); en knapp (Command) utan `label` visar bara sin ikon; en ratt (Var) utan
  `label` visar inget namn (`public-labels` på `wa-var-knobs`).
- **INPUT på Stage:** en INPUT-rad (kameran) kan läggas på scenen via greppet
  i raden (`input`-item: rad + Start/Stop-knapp + live-mätare). Raderna är
  projektinnehåll och sparas i `inputs.json` (`js/project/inputs-store.js`;
  gamla projekt migreras från `workstation-state.json`); kameraval och "körde"
  ligger kvar i `workstation-state.json`. `js/state/input-sources.js` är
  registret Stage/viewer hittar källan i (framtida MIDI/OSC registrerar sig
  där med samma gränssnitt).
- **Viewer:** `viewer.html?project=<zip>&view=<vy-id>` (`js/viewer.js`) öppnar
  ett projekt ur `public/` och visar *en* vy i `wa-stage-view[view-id]` — inga
  menyer/paneler, ingen vybytare, URL utan `view` visar ingenting. Hela zipen
  laddas i webbläsaren, så "kan inte nå andra vyer" gäller sidan, inte säkerhet.
  Ingångsmotorn (`wa-webcam-input`) monteras utom synhåll. `public/manifest.json`
  byggs av `scripts/build-template-manifest.js` (samma skript som för
  `templates/`); Export-dialogens flik "Public pages" listar adresserna.
- **Bedömning:** `assessment.json` (`js/project/assessment-store.js`), en post
  per vy-id — *egen* fil så en server kan ta bort den ur det som serveras. Ren,
  deklarativ modell i `js/assessment/evaluate.js` (viktade kriterier: match,
  target, range, relation, spread; skala linear/log2; full/zero-tolerans;
  band för övergripande kommentar; `reveal` styr vad kommentarerna avslöjar).
  Inga DOM-/app-importer → samma fil kan köras på servern. `collect.js` mäter
  värdena i dokumentet (attribut, eller live-grafen vid default/`$var`),
  `run.js` kör det hela. Editor: knappen "Assessment" i Stage-verktygsfältet
  (`wa-assessment-editor.js`), "Test run" visar resultatet
  (`wa-assessment-result.js`). Viewern visar en Done-knapp för bedömda vyer och
  skickar `waw:done` på `document` (för LTI-lagret senare).
- **Inte med än:** Mixer-kanalremsor, omdöpta `id`:n följs inte, LTI-lagret,
  riktig separation mellan vyer (kräver server).

## Standardvärden för parametrar (nytt, 2026-10-16)

`js/xml-editor/default-attributes.js` är enda stället som säger vad ett
elements parametrar är när inget satts:

- **`ENGINE_DEFAULTS`** — vad ett *saknat* attribut betyder (vad motorn gör),
  i attributets egen enhet (GainNode.gain linjärt, BiquadFilterNode.gain dB).
  Kontrollerat mot live-motorn 2026-10-16 där den exponerar egenskapen,
  annars Web Audios egna värden (kompressorn).
- **`CREATION_VALUES`** — vad som *skrivs* som attribut när användaren skapar
  elementet (`xmlStore.insertNewChild`; anroparens egna värden vinner): de
  värden kortet alltid startat på, bara för parametrar med kontroll på kortet.
  Så syns det man vrider på i dokumentet från början (Snapshots, Stage,
  bedömning).
- Läsande kod använder `engineDefault()`/`withEngineDefaults()` för det som
  saknas: kortens visning (`readNum` i `wa-chain-view.js`), Panner-vyns
  `positionZ`, Snapshot-fångsten i Mixern och bedömningens mätning. Befintliga
  dokument skrivs aldrig om; de visar nu det motorn faktiskt spelar (t.ex. ett
  filter utan `frequency` visar 350 Hz, inte 1000).
- Mixerns egna kanalremsor skriver sina värden explicit sedan tidigare och
  läser fortfarande med egna reservvärden.

## LTI-lagret (nytt, 2026-10-16)

`lti/` är serversidan (PHP 8, MySQL) för att öppna en uppgift ur Canvas (LTI 1.3) och skicka
poäng + kommentar tillbaka — se `lti/README.md` för installation på waxml.org. Inget i
webbappen kräver den; viewern fungerar fristående.

- **Flöde:** Canvas → `login.php` → Canvas → `launch.php` (kontrollerar den signerade launchen
  mot plattformens JWKS, `iss`/`aud`/`exp`/`nonce`/deployment, engångs-`state`) → redirect till
  `viewer.html?project=…&view=…&lti=<token>&api=…/done.php` → Done i viewern → `done.php`
  (räknar om poängen på servern, sparar, postar poäng via Assignment and Grade Services med en
  signerad client assertion).
- **Viewerns LTI-läge** (`js/viewer.js`): Done frågar servern *vad som ska mätas* (bara läsningarna,
  aldrig toleranser/mål), mäter och skickar värdena. Servern får bara tala med adresser i
  `LTI_API_PREFIXES`.
- **Bedömningen finns i två versioner** — `js/assessment/evaluate.js` och
  `lti/lib/Evaluate.php` — som hålls i takt av `lti/tests/assessment-vectors.json`
  (genereras av `scripts/make-assessment-vectors.mjs`, testas av `lti/tests/run.php`).
- **Publicera utan facit:** Export-dialogen → Public pages → *Export for publishing* ger
  `namn.zip` utan `assessment.json` plus `namn.assessment.json` som laddas upp på `lti/admin.php`.
- **Tester:** `php lti/tests/run.php` (95 kontroller: JWT/JWK, hela launch-flödet mot en låtsas-Canvas,
  poäng och betygsboksanrop, bedömningen mot JS-resultaten). Provat med PHP 8.5 i Docker; en
  provkörning av alla sidor över HTTP gick igenom, men inget är provat mot ett riktigt Canvas ännu.

## Uppgiftsrecept (js/tasks/, wa-task-dialog.js)

"Skapa uppgift" bygger på **recept**: rena, deterministiska generatorer av
ljudgraf, Stage-vy och bedömning (en AI-assistent kan senare bara fylla i
receptets val). Första receptet är **A/B-matchning** (`ab-matching.js`, ren
data) med `ab-task.js` som lägger in det i projektet och håller det i takt med
dokumentet: eleven hör en referens (A) och sin egen version (B) och justerar B
tills de låter lika; en balansuppgift är samma sak (volymen mot en referens).

- **Ljudkällan** (`source: { kind }`, så att fler kan tillkomma): `file` =
  en `<AudioBufferSourceNode loop="true">` som startas/stoppas med trig/stop
  av dess id; `noise` (`<Noise>`) och `oscillator` (`<OscillatorNode type>`)
  går hela tiden och styrs därför av en grind (`<GainNode gain="$gateN">`
  och en `<Var>`). En Section ur en befintlig `<Composition>` (för att matcha
  balans mellan spår) är planerad men inte byggd. Källan kopplas till båda
  remsorna med `output="#abN-a, #abN-b"`.
- **Mixer:** två fulla kanalremsor (A = referens, B = elevens) i en `<Mixer
  solo="$soloabN" blend="0" transitionTime="50">`; A/B-Commands sätter solo
  till 0/1 (blend 0 = hårt byte, inget mellanvärde läcker igenom båda).
- **Uppgiftens data** (`task`) ligger i vyns assessment (författarens, ej
  publicerad): källa, vad som visas (`display`: `objects` | `strip`), delarna,
  `editable` (vilka värden eleven får ändra, `"peaking.frequency"`), `ranges`
  (intervall för slumpade mål) och stränghet. Kriterierna (ett jämförelse-
  kriterium per ändringsbart värde) och Stage-objektens `editable` härleds ur
  det i `syncAbTask`, som också kör självtestet (facit = B satt som A ger full
  poäng; B som den startar får inte godkännas).
- **Guiden** (File > Create task…, och "Task…" i Stage-verktygsfältet för att
  öppna en befintlig): ljud → vad som visas (hel kanalremsa eller separata
  objekt) → vilka objekt → *Set up A and B*. Där finns flikar A och B med de
  riktiga reglagen (kort eller en inbäddad remsa) bundna till dokumentet. På A
  ställer man in referensen; allt som ändras markeras automatiskt som något
  eleven ska hitta (`markChanged`) och varje numeriskt värde har en "rnd"-knapp
  (blinkar tills man vrider på reglaget; värdena man svepar över blir
  intervallet, som visas bredvid). På B ställer man in startvärden och kryssar
  vad eleven får ändra; kryssar man *ur* ett värde sätts B till A:s värde och
  eleven kan inte ändra det (så görs ett förinställt värde: ändra i A, ta bort
  krysset på B; värdet är då *fixerat* (`meta.fixed`) och B följer A:s värde
  även om det ändras på A igen, tills man kryssar i det på nytt). A-fliken har ingen bock. Ljudfilen väljs bland projektets
  filer eller laddas upp direkt (läggs i audio-mappen, annars roten).
  "Try a random target" sätter A till en slumpdragning för
  att höra vad en elev får.
- **Slumpade mål per elev** (`assessment/targets.js`): assessmentet listar
  `targets` (ett per värde med rnd-intervall: `key`, `ref`, `attr`, `write`,
  `min`, `max`, `scale` linear/log2 och `decimals`; härleds ur `task.ranges`
  i `targetsFor`). `drawTargets(targets, seed)` är en ren dragning med en
  seedad slumpgenerator (xmur3 + mulberry32, exakt 32-bitsaritmetik) och är
  *samma* värden för samma seed; frekvens och Q dras log-likformigt (lika
  chans per oktav). Servern gör samma dragning (`lti/lib/Targets.php`, hålls i
  takt av `lti/tests/target-vectors.json` från `scripts/make-target-vectors.mjs`)
  med seed = sha256(plattform, elev, resource link, projekt, vy) — samma elev
  får samma mål varje gång — och *den* avgör: `done.php` har ett `targets`-anrop
  som ger sidan elevens värden (utan intervallen), och vid Done skriver servern
  över A-värdena sidan rapporterade med sina egna. Viewern (`viewer.js`)
  skriver värdena i projektet innan eleven får börja (`apply-targets.js`). Utan
  LTI (en sida som öppnas på egen hand) dras de lokalt, ur vyns egen lista
  `targets` i stage.json (publik, följer med zippen — oberoende av "Keep the
  assessments"), med ett seed som ligger kvar i webbläsaren. `syncAbTask`
  skriver listan både i vyn (publik kopia) och i assessmentet (serverns).
  Ett mål hålls
  *borta från B:s startvärde* (`start`, `separation` = avståndet där
  bedömningen inte ger några poäng): ligger dragningen för nära dras den om
  (högst 20 gånger, därefter används den längsta). Självtestet provar 100
  dragningar och varnar om B klarar sig orört i mer än 5 %, vilket händer när
  intervallet inte ens rymmer ett tillräckligt avstånd.
- **Precision per värde:** hur exakt eleven ska hitta ett värde väljer läraren
  (Forgiving / Medium / Strict / Precise, `meta.precision`, annars uppgiftens
  "Marking"); guiden visar vad nivån betyder i vanliga enheter (frekvens i cent,
  Q i procent, gain i dB). Det styr både kriteriets toleranser och hur långt
  från B:s start ett slumpmål hålls. Precise (±5 cent) är för att stämma tonhöjd
  mot en annan oscillator.
- **Snap i guiden:** på A-fliken, när musen släpps (`snapToStart`), sätts ett
  värde som hamnat nära sitt startvärde (frekvens 4 %, gain 0,5 dB, Q 0,15, pan
  0,05) exakt på startvärdet och tas ur uppgiften, som vid ett dubbelklick.
  Gäller bara guiden — i övrigt har användaren full kontroll.
- **Stage-körning:** Commands kan ha `toggleGroup` (A/B lyser tills Stop),
  `starts` (att välja A/B startar ljudet om det inte spelas) och `clears`
  (Stop); element/strip-objekt kan ha `inactiveWhen` (tonas ned och stängs av
  medan A hörs) och `hidden` (en del utan något att justera visas inte för
  eleven). Item-typen `strip` är en `wa-mixer-view` i inbäddat läge
  (`setEmbeddedStrip`): bara en kanalremsa, och bara de angivna
  `"<id>.<attribut>"` går att vrida — övriga syns men är nedtonade.

### Uppgifternas delar, konfigurering och levande koppling (2026-11-02)

- **Delar (`meta.parts`, version 2):** en uppgifts remsor består av delar som
  namnges av det som följer efter `<prefix>-a-` / `<prefix>-b-` i elementets id
  (`hs`, `pk`, `ls`, `pan`, `vol` från början; det läraren lägger till får `x1`,
  `x2`, …). `meta.parts` beskriver dem (`id`, `tagName`, `label`, `start`) och
  hålls i takt med dokumentet av `refreshParts`; nycklarna (`editable`, `fixed`,
  `ranges`, `precision`) är `<del>.<attribut>`, t.ex. `pk.frequency`. Uppgifter
  från före version 2 läses som om de gjorts idag (`normalizeMeta`). Matchbara
  värden: filtrets frekvens/gain/Q, pan och en GainNodes gain; en `<Wam>` eller
  `<ConvolverNode>` är en fast del (lika i A och B).
- **Dokumentet är sanningen.** I guiden med "full channel strip" kan läraren
  lägga till och radera filter och inserts direkt på remsan (`wa-mixer-view` i
  inbäddat läge med `structure`: "+"-rutor och ett litet × per filter/insert).
  `reconcileStrips` håller A och B lika: ett nytt element (som Mixern gett sitt
  eget id) får uppgiftens id och en tvilling i den andra remsan; raderas ett
  element ur ena raderas det ur andra (`meta.known` skiljer "nytt" från
  "raderat"). Efter varje strukturell ändring synkas Stage-vyn (kort för delar
  som försvunnit tas bort; remsan på Stage följer dokumentet själv).
- **Raderingsskydd:** `xmlStore.addRemovalGuard` / `removeNode(id, { force })`.
  Uppgifterna anmäler vad de behöver (källa, Commands, Mixer, remsorna, delar
  eleven ser eller justerar); raderar man något sådant, var som helst (trädet,
  Mixerns förhandsvisning, …), nekas det med en förklarande ruta. En del som bara
  är en fixerad förinställning får raderas (och tvillingen med).
- **Byta ljud i efterhand:** `changeSource(viewId, source)`. Samma sorts källa
  ändras på plats; byts sort byts källelementen (och grind-`<Var>`) och
  start/stop-Commands skrivs om. Den gamla filen ligger kvar i projektet. Varje
  uppgifts knappar triggar sin egen källa via dess id (`#abN-src`), så flera
  uppgifter i ett projekt ljuder var för sig.
- **Visa slumpintervall:** `utils/range-marks.js` — en båge utanför en ratt, ett
  band längs en faders spår och en ruta i ett filters graf (över frekvens- och
  gainintervallet) i det ljusgröna; visas bara på A-fliken. Intervall kan också
  skrivas in (dubbelklick på värdet eller intervallet; `300 – 3000`, `0.2 to 0.8`,
  `2k`; Enter eller blur tar emot, tomt tar bort, Esc ångrar).
- **Lås mellan A och B:** på A kan allt vridas; på B kan bara de ikryssade
  värdena ändras (kort och remsa visar övriga nedtonade och döda, `dimLocked` /
  `embed-locked`, så i en punkt i filtergrafen går bara de ikryssade riktningarna
  att dra). Ändras ett fixerat värde på A följer B med.
- **Dela testet:** knappen "Share…" i Stage-verktygsfältet (för en vy som
  bedöms) ger adressen till testet och LTI-adressen för uppgiften
  (`project/share-urls.js`: `PUBLISH_BASE` är det enda som byts när molntjänsten
  tar över) och kopierar den förra till urklipp. Projektets filnamn på servern
  frågas en gång och kommer ihåg.

### Bibliotek och mallar (planerat, byggs inte än)

Inloggade användare ska få ett online-bibliotek med alla tester. Ett test är en
vanlig del av ett WAXML-projekt, så biblioteket blir i grunden *samma bibliotek
som projekten* med en sökning ovanpå (namn, titel, instruktion, ljud, vad som
matchas) — ett projekt kan innehålla flera tester. I guiden för att skapa en ny
uppgift ska man kunna välja bland sparade tester med sökning, och få en kopia i
sitt projekt. Det som redan är förberett:
- Allt en uppgift lägger i dokumentet har id som börjar med uppgiftens prefix
  (`abN-…`, Var-namn `soloabN` och `gateabN`, Commands, Mixer, remsor, källa) och
  Stage-vyn och bedömningen hänvisar bara till dem. En uppgift kan alltså kopieras
  in i ett annat projekt genom att byta prefix (textersättning över dokument-
  delen, vyn och bedömningen) och ge vyn nytt id.
- En uppgift är ett *paket*: dokumentdelen (de rotnoder vars id börjar med
  prefixet, samt Var), Stage-vyn (`stage.json`), assessmentet (`assessment.json`
  med `task`, `targets`) och ljudfilen som källan pekar på. Ljudfilen är det enda
  som inte ligger i dokumentet; i molnet ska den vara innehållsadresserad (hash)
  och refereras, inte bäddas in.
- `taskSummary(viewId)` (`ab-task.js`) ger det ett bibliotek skulle söka i: titel
  (Stage-rubriken), namn, instruktion, receptet, ljudets sort och hur många värden
  som matchas. Titel och instruktion ändras på Stage och är därför alltid de
  aktuella.
- `allTasks()` listar uppgifterna i ett projekt; `deleteAbTask` tar bort en helt
  (lika bra för "ta bort från mitt projekt").
- Receptdata (`task`) är versionsmärkt (`version: 2`) så att äldre paket kan läsas
  in och uppgraderas (`normalizeMeta`).
Det som återstår när biblioteket byggs: lagring och inloggning (servern),
export/import av ett paket (prefixbyte som ovan), sökindex, och ljudfilens
hantering (rättigheter, hashad lagring).
