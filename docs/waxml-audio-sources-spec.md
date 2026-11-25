# Förslag: ljudkällor från mikrofon och mediaelement i waxml.js

*Skrivet 2026-11-24 för Hans. Gäller bara `waxml.js` (och schemat). WAW-sidan är förberedd och
aktiveras av sig själv när punkterna 1 och 3 finns, se sist i dokumentet.*

## Problemet

`initAudio` (≈ rad 12847) ber om mikrofonen en gång så fort dokumentet har någon
`MediaStreamAudioSourceNode`, och `onStream` matar samma ström in i alla sådana noder. Därför:

- videons ljud kan inte skickas in i grafen utan att mikrofonfrågan följer med,
- man kan inte välja enhet eller slå av webbläsarens ljudbehandling (eko- och brusfilter,
  automatisk förstärkning), som förstör musikaliskt ljud,
- en nod kan inte avstå från mikrofonen.

## Web Audio i korthet

| Nod | Matas med | Antal |
|---|---|---|
| `MediaStreamAudioSourceNode` | en `MediaStream` (`getUserMedia`) | en per ström, flera strömmar går bra |
| `MediaElementAudioSourceNode` | ett `<video>`/`<audio>` | **en gång per element**, sedan är elementets ljud bundet till grafen |

Ett element som kopplats in i en `AudioContext` låter bara via grafen, aldrig direkt. Det får
inte kopplas en gång till (`InvalidStateError`), inte heller i en annan context.

## Ändringar

### 1. Nytt element `MediaElementAudioSourceNode`

```xml
<MediaElementAudioSourceNode id="video" element="#video" />
```

- Källnod utan `input` (som `MediaStreamAudioSourceNode`), alltså `commonNodeAttributesNoInput`
  plus attributet `element`.
- `element` slås upp i två steg: (1) `waxml.mediaElements.get(namnet utan #)`, (2)
  `document.querySelector(värdet)`. Registret behövs för att en applikation ska kunna lämna över
  ett element som inte nås av `querySelector` (WAW:s `<video>` ligger i en shadow DOM).
- `waxml.mediaElements` är en vanlig `Map<string, HTMLMediaElement>` som waxml.js äger och skapar
  vid start. Att den finns är också det som talar om för en applikation att funktionen stöds.
- Hittas inget element: noden blir tyst (en `GainNode` med gain 0 som vidarebefordrar anslutningar)
  och en varning skrivs en gång. Elementet kan dyka upp senare; nästa ombyggnad hittar det.
- Fungerar även på vanliga webbsidor: `<video id="v">` plus `<MediaElementAudioSourceNode element="#v">`.

**Cache.** Grafen byggs om vid varje XML-ändring, men `createMediaElementSource` får bara anropas
en gång per element. Spara själva källnoden (inte elementet) i en samling som waxml.js äger,
t.ex. `waxml.mediaElementAudioSourceNodes`, skapad vid init, och återanvänd den vid ombyggnad.
Elementen ligger kvar i `waxml.mediaElements`; det är två skilda strukturer.

- **Nyckla på elementet**, inte på XML-nodens `id` (en `WeakMap<HTMLMediaElement, …>` är enklast).
  Annars går det sönder om användaren byter `id`, eller om två XML-noder pekar på samma element.
- **Kontrollera vid uppslag** att `cached.mediaElement === el && cached.context === ctx`. Är
  elementet ett annat (WAW lämnar över en ny `<video>` under samma nyckel) skapas en ny källa.
- **`cached.disconnect()` innan återanvändning**, annars ligger den kvar i anslutningarna till den
  gamla grafens noder och ljudet dubbleras eller läcker.
- Byts `AudioContext` ut går elementet inte att koppla om: skapa då inte om contexten i onödan.

**Gester och uppspelning.** Så länge contexten är `suspended` hörs elementet inte alls. Det är
`waxml.init()` i en klickhändelse som väcker den; WAW anropar den när spelaren startar.
Elementets `muted`, `playbackRate`, `currentTime` och `pause()` styr ljudet som vanligt, och
ett `muted` element ger tystnad in i grafen.

### 2. `MediaStreamAudioSourceNode`: valfria attribut

```xml
<MediaStreamAudioSourceNode device="Scarlett 2i2" echoCancellation="false"
                            noiseSuppression="false" autoGainControl="false" />
```

| Attribut | Betydelse | Utan attribut |
|---|---|---|
| `device` | `deviceId` eller en del av enhetens etikett (skiftlägesokänsligt) | standardmikrofonen |
| `echoCancellation`, `noiseSuppression`, `autoGainControl` | `true`/`false` till `getUserMedia` | webbläsarens standard (som idag) |

- Varje nod ber själv om sin ström; noder med identiska inställningar delar en ström. Samma ström
  får matas till flera noder.
- Etiketter finns först efter att mikrofonbehörighet getts; ange `device` med etikett först då,
  annars faller den tillbaka på standardmikrofonen.
- Äldre dokument beter sig som förut: en ström med standardinställningar delas av alla noder.
- Ström som inte längre behövs efter en ombyggnad stoppas (`track.stop()`), så att webbläsarens
  mikrofonlampa släcks.

### 3. Schemat (`waxml.xsd`)

```xml
<xs:element name="MediaElementAudioSourceNode">
  <xs:complexType>
    <xs:attributeGroup ref="commonNodeAttributesNoInput"/>
    <xs:attribute name="element" type="xs:string"/>
  </xs:complexType>
</xs:element>
```

och för `MediaStreamAudioSourceNode` attributen `device` (`xs:string`) samt de tre boolska.
`MediaElementAudioSourceNode` läggs till bland källnoderna (kommentaren vid
`commonNodeAttributesNoInput` och i kedjereglerna). WAW läser schemat och aktiverar sitt stöd
först när elementet finns där.

### 4. Småsak

Byt `navigator.getUserMedia`-varianten mot `navigator.mediaDevices.getUserMedia` (promise, och
`audio`-villkoren ovan går bara att ange där).

## Besvarat (2026-11-24)

- **Utan `output`:** en källnod på rotnivå går till `waxml.master` (rotelementets ljudobjekt,
  `initAudio` ≈ rad 12840; routingen för `parentNodeType == "waxml"` kopplar till
  `parentNode.obj._node`, och rotobjektet till `ctx.destination`, ≈ rad 3105–3215). Den nya
  klassen ska alltså ärva `BaseAudioObject` (ha `obj` och `connect()`), så följer den med.
- **Mikrofonen i WAW:** WAW skapar ingen `MediaStreamAudioSourceNode` automatiskt, varken nu eller
  när det här finns; användaren lägger dit den själv.

## Vad WAW gör (förberett, byggt 2026-11-24)

`js/waxml-integration/video-sound.js`:

1. Stöd finns när `window.waxml.mediaElements` är en `Map` **och** schemat känner
   `MediaElementAudioSourceNode`. Annars sker ingenting och videons ljud spelas som förut.
2. När en video öppnas registreras `<video>` som `waxml.mediaElements.set("video", el)`.
3. Är ljudet på (högtalarknappen) och dokumentet saknar en `MediaElementAudioSourceNode` som pekar
   på `#video`, läggs en till på rotnivå: `<MediaElementAudioSourceNode id="video" element="#video" />`.
   Finns en redan (också djupare ner, t.ex. inne i en Mixer) rörs ingenting.
4. Högtalarknappen sätter `muted` på elementet, vilket tystar grafen.
5. När transporten startar anropas `waxml.init()` så att contexten är vaken.
6. När videon tas bort tas registreringen bort; noden i dokumentet lämnas (tyst utan element).
