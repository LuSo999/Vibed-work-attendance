[English](README.md) · **Čeština**

# Vibed – evidence pracovní docházky

**[▶ Open the app / Otevřít aplikaci](https://luso999.github.io/Vibed-work-attendance/)**

Single Page aplikace pro evidenci příchodů a odchodů, monitorování přesčasů a banky přesčasů.
HTML + Vanilla JS (ES moduly), Firebase (Authentication + Firestore), TailwindCSS z CDN.
**Bez build kroku a bez závislostí.** Běží na GitHub Pages: <https://luso999.github.io/Vibed-work-attendance/>

## Funkce

- **Příchod / Odchod** jedním klepnutím (dvě samostatná tlačítka). Čas se předvyplní aktuálním, lze ho změnit; jiné datum, typ dne,
  nepřítomnost a poznámka jsou v rozbalovací části **Více**. Po zápisu se krátce ukáže potvrzení s odkazem **Zpět**.
- **Karta „Dnes“:** plánovaný příchod a odchod, **vynulování banky** (kdy odejít, aby byl zůstatek banky 0), postup dne ke fondu
  s odpočtem „do odchodu“ a poznámka k plánu.
- **Stav synchronizace** v horní liště: uloženo / čeká na odeslání / offline (podle metadat Firestore).
- **Pravidla:** fond 8 h/den. Za každých celých 6 h pobytu se odečte 30 min přestávky (`floor(pobyt / 6 h) * 30 min`).
  Fond i přestávku si každý uživatel může změnit v nastavení.
- **Typy dnů:** Pracovní, Dovolená, Nemoc, Lékař (započtou 8 h, netvoří přesčas) a Náhradní volno (započte 8 h a odečte 8 h z banky).
- **Banka přesčasů:** součet denních přesčasů (mohou být i záporné) minus čerpání. Výběr náhradního volna po hodinách, nad zůstatek nelze vybrat.
- **Měsíc** (skutečnost i plán na jedné stránce): fond (pracovní dny × 8 h, bez víkendů a **státních svátků ČR**), odpracováno, přesčas, předpoklad a úprava jednotlivých dnů. Klepnutím na příchod nebo odchod v tabulce ho rovnou přepíšeš (proběhlé dny a dnešek v docházce, budoucí dny jako pevný čas výjimky plánu).
- **Dovolená / nemoc od–do:** celé dny nepřítomnosti v rozsahu jedním zápisem (víkendy a svátky se přeskočí, ručně zapsaná docházka zůstane, jde vrátit).
- **Docházka z obrázku (AI):** vyfotit nebo nahrát screenshoty (i více najednou), u každého obrázku volitelně označit oblast ke čtení, vybrat Claude, ChatGPT nebo Gemini a model dostupný pod vaším API klíčem. Výsledkem je náhled ke schválení: nové dny, dny shodné s tabulkou, **konflikty** s tím, co už je zapsané (s uloženou hodnotou), a chybné řádky. Hodnoty jde před uložením opravit, uložení jde vrátit. Obrázky jdou jen vybranému poskytovateli a nikam se neukládají; API klíče jsou uložené u účtu ve Firestore.
- Práce o víkendu nebo ve svátek má fond 0 h, celá odpracovaná doba je tedy přesčas.
- **Plán docházky:** pevné odchody pro lichý a sudý týden. Ostatní dny se dopočítají tak, aby měsíc vyšel přesně do fondu (viz níže).
- **Částečná nepřítomnost** (např. 6 h práce + 2 h lékař) a **doplnění docházky** jedním klepnutím.
- **Export CSV** zobrazeného měsíce (UTF-8 s BOM, středník – otevře se správně v Excelu).
- **Čeština a angličtina** (výchozí je vždy čeština), přepínač v horní liště, na přihlašovací obrazovce a v nastavení; změna se projeví hned bez obnovení stránky.
- **České státní svátky** lze vypnout (např. při práci v zahraničí) – pak se všechny výpočty chovají, jako by svátky neexistovaly.
- **Ochrana historie:** změna denního fondu, přestávky nebo svátků ukáže před uložením dopad na banku a uzavřené dny.
- **Úvodní průvodce** nastavením (7 kroků s příklady a živou ukázkou plánu); kdykoli ho spustí otazník v horní liště.
- **Zkratky na ploše (Android):** Příchod, Odchod a Kompaktní přehled; úsporné pohledy `?view=compact` a `?view=quick` fungují i offline.
- Tmavý a světlý režim (výchozí podle systému, volba se pamatuje), **PWA** (instalace na plochu, offline shell, offline data díky cache Firestore).

## Struktura

```
index.html            aplikační shell (všechny obrazovky)
manifest.json, sw.js  PWA
firestore.rules       bezpečnostní pravidla Firestore
js/firebase-config.js ← SEM vložte konfiguraci Firebase
js/calc.js            čisté výpočty (pravidla v konstantě RULES, konfigurace svátků)
js/plan.js            čisté výpočty plánu měsíce (ISO týden, parita, rozložení deficitu)
js/i18n.js            překlady: t(), setLanguage(), formáty dat a čísel přes Intl
js/i18n/cs.js, en.js  slovníky (klíč → text)
js/plan-view.js       UI záložky Měsíc (plán + skutečnost)
js/motion.js          animace a zpětná vazba UI
js/onboarding.js      úvodní průvodce nastavením
js/csv.js             export CSV
js/ai-diff.js         AI import: normalizace odpovědi, porovnání s tabulkou (čisté funkce)
js/ai-providers.js    AI import: adaptéry Claude / ChatGPT / Gemini (modely, požadavek, odpověď)
js/ai-images.js       AI import: orientace z EXIF, výřez, zmenšení na JPEG
js/ai-import.js       AI import: UI dialogu (načítá se až na vyžádání)
js/app.js             UI a logika obrazovek
js/auth.js, js/store.js, js/firebase.js, js/theme.js, js/ui.js
tests/                unit testy (Node i prohlížeč)
scripts/make-icons.py generátor PNG ikon (aplikace i zkratek)
```

Data ve Firestore:

- `users/{uid}/attendance/{YYYY-MM-DD}` → `{ type, arrival, departure, note, updatedAt }`
- `users/{uid}/overtimeBank/{id}` → `{ date, minutes, note, createdAt }` (výběry z banky)
- `users/{uid}/settings/plan` → nastavení plánu (viz níže)
- `users/{uid}/settings/app` → `{ language: 'cs' | 'en', czHolidays: true | false, onboardingDone }` (nastavení aplikace)
- `users/{uid}/settings/ai` → `{ keys: { anthropic, openai, gemini }, provider, models: { provider: modelId } }` (AI import; klíče vidí uživatel a správce Firebase projektu)
- `users/{uid}/planOverrides/{YYYY-MM-DD}` → `{ absenceType, absenceHours, arriveAt, leaveAt, workedHours, clearFixed, anchorStrength, note }` (výjimky dnů;
  `clearFixed` = `'arrival' | 'leave' | 'both'`, `anchorStrength` = `'soft' | 'off'` (uvolnění kotvy pro den), `note` max. 200 znaků – oddělená od poznámky v docházce)

U záznamu docházky slouží `type` jako typ nepřítomnosti. `absenceHours` (v hodinách, prázdné = celý den) určuje
částečnou nepřítomnost a `filled: true` označuje automaticky doplněný záznam.

Zůstatek banky se neukládá, vždy se dopočítává z dat, takže nemůže vzniknout nesoulad. Po vypnutí **Přenášet přesčasy mezi měsíci**
(⚙ Nastavení → Pravidla) se počítá jen za aktuální měsíc (karta „Přesčasy tento měsíc“); data se nemění a volbu jde kdykoli vrátit.
Záložka **Banka** se pak skryje a výběr náhradního volna s historií čerpání je v rozbalovací části **Čerpání a výběry z banky**
pod kartou na Přehledu (ruční výběry tak zůstávají vidět i smazatelné).

## Nasazení krok za krokem

### 1. Vytvoření Firebase projektu

1. Otevřete <https://console.firebase.google.com/> → **Create a project** (Přidat projekt).
2. Zadejte název (např. `vibed-dochazka`). Google Analytics není potřeba.
3. Na přehledu projektu klikněte na ikonu **Web `</>`**, zadejte přezdívku aplikace. Firebase Hosting **nezaškrtávejte** a potvrďte **Register app**.
4. Zobrazí se objekt `firebaseConfig` – nechte si ho otevřený (krok 4).

### 2. Zapnutí Authentication

1. V levém menu **Build → Authentication → Get started**.
2. Záložka **Sign-in method**:
   - **Email/Password** → Enable → Save.
   - **Google** → Enable → vyberte *Project support email* → Save.

### 3. Vytvoření databáze Firestore

1. **Build → Firestore Database → Create database**.
2. Zvolte umístění (např. `eur3 (europe-west)`). Umístění nelze později změnit.
3. Zvolte **Start in production mode** (pravidla nahradíte v kroku 5).

### 4. Vložení firebaseConfig

1. **⚙ Project settings → General → Your apps → SDK setup and configuration → Config**.
2. Zkopírujte hodnoty do [`js/firebase-config.js`](js/firebase-config.js) místo placeholderů `YOUR_…`:

   ```js
   export const firebaseConfig = {
     apiKey: 'AIza…',
     authDomain: 'vibed-dochazka.firebaseapp.com',
     projectId: 'vibed-dochazka',
     storageBucket: 'vibed-dochazka.firebasestorage.app',
     messagingSenderId: '1234567890',
     appId: '1:1234567890:web:abc…',
   };
   ```

   Tyto hodnoty nejsou tajné a smí být v repozitáři. Data chrání pravidla Firestore a přihlášení.
   Dokud config chybí, aplikace místo přihlášení zobrazí obrazovku s instrukcí.

### 5. Nasazení firestore.rules

**Varianta A – v konzoli (nejjednodušší):** **Firestore Database → Rules**, vložte obsah souboru
[`firestore.rules`](firestore.rules) a klikněte na **Publish**.

**Varianta B – Firebase CLI:**

```bash
npm install -g firebase-tools
firebase login
firebase init firestore      # zvolte existující projekt, rules soubor: firestore.rules
firebase deploy --only firestore:rules
```

Pravidla povolují čtení a zápis pouze do `users/{uid}/**` a jen přihlášenému uživateli se stejným `uid`.

### 6. Authorized domains

**Authentication → Settings → Authorized domains → Add domain** → `luso999.github.io`.
(`localhost` je tam ve výchozím stavu, lokální vývoj tedy funguje hned.)

### 7. Zapnutí GitHub Pages

1. Commitněte a pushněte změny (včetně vyplněného `js/firebase-config.js`) do větve `main`.
2. Na GitHubu: **Settings → Pages → Build and deployment → Source: Deploy from a branch**.
3. Branch **`main`**, složka **`/ (root)`** → **Save**.
4. Po minutě až dvou je aplikace na <https://luso999.github.io/Vibed-work-attendance/>.

Soubor `.nojekyll` zajistí, že GitHub Pages servíruje soubory tak, jak jsou.

> **Aktualizace verze:** service worker načítá vlastní soubory „network-first“, takže online uživatelé vždy dostanou aktuální verzi.
> Pokud změníte seznam souborů aplikace, upravte pole `SHELL` (a případně `VERSION`) v `sw.js`.

## Plánování docházky (záložka Měsíc)

Plán se nikam neukládá. Pokaždé se znovu spočítá z nastavení, výjimek a skutečné docházky. Banka přesčasů do něj nevstupuje,
každý měsíc se vyrovnává na nulu samostatně.

**Nastavení** (`settings/plan`, každý uživatel má vlastní):

| Pole | Výchozí | Význam |
|---|---|---|
| `anchorMode` | `arrival` | kotva plánu: `arrival` = pevný příchod a dopočítává/posouvá se odchod, `departure` = pevný odchod a dopočítává/posouvá se příchod |
| `anchorStrength` | `hard` | pevnost kotvy: `hard` = pevná (dřívější chování, platí i pro nastavení bez pole), `soft` = kolem (kotva se posune, když měsíc jinak nejde vyrovnat), `off` = vypnutá (jen cílové hodiny, viz níže) |
| `anchorTime` | 06:00 | čas kotvy (dřívější `startTime` se načte jako příchod) |
| `earliestArrival`, `latestDeparture` | 05:00, 17:00 | hranice plánovače v obou režimech – posouvaný konec je nepřekročí |
| `coreStart`, `coreEnd` | 09:00, 14:00 | pevná pracovní doba (jen pro varování a minimum zkrácení) |
| `dailyFundHours` | 8 | denní fond, platí pro **celou aplikaci** (přesčasy, banka, měsíční fond) |
| `maxWorkedHoursPerDay` | 10 | strop odpracovaných hodin běžného dne |
| `breakAfterHours`, `breakLengthMinutes` | 6, 30 | polední přestávka: za každých celých `breakAfterHours` pobytu se odečte `breakLengthMinutes` (0 = bez přestávky). Platí pro **celou aplikaci**. |
| `ruleVersions` | 1 verze | historie pravidel výpočtu `[{ from, dailyFundHours, breakAfterHours, breakLengthMinutes }]` – každý den se počítá podle verze platné k jeho datu |
| `parityFlip` | false | prohodí lichý a sudý týden |
| `carryOverOvertime` | true | přenášet přesčasy mezi měsíci: `false` = každý měsíc začíná na nule (zůstatek banky, vynulování na kartě Dnes, výběr a náhradní volno jen z přesčasů daného měsíce). Starší nastavení bez pole = přenos zapnutý. |
| `schedule.odd/even.{1–5}` | prázdné | `{ arriveAt, leaveAt }` – volitelný pevný příchod a odchod pro den lichého/sudého ISO týdne. Dřívější formát (jen čas odchodu) se načte jako `leaveAt`. |

**Rozvrh dne a kotva:** prázdné pole na straně kotvy se doplní kotvou, druhé se dopočítá.

| Zadáno | Režim „příchod“ | Režim „odchod“ |
|---|---|---|
| nic (běžný den) | příchod = kotva, odchod se posouvá | odchod = kotva, příchod se posouvá |
| jen odchod | příchod = kotva → **plně pevný den** | odchod pevný, příchod se posouvá |
| jen příchod | příchod pevný, odchod se posouvá | odchod = kotva → **plně pevný den** |
| oba časy | **plně pevný den** | **plně pevný den** |

Při přepnutí režimu aplikace ukáže, co se změní, a převede čas kotvy tak, aby běžný den zůstal stejný
(příchod 06:00 ↔ odchod 14:30 při fondu 8 h a přestávce 30 min).

Pevný odchod před `coreEnd` nebo příchod po `coreStart` aplikace označí upozorněním „porušuješ pevnou pracovní dobu“.
Uložit ho ale jde, je to jen upozornění.

**Výpočet:**

1. Pracovní dny jsou po–pá bez státních svátků (pokud jsou zapnuté). Dny s uzavřenou docházkou berou skutečnost. Celodenní nepřítomnost je pevný den s plným fondem.
   Proběhlý pracovní den bez záznamu se počítá jako 0 h a nabídne se k doplnění.
2. Plně pevný den (oba konce dané rozvrhem, výjimkou, kotvou nebo dnešním skutečným příchodem) má odpracováno = pobyt minus přestávka.
   Nikdy se neprodlužuje. Částečná nepřítomnost v takový den proběhne uvnitř okna a pracovní blok se o ni zkrátí.
3. Běžný den (jeden konec pevný) má základ = fond − hodiny nepřítomnosti. Posouvá se jen nefixovaný konec.
   Je-li dnes zaznamenaný skutečný příchod, použije se místo plánovaného.
4. Deficit (fond − skutečnost − pevné dny − základy) se rozloží rovnoměrně po 15 min na běžné dny.
   Zbylé dávky jdou na dny rozprostřené přes celý měsíc, zbytek pod 15 min dostane jeden den uprostřed, takže měsíc vyjde přesně na nulu.
   Stropy (`maxWorkedHoursPerDay`, `latestDeparture` při posouvání odchodu, `earliestArrival` při posouvání příchodu)
   přelijí hodiny na ostatní dny. Když to nestačí, plán ukáže, kolik hodin chybí.
5. Přebytek běžné dny rovnoměrně zkrátí, nejvýš na odchod v `coreEnd` (resp. příchod v `coreStart` v režimu odchodu).
   Zbytek plán ohlásí jako „přebývá“. Porušení pevné doby i hranic u pevných časů je jen upozornění.
6. Hodiny se převádějí na odchod nejmenším pobytem, který dá požadované hodiny. Kvůli přestávce dá například 6:00 h práce pobyt 6:30 h
   (při výchozím pravidle přestávky).
7. Parita se určuje podle ISO týdne každého dne zvlášť, i když týden přesahuje hranici měsíců.

**Nastavení plánu** (rozvrh lichého a sudého týdne, kotva, pevná doba, hranice, fond, přestávka, státní svátky a jazyk) je v panelu
za ozubeným kolečkem **⚙ Nastavení** na stránce Měsíc – na počítači jako modální okno, na mobilu jako spodní list. Panel má záložky
**Rozvrh** a **Pravidla** (ovladatelné i šipkami). Změny fondu, přestávky a svátků procházejí dialogem dopadu (viz Ochrana historie).

**Souhrn:** na mobilu jsou vidět Předpoklad, Odchylka a Průměr, ostatní (Fond, Odpracováno, Plán zbývá) po klepnutí na „Další údaje“.

**Pevnost kotvy** (⚙ Nastavení → Pravidla, výběr Pevný / Kolem / Vypnuto; výjimka dne má přednost):

- **Pevný** (`hard`): kotva se nikdy neposune. Při přebytku nejde běžný den zkrátit pod pobyt `coreEnd` − kotva, takže plán může hlásit
  „měsíc nelze vyrovnat“.
- **Kolem** (`soft`): nejdřív se měsíc vyrovnává posunem druhého konce dne (jako u pevné kotvy). Když zbude nevyrovnaný zbytek, druhý průchod
  rovnoměrně po 15 min posune i kotevní konec – při přebytku příchod nejpozději na `coreStart` (resp. odchod nejdřív na `coreEnd`), den
  ale vždy pokryje celou povinnou dobu; při nedostatku hodin až na `earliestArrival` / `latestDeparture`. Takové dny mají příznak `relaxed`
  a štítek „kotva posunuta“.
- **Vypnuto** (`off`): kotva se nepoužívá. Běžné dny dostanou jen cílové hodiny v mezích: nejméně odpracováno za pobyt `coreEnd − coreStart`
  (po odečtení přestávky podle pravidla, např. 08:00–14:00 = 6:00 pobytu → 5:30), nejvýš `maxWorkedHoursPerDay` a pobyt
  `latestDeparture − earliestArrival`. Tabulka místo časů ukazuje okno „do HH:MM / od HH:MM“ a štítek „bez kotvy“. Karta Dnes před
  příchodem ukáže okno a cílové hodiny, po zaznamenaném příchodu dopočítá odchod ze skutečného příchodu. Doplnění docházky za proběhlé
  dny dál vychází z času kotvy.
- Pevné časy z rozvrhu (např. vyzvedávání) a z výjimek se nikdy neposunou. Den, kde je pevný jen jeden konec a druhý doplnila kotva,
  je s pevnou kotvou pevný den; s kotvou „kolem“ (i „vypnuto“) se při nevyrovnaném měsíci posune jen kotevní konec – při přebytku
  příchod nejpozději na `coreStart` (resp. odchod nejdřív na `coreEnd`), při nedostatku až na `earliestArrival` / `latestDeparture`.
  Výjimky s pevnými hodinami nebo oběma časy zůstávají pevné ve všech režimech.
- Plánovaný pobyt pokryje celou povinnou dobu, kdykoli na ni hodiny stačí (přestávka se odečítá skokově, 5:30 h práce tak znamená
  odchod v konci povinné doby, ne o půl hodiny dřív).
- **Dočasné uvolnění:** v dialogu dne „Uvolnit kotvu pro tento den“ (kolem / vypnuto) a hromadně **Uvolnit kotvu v rozsahu…**
  (dnešní a budoucí pracovní dny, kde kotva určuje jeden konec dne – i když je druhý pevný z rozvrhu; vratné jedním krokem).
- **Doporučení:** když měsíc nejde vyrovnat a uvolnění kotvy by pomohlo, Plán nabídne „Měsíc nelze vyrovnat kvůli pevné kotvě. Uvolnit na
  zbývající dny?“ s náhledem (kolik hodin se vyrovná, které dny se změní). **Uvolnit** vytvoří výjimky `anchorStrength: 'soft'` pro zbývající
  dny s kotvou, včetně dnů s pevným odchodem či příchodem z rozvrhu (vratné jedním krokem), **Ponechat** hlášku pro daný měsíc skryje do obnovení stránky (nic se neukládá). Pokud uvolnění nepomůže
  (zbývají jen dny s oběma pevnými časy nebo ani posun kotvy měsíc nevyrovná), hláška to řekne.

**Seznam dnů:** u každého dne časy příchodu a odchodu (skutečné normálně, plánované kurzívou), sloupec Plán (h) a sloupec
Skutečnost (h) se změnou banky – zeleně +, když den přidal nad fond, červeně −, když z něj ubral. Týdny odděluje hlavička
(číslo týdne, lichý/sudý, rozsah dat); parita je vždy i napsaná (odznak L/S), nestojí jen na barvě. Dnešek je zvýrazněný a po
otevření stránky Měsíc se posune do výřezu. Měsíc se přepíná šipkami nebo tahem do strany. Méně používané akce (export,
hromadné úpravy, vysvětlivky) jsou v nabídce „⋯“.
Stav dne (plánováno, pevný den, výjimka, chybí záznam…) ukazují štítky pod časy.

**Výjimky dnů:** klepnutím na dnešní nebo budoucí den v plánu nastavíte nepřítomnost (celý den nebo hodiny), pevný příchod či odchod,
pevné hodiny práce, poznámku k plánu, nebo **zrušíte pevný čas z rozvrhu** pro ten den (zvlášť příchod a odchod). Proběhlé dny
(a dnešek s už uzavřenou docházkou) výjimku nemají – upravuje se jejich docházka (`canEditOverride` v `plan.js`).

- Priorita konců dne: skutečný příchod > výjimka (`arriveAt`/`leaveAt`) > rozvrh (pokud ho `clearFixed` nezrušil) > kotva.
  `clearFixed` ruší jen časy z rozvrhu, ne kotvu. Den se zrušeným pevným časem se stane běžným a podílí se na rozložení deficitu
  (štítek „bez pevného odchodu“).
- Odchod musí být po příchodu (jinak výjimku nejde uložit); odchod před koncem pevné doby je jen upozornění.
- **Zrušit výjimku** smaže dokument a den se vrátí do stavu podle rozvrhu.
- **Zrušit pevné časy v rozsahu…** vytvoří či doplní výjimky (`clearFixed`) pro dnešní a budoucí pracovní dny v rozsahu, které daný
  pevný čas v rozvrhu mají. Akci jde jedním krokem vrátit (tlačítko Vrátit); zápis i vrácení jsou atomické.
- Poznámka k plánu se ukazuje v řádku plánu (na mobilu rozbalitelně) a v kartě „Dnes“ na hlavní obrazovce.

**Doplnit docházku:** v dialogu dne nebo hromadně v plánu (s náhledem) nastaví odchod tak, aby den vyšel přesně do fondu.
Pobyt = nejmenší pobyt pro (fond − nepřítomnost), u běžného dne 8:30. V režimu příchodu (nebo při zaznamenaném příchodu)
se odchod dopočítá od příchodu, v režimu odchodu se příchod dopočítá zpět od odchodu.
Záznam dostane štítek „doplněno“, který se zobrazí i v CSV. Ruční úprava časů štítek zruší.

## Hlavní stránka (Přehled)

Nahoře je banka přesčasů a karta **Dnes**, pod ní pole času a dvě tlačítka **Příchod** a **Odchod**. Ostatní (jiné datum, typ dne,
nepřítomnost, poznámka) je pod **Více**. Při zápisu pro jiné datum než dnešek je nad tlačítky vidět upozornění s odkazem zpět na dnešek.

**Vynulování banky** (`bankZeroing` v `plan.js`):

- cílová odpracovaná doba dne = denní fond − nepřítomnost dne − zůstatek banky (bez dnešního rozpracovaného dne, včetně výběrů);
  u částečného náhradního volna se jeho hodiny čerpají z banky, proto se od cíle neodečítají,
- odchod = příchod + nejmenší pobyt pro cílovou dobu podle pravidel přestávky,
- příchod je skutečný, jinak plánovaný (označený „odhad“),
- kladný zůstatek → dřívější odchod, záporný → „zůstaň do HH:MM“, cíl ≤ 0 → „můžeš odejít hned po příchodu“,
- v den s pevným odchodem se navíc ukáže „Banka po plánovaném odchodu: ±H:MM“,
- překročení hranic (pevná doba, nejpozdější odchod) je jen upozornění.

**Postup dne** (`dayProgress`), obnovuje se každých 30 s:

- **Ukazatel** ukazuje uplynulý pobyt z plánovaného pobytu (plánovaný odchod − příchod), 0–100 %, a s časem nikdy neklesá.
  Bez plánovaného odchodu ukazuje odpracováno / cíl a v rámci dne neklesne pod naposledy zobrazenou hodnotu.
- **Text „Odpracováno X / Y“** počítá podle pravidla přestávky z nastavení, takže na hranici intervalu (výchozí 6 h pobytu) klesne
  o délku přestávky. Pod ním je malá poznámka: dokud se přestávka neodečetla, „Přestávka 0:30 se odečte po 6:00 pobytu (v 12:00)“,
  potom „včetně přestávky 0:30“ (hodnoty podle nastaveného pravidla).
- **„Do odchodu“** je odpočet do plánovaného odchodu.

**Zpět:** potvrzení zápisu je malé oznámení dole (nezabírá místo) s odkazem **Zpět**, které po 8 s zmizí. Zpět vrátí předchozí stav dne
(nebo záznam smaže, pokud předtím neexistoval).

**Stav synchronizace:** ikona s popiskem v horní liště – *Uloženo* (vše je na serveru), *Čeká na odeslání* (`hasPendingWrites` v metadatech
snapshotů Firestore) nebo *Offline* (bez připojení; zápisy se uloží v zařízení a odešlou později).

## Úvodní průvodce

Průvodce se otevře **automaticky** jen uživateli, který nemá **žádné** záznamy docházky a průvodce ještě nedokončil ani nepřeskočil
(`settings/app.onboardingDone`). Existence záznamů se ověřuje **dotazem na server** (`getDocsFromServer`, ne cache); offline nebo při chybě
se průvodce nezobrazí. **Ručně** ho kdykoli spustí otazník **?** v horní liště (tam je i odkaz na README podle jazyka).

Kroky (Zpět / Další / Přeskočit, ukazatel kroků, ovládání klávesnicí, Escape = přeskočit):

1. Uvítání a výběr jazyka (výchozí čeština); u jiného jazyka než češtiny otázka, zda vypnout české státní svátky (`czHolidays`).
2. Pevný příchod (dopočítá se odchod), nebo pevný odchod, a jeho čas. **Příklady** s tlačítkem „Použít tento příklad“ předvyplní nastavení
   (dál upravitelné): vyzvedávání dítěte ze školky v pevný čas v jiné dny podle týdne, dojíždění na pevný spoj (pevný odchod), běžná
   pracovní doba bez pevných dnů.
3. Denní fond a pravidlo přestávky s vysvětlením a výchozími hodnotami.
4. Dny s pevným odchodem v lichém a sudém týdnu.
5. Indikátor lichého/sudého týdne a jeho prohození.
6. Jak zapisovat příchod/odchod a zkratky na Androidu.
7. Hotovo s odkazem na Měsíc.

U kroků s nastavením je živá ukázka plánu spočítaná funkcemi z `plan.js` (`samplePlan`) na vzorovém měsíci únor 2027 bez docházky.
Nastavení se uloží až tlačítkem Hotovo; Přeskočit jen uloží `onboardingDone`. Má-li uživatel už docházku, změna fondu nebo přestávky
z průvodce platí od dneška (starší dny se nepřepočítají).

## Zkratky a kompaktní pohledy

Skutečné widgety na plochu PWA na Androidu nabídnout neumí. Místo nich má aplikace **zkratky** (dlouhé podržení ikony na ploše)
a úsporné pohledy, které lze otevřít i jako samostatné záložky prohlížeče:

| Adresa | Co udělá |
|---|---|
| `./?action=arrive` | zkratka **Příchod**: zapíše dnešní příchod v aktuálním čase jedním klepnutím, ukáže potvrzení se „Zpět“ |
| `./?action=leave` | zkratka **Odchod**: totéž pro odchod |
| `./?view=compact` | zkratka **Kompaktní přehled**: jen karta Dnes (příchod, plán, vynulování banky, odpočet), banka, pole času a tlačítka, bez navigace, šířka ~360 px |
| `./?view=quick` | jen pole času a tlačítka Příchod / Odchod |

- Existuje-li už pro dnešek příchod (nebo odchod), aplikace se před přepsáním zeptá. Zápis se provede až po přihlášení a načtení dat
  a parametr `action` pak zmizí z adresy, aby se po obnovení stránky neopakoval.
- Service worker má tyto adresy v cache (`SHELL` v `sw.js`, při výpadku sítě se hledá s `ignoreSearch`), takže fungují i offline;
  zápisy se odešlou po připojení.
- Názvy zkratek jsou v manifestu česky (manifest se nepřekládá, viz Jazyk a svátky).

### Přidání na plochu a zkratky v Chromu na Androidu

1. Otevřete <https://luso999.github.io/Vibed-work-attendance/> v **Chromu** a přihlaste se.
2. Menu **⋮ → Přidat na plochu → Instalovat** (případně nabídka „Instalovat aplikaci“ dole na obrazovce).
3. Na ploše **podržte ikonu Docházka** – objeví se zkratky **Příchod**, **Odchod** a **Kompaktní přehled**.
4. Zkratku lze přetáhnout na plochu jako samostatnou ikonu (podržet a přetáhnout), takže příchod je pak jedno klepnutí.
5. Úsporný pohled jen s tlačítky: otevřete `…/Vibed-work-attendance/?view=quick` a přidejte ho na plochu přes **⋮ → Přidat na plochu**
   (vytvoří se záložka, která otevře aplikaci rovnou v tomto pohledu).

Zkratky se načtou z `manifest.json` při instalaci; po změně manifestu je někdy potřeba aplikaci odinstalovat a nainstalovat znovu.

## Jazyk a svátky

- Výchozí jazyk je **vždy čeština** (jazyk prohlížeče se nedetekuje). Volba se uloží do prohlížeče (`localStorage`) a přihlášenému
  uživateli i do `settings/app`, takže platí na všech zařízeních.
- Texty jsou ve slovnících `js/i18n/cs.js` a `js/i18n/en.js`. Množná čísla řeší `Intl.PluralRules`, data, měsíce, dny a čísla `Intl`.
  Čisté moduly (`calc.js`, `plan.js`, `csv.js`) nevracejí texty, ale zprávy `{ key, params }`, které překládá UI.
- **Manifest PWA a název na ploše zůstávají v češtině.** Manifest je statický soubor, který prohlížeč načte při instalaci, a nelze ho
  přepínat podle jazyka uživatele bez build kroku nebo serveru. Uvnitř aplikace se vše přepne.
- **České státní svátky** (`czHolidays`, výchozí zapnuto): po vypnutí se svátky počítají jako běžné pracovní dny (fond, plán, přesčasy).
  Při každé změně jazyka se aplikace zeptá „Vypnout české státní svátky?“ (pokud jsou zapnuté), jednorázově také po prvním přihlášení
  uživatele, který nepoužívá češtinu. Volba je i v nastavení (Měsíc → ⚙ Nastavení → Pravidla → Aplikace).
- Změna svátků platí vždy **zpětně** pro všechna data, proto se před uložením ukáže dopad na banku a počet dotčených uzavřených dnů.
- Export CSV má hlavičky podle jazyka, oddělovač středník, UTF-8 s BOM a desetinnou čárku (čeština) nebo tečku (angličtina).

## Lokální spuštění

```bash
python3 -m http.server 8000
# → http://localhost:8000/
```

Aplikaci nelze otevřít přímo ze souboru (`file://`), protože ES moduly a service worker vyžadují HTTP server.

## Testy

Výpočetní moduly `js/calc.js` a `js/plan.js`, export CSV a slovníky mají unit testy bez jakýchkoli závislostí.
Test `tests/i18n.test.js` hlídá, že každý klíč je v obou slovnících a že v kódu ani v `index.html` nezůstal natvrdo napsaný český text:

```bash
node --test          # Node.js 20+
```

Alternativně v prohlížeči: spusťte lokální server a otevřete <http://localhost:8000/tests/run.html> (bez testu slovníků, ten čte soubory).

## Ochrana historie při změně pravidel

Změna denního fondu, pravidla přestávky nebo státních svátků by jinak přepočítala i uzavřené dny a banku přesčasů. Proto se před uložením otevře
potvrzovací dialog s dopočtenou změnou zůstatku banky (před → po) a počtem dotčených uzavřených dnů. Zvolíte:

- **Platí od** (výchozí dnes): uloží se nová verze pravidel s datem platnosti, starší dny se dál počítají podle původních pravidel.
- **Zpětně pro všechna data**: pravidla se přepíší pro celou historii.

Bez potvrzení se změna neuloží. Přehled platnosti pravidel je v nastavení pod přestávkou. Svátky nemají datum platnosti
(platí vždy zpětně), dialog proto ukáže jen dopad.

## Úprava pravidel

Výchozí interval a délka přestávky i výchozí denní fond jsou na jednom místě, v konstantě `RULES` v [`js/calc.js`](js/calc.js).
Každý uživatel si je může přepsat v **Měsíc → ⚙ Nastavení → Pravidla** – s datem platnosti (viz Ochrana historie).
Státní svátky ČR (včetně pohyblivého Velkého pátku a Velikonočního pondělí) počítá funkce `czechHolidays`; jejich názvy jsou
klíče slovníku (`holiday.*`). Zapnutí a vypnutí řídí `configureHolidays({ enabled })`.

## Ikony

PNG ikony se generují skriptem bez externích knihoven: `python3 scripts/make-icons.py`.
