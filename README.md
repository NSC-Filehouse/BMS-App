# BMS-App

Installation, das einzige aktuelle SQL-Installationsskript und Schema-Prüfungen:
[INSTALLATION.md](docs/INSTALLATION.md).
Tabellen mit Zweck und aktuellem Fehlbestand: [DATENBANKTABELLEN.md](docs/DATENBANKTABELLEN.md).

## Lokale Testinstanz unter Windows

`npm run start:local-test` baut die Oberfläche nach `dist-local-test` und öffnet
die App für das ausführende Windows-Domänenkonto. Browser und API teilen sich
`http://127.0.0.1:15173/bms-app/`. Der Start setzt `BMS_APP_MODE=test`. Zum
erneuten Anmelden die Verknüpfung `%LOCALAPPDATA%\BMS-App-Test\BMS-App Test öffnen.url`
im eigenen Profil öffnen. Sie enthält einen privaten Anmeldeschlüssel und gilt
bis zum nächsten Start. Im Terminal beendet Strg+C die lokale Instanz.

Die fachlichen Daten stammen aus `BMS.Entwicklung` und den Mandantenspiegeln.
Nach einer neuen Spiegelung im Entwicklungskatalog die Upgrades
`offer-duration.sql`, `foreign-stock-purchase.sql`, `intercompany-flags.sql`
und anschließend [das lokale Schema](apps/backend/sql/local-test/schema.sql)
per Windows-Anmeldung anwenden. Die Test-App prüft das Schema beim Start.

Der lokale Modus sperrt den Mailversand. Belege lassen sich weiterhin abschließen.
Push lässt sich unter Einstellungen im lokalen Browser für NSC aktivieren und
verwendet separat registrierte Geräte.
Testaufträge und Testbestellungen laufen über die regulären Belegmasken.
ERP-HTTP-APIs, der produktive PDF-Dateipfad, die tägliche Rundmail und die
allgemeine Erinnerung für offene Belege sind lokal deaktiviert. Der CS öffnet
für die Gegenbuchung das Entwicklungs-ERP des Liefermandanten.

## App-Zugriff für die Geschäftsführung

Dietmar Meyer, Stefan Göde, Mark Winkler und Olaf Bader erhalten App-Vollzugriff
auf alle regulären Mandanten. Die App prüft pro Anmeldung die aktive FX-Identität
anhand von SSO-Anmeldename, Personalnummer und Kürzel. Der Mandant `TES` ist
für diese vier Konten in der Auswahl und serverseitig gesperrt.
Elbpolymer (`EPO`, ID 18) ist für alle Konten aus der Mandantenliste der App
entfernt.

## Angebote

App-Angebote mit aktivem BMS-Artikelkatalog, Kundenwechsel beim Kopieren und
optionaler Bestandsreservierung: [Bedienung, SQL-Einrichtung und externer
BMS-Importvertrag](docs/ANGEBOTE.md). Die Freigabe erzeugt keine Verkaufsbuchung,
Mail oder Push-Nachricht.

## Kunden über die BMS-Kunden-API anlegen

Das blaue Plus neben der Seitennavigation öffnet die Kundenanlage. Es erscheint
im persönlichen Hauptmandanten des angemeldeten Mitarbeiters und für die
Geschäftsführung in jedem regulären Mandanten. Die Entwickler AKI, MFR und NSC dürfen
das Plus in allen für sie zugänglichen Mandanten einschließlich `TES` verwenden.
Die Kunden-API kann weiterhin nicht nach `TES` kopieren; dort lässt sich die
Maske öffnen, aber die Schnittstelle unterstützt keine Anlage mit TES als Ziel.
Die API legt zentral in `PLA` an und kopiert bei Bedarf in den aktiven Mandanten.
Der Ersteller wird serverseitig aus der SSO-Identität gesetzt. Außendienst und
Innendienst werden mit demselben Kürzel vorbelegt und können in der Maske aus
der ERP-Mitarbeiterliste ausgewählt werden. Das ERP-Feld `Euro` wird serverseitig
aus dem Land der Hauptanschrift abgeleitet; die Maske zeigt dafür keine Checkbox.

Die Maske enthält die beschreibbaren Kundenfelder einschließlich separater
Rechnungsanschrift, weiterer USt-IDs, Bankdaten, Ansprechpartner und Lieferanschriften.
Die Felder Branchen, Kategorien, Wunschnummer, Notiz und Serienbrief-Kennzeichen
aus dem Bereich „Zuordnung und weitere Angaben“ werden nicht angeboten.
Rechnungs-E-Mail und Hauptanschrift sind Pflicht. Eine USt-ID ist für EU-Firmen
Pflicht; Privatpersonen und Firmen außerhalb der EU dürfen sie weglassen.
Die EU-Zuordnung kommt aus der ERP-Länderliste. Diese Ausnahmen werden auch bei
der späteren Auftragsprüfung berücksichtigt. Die Privatpersonen-Einstufung wird
in der App-Historie aufbewahrt, da die ERP-API den Ausnahmegrund nicht speichert.
Die Ausnahme gilt nur für den mit Mandant, Nummer, Name und Land zugeordneten,
über die App angelegten Kunden, nicht für einen vorhandenen Kopie-Datensatz.

Das zentrale Installationsskript `apps/backend/sql/install_BMSApp.sql` enthält
`CustomerCreation`, `CustomerCreationMandant` und `CustomerCreationSnapshot`.
Sie speichern Vorgang, Benutzer, Mandantenergebnisse und vollständige
JSON-Snapshots einschließlich Ansprechpartnern und Anschriften. Einrichtung
und Rechte sind in [INSTALLATION.md](docs/INSTALLATION.md) beschrieben.

Das Backend lädt `apps/backend/.env`. Die lokale `apps/backend/.env.prod` dient
nur zum Abgleich mit der Serverkonfiguration. Das Frontend verwendet die
eigene `apps/frontend/.env`. Die folgenden Werte gehören zur Backend-Konfiguration.

```dotenv
BMS_CUSTOMER_API_ENABLED=true
BMS_CUSTOMER_API_WRITE_ENABLED=false
BMS_CUSTOMER_API_BASE_ADDRESS=https://db03.domkimaz.de.local:3301/api/v1/kunden
BMS_CUSTOMER_API_KEY=<nur im Backend hinterlegen>
BMS_CUSTOMER_API_KEY_HEADER_NAME=X-Api-Key
BMS_CUSTOMER_API_CA_FILE=
BMS_CUSTOMER_API_TIMEOUT_MS=30000
BMS_CUSTOMER_API_STAMM_MANDANT=PLA
```

Node.js ab 22.19 nutzt für diesen HTTPS-Client zusätzlich den Windows-Zertifikatsspeicher.
Bei älteren Versionen oder fehlender Unternehmens-CA kann `BMS_CUSTOMER_API_CA_FILE`
eine PEM-Datei mit den vertrauenswürdigen CA-Zertifikaten angeben. Die
Zertifikatsprüfung bleibt aktiv. Der API-Schlüssel wird nicht an den Browser gegeben.

Mit gesperrten Schreibzugriffen funktionieren Formular, Stammdatenlisten,
Historie und die schreibfreie Vorprüfung über `/pruefung`. `An BMS senden`
bleibt deaktiviert; auch der Backend-Endpunkt weist echte Anlagen vor dem
Historieneintrag und dem API-Aufruf ab. Erst für einen mit dem ERP-Entwickler
abgestimmten Test darf `BMS_CUSTOMER_API_WRITE_ENABLED=true` gesetzt und das
Backend neu gestartet werden. Der Test braucht einen Benutzer mit passendem
persönlichen Hauptmandanten; `TES` ist kein Anlageziel.

Jeder Sendevorgang hat einen festen UUID-Schlüssel. Bei unklarem Ergebnis
bleiben Eingaben und Schlüssel erhalten, auch nach einem Reload desselben
Browser-Tabs. Nur derselbe Vorgang darf wiederholt werden. Bei einer
fehlgeschlagenen Kopie bleibt die zentrale Anlage erfolgreich dokumentiert;
eine neue zentrale Anlage darf daraus nicht ausgelöst werden. Bei verlorener
Browser-Sitzung zuerst die Anlagehistorie bzw. den ERP-Vorgang prüfen. Dubletten
und Warnungen werden vor der Anlage angezeigt; übersteuerbare Dubletten
benötigen eine einzelne Bestätigung mit Begründung.

Für die Auslieferung das Frontend bauen, den Code auf DB03 übernehmen,
`apps/backend/.env` prüfen und die App-Dienste neu starten. Diese Bereitstellung und der abgestimmte echte
Anlagetest sind noch offen.

## Ansprechpartner beim bestehenden Kunden über die ERP-API

In der Kundendetailseite öffnet das blaue Plus neben **Ansprechpartner** einen
Dialog für eine einzelne Person mit denselben Feldern wie die Neukundenanlage.
Das Plus erscheint auch bei Kunden ohne Ansprechpartner. Lieferantendetails
bieten diese Kundenfunktion nicht an.

Die Anlage verwendet `POST /api/v1/kunden/{kundennummer}/ansprechpartner`;
Vorprüfung und Dublettensuche laufen über `.../ansprechpartner/pruefung`.
Ziel ist ausschließlich der aktive, für den Benutzer freigegebene Mandant.
Kundensichtbarkeit und Benutzeridentität werden bei jedem Endpunkt geprüft;
`quelle.angelegtVon` kommt vom angemeldeten Benutzer. Der ERP-API-Client benötigt
das Recht `nachtragen` für den Zielmandanten. Die App schreibt die neue Person
nicht direkt in `dbo.tblKun_Ansprech`.

Die gemeinsame Schema-Installation enthält `BMSApp.ContactCreationOperation`
samt Index. Der App-SQL-Login benötigt dort SELECT, INSERT und UPDATE. Die App
führt keine automatische Schema-Installation durch; eine fehlende Tabelle
sperrt den Dialog mit einer Fehlermeldung. Die vorhandene Kunden-API-Konfiguration
und `BMS_CUSTOMER_API_WRITE_ENABLED` gelten auch für diese Funktion.

Nachname ist Pflicht. Eine eigene Anschrift benötigt Straße, PLZ, Ort und
ISO-Land. Weitere Felder, Geburtstag und Ranking sind optional; ohne bewusste
Auswahl wird kein Ranking vergeben. Feldlängen entsprechen den ERP-Feldern.
Die Stammdatenlisten für Anrede, Sprache und Land stammen aus der ERP-API.
Vorhandene Personen lassen sich anhand ihrer technischen `lfdNr` öffnen.
Übersteuerbare Dubletten erfordern eine ausdrückliche Bestätigung und eine
Begründung mit 10 bis 500 Zeichen; Warnungen müssen ebenfalls bestätigt werden.

UUID, Eingaben und vollständiger ERP-Request werden vor dem Schreibversuch
gesichert. Bei Zeitüberschreitung oder unklarem Ergebnis bleiben die Eingaben
gesperrt. Derselbe Vorgang kann nach Schließen oder Reload wieder aufgenommen
werden; offene Vorgänge stehen zusätzlich in der serverseitigen Historie.
Ein anderer Kunde, Mandant oder Benutzer kann den Vorgang nicht übernehmen.
Eine Wiederholung sendet den ursprünglichen Request mit demselben Schlüssel.
Ein bestätigtes Ergebnis wird nur nachgeladen, auch wenn API-Schreibzugriffe
inzwischen gesperrt sind. Eine fehlgeschlagene Aktualisierung der Anzeige darf
keine neue Anlage auslösen.

Nach der Anlage prüft das Backend die mandantenbezogene `lfdNr` und lädt die
Person per `kdA_lfdNR` und Kundennummer aus SQL. Die Detailseite lädt alle
Ansprechpartner und Rankings neu und hebt die neue Person hervor. Bestehende
Auftragsauswahl, gespeicherte Ansprechpartner-IDs und Rankingänderungen nutzen
ihre bisherigen Wege. Falls die API nur das gewünschte Ranking nicht setzen
konnte, bleibt die Person erfolgreich angelegt; die Oberfläche zeigt einen
Hinweis zur nachträglichen Rankingprüfung. Die Historie enthält zusätzlich die
ERP-Vorgangs-ID zur Nachverfolgung. Ändern, Löschen und Rückbau sind keine
Bestandteile dieses Dialogs.

Die automatischen Prüfungen verwenden simulierte API- und SQL-Antworten.
Migration, Serverberechtigungen, Bereitstellung sowie ein Browserdurchlauf mit
echter ERP-Anlage müssen bei Inbetriebnahme geprüft werden.

## Lieferadressen im Auftrag über die ERP-API

Die Neuanlage im Auftragsdialog nutzt die BMS-Kunden-API. Das Backend schreibt
keine Lieferadress-Stammdaten mehr direkt in `dbo.tblKun_LiefAdress`.
Adressauswahl und Prüfung der technischen `kdL_ID` lesen weiterhin aus SQL.
Der Client benötigt das Recht `nachtragen` für den ausgewählten Mandanten;
zusätzliche Mandanten oder eine zentrale PLA-Anlage werden nicht ausgelöst.

`BMSApp.DeliveryAddressOperation` ist Bestandteil der gemeinsamen
Schema-Installation. Der App-SQL-Login benötigt dort SELECT, INSERT und UPDATE.
Ohne die Tabelle bleibt die Lieferadressfunktion gesperrt.

Die bestehenden Parameter `BMS_CUSTOMER_API_ENABLED`, Basisadresse, API-Key,
Zertifikatseinstellungen und `BMS_CUSTOMER_API_WRITE_ENABLED` gelten auch hier.
Bei gesperrten API-Schreibzugriffen ist ausschließlich die Vorprüfung möglich.
Die lokale `.env.prod` muss vor einer Freigabe mit der tatsächlich verwendeten
Serverkonfiguration abgeglichen werden.

Vor der Anlage werden Felder, Dubletten und Warnungen über den schreibfreien
Endpunkt `/{kundennummer}/lieferanschriften/pruefung` geprüft. Eine vorhandene
Adresse lässt sich direkt auswählen; ein bestätigter anderer Eintrag benötigt
10 bis 500 Zeichen Begründung. Matchcode (100), Ansprechpartner (150) und
Abholzeiten (250 Zeichen) werden vollständig übergeben. Die Region bestimmt die
API aus der neuen Anschrift. Der Ersteller kommt aus der angemeldeten Identität.

Anfrage und UUID werden vor dem Senden im Browser und im App-Schema gesichert.
Timeouts und unvollständige Antworten behalten denselben Schlüssel und dieselbe
ERP-Anfrage. Nach einem Reload lässt sich der Vorgang wieder aufnehmen; unbekannte
Vorgänge können zusätzlich aus der serverseitigen Historie wiederhergestellt
werden. Nach bestätigter Anlage wird exakt die zurückgegebene `kdL_ID` im
Zielmandanten nachgeladen. Ist die Adresse noch nicht lesbar, wiederholt der
nächste Versuch nur das Laden und löst keine neue ERP-Anlage aus.

Die Historie speichert die Vorgangs-ID des Mandanteneintrags für spätere
Nachverfolgung beziehungsweise einen gesonderten Rückbau. Eine Lieferadresse
bleibt wie bisher bestehen, wenn anschließend der Auftrag verworfen wird.
Ein tatsächlicher ERP-Anlagetest, Browserprüfung, Migration und Deployment
sind separat durchzuführen; der Kunden-Rückbaudialog umfasst diese Nachträge
nicht automatisch.

Dieses ZIP enthält ein Grundgerüst für die **BMS-App** als Monorepo (npm workspaces) mit:

- **Backend** mit Node.js, Express und SQL Server über `mssql`. Der Header `x-mandant` bestimmt den Mandanten. Der App-Betrieb benötigt kein ODBC-Paket.
- **Frontend**: React + Vite + Material UI (MUI), mobile-first, Burger-Menü, Liste + Detail
- **Frontend-Server (Prod)**: Express Static Server auf eigenem Port, inkl. Proxy auf das Backend (kein CORS nötig)
- **PM2 ready**: `ecosystem.config.cjs`

## Ziel-URLs (Standard)
- Frontend: `http://<server>:3090/bms-app`
- API (über Proxy, empfohlen): `http://<server>:3090/bms-app/api/...`
- API (direkt): `http://<server>:3091/api/...`

---

## Voraussetzungen und Entwicklung

Die aktuelle Laufzeit, Datenbankeinrichtung und Konfigurationsvorlagen stehen in
[INSTALLATION.md](docs/INSTALLATION.md). Datenzugriffe verwenden SQL Server.

```powershell
npm ci
# Apps mit den lokalen .env-Dateien konfigurieren und das Schema installieren.
npm run dev
```

Unter Windows startet `startapp.bat` Backend und Frontend in getrennten Fenstern
mit den Titeln `BMS-App - Backend - Port 3091` und `BMS-App - Frontend - Port 3090`
(Standardports). Die Titel bleiben auch nach dem Start der Node-Prozesse
erhalten. Die dafuer verwendete Hilfe in `scripts/start-app-console.bat` gilt nur
fuer diese Fenster; `start-auto-pull.bat` behaelt den Titel `Auto-Pull - BMS-App`.

Vor dem Start prueft `startapp.bat` die Standardports 3091 und 3090. Sind sie
durch eine bisherige `startapp.bat`-Instanz dieses Projektordners belegt, beendet
der Starter deren Konsolen mitsamt Kindprozessen und wartet auf
freie Ports. Fremde Prozesse und PM2-Instanzen werden nicht beendet; der Start
bricht dann mit Port und PID ab. Auch bei alten Startern ohne
`scripts/start-app-console.bat` muss die bisherige Instanz einmal manuell beendet
werden. Bei abweichend konfigurierten Ports gilt diese automatische Bereinigung
nicht.

## Setup (Production / ohne PM2)

Auf DB03 vor einem Update laufende Vorgänge abschließen lassen, Backend und Frontend
beenden und im Projektverzeichnis `git pull --ff-only` ausführen. Bei geänderten
Abhängigkeiten `npm.cmd ci --include=dev` im Projektverzeichnis ausführen.
`startapp.bat` startet das Backend direkt mit Node und baut bei
`NODE_ENV=production` das Frontend vor dem Start des Webservers.
Dateiänderungen werden erst nach einem manuellen Neustart übernommen.
Nur der explizite Backend-Entwicklungsstart mit `npm run dev` überwacht Änderungen.

Bei `LOG_LEVEL=1` protokolliert das Backend HTTP-Fehler und erfolgreiche Anfragen
ab zwei Sekunden. Für alle Anfragen ist `LOG_LEVEL=0` vorgesehen. Query-Parameter
werden im Zugriffsprotokoll ausgelassen. Bei aktivem Logging hängen Tagesdateien
`.JJJJ-MM-TT.log` an `LOG_FILE_PATH` an. Beim ersten Eintrag des Tages entfernt
die App eigene ältere Tagesdateien gemäß `LOG_EXPIRATION_DAYS` (Standard sieben
Kalendertage einschließlich heute). Die bisherige Sammeldatei bleibt erhalten.

Manueller Start ohne BAT im Projektverzeichnis
1. Frontend build:
   ```bash
   npm run build
   ```
2. Start:
   ```bash
   npm run start
   ```

---

## PM2
1. Frontend bauen:
   ```bash
   npm run build
   ```
2. Start mit PM2:
   ```bash
   pm2 start ecosystem.config.cjs
   ```

## Automatischer Git-Pull auf Windows Server

`scripts/auto-pull.ps1` aktualisiert `C:\_Services\BMS-App` per Fast-Forward
aus `origin/main`. Die [Einrichtungsanleitung](docs/AUTO-PULL.md) beschreibt
den Test, den dauerhaften Betrieb mit `scripts/auto-pull-loop.ps1` ohne
Aufgabenplanung und eine geplante Aufgabe alle 30 Minuten. Build, Paketinstallation,
SQL-Migrationen und Dienstneustart bleiben separate Schritte.

---

## Mandant-Handling
- Der Hauptmandant des angemeldeten Benutzers wird beim Start automatisch ermittelt und in `localStorage` gespeichert.
- Bei AKI wird `Frupack` als Hauptmandant verwendet.
- Die Mandantenauswahl wird nur über „Mandant wechseln“ geöffnet.
- Für API Requests wird der Header gesetzt:
  - `x-mandant: MLHolding` (Beispiel)
- Mandanten-Liste kommt aus:
  - `GET /api/mandants` (Proxy: `/bms-app/api/mandants`)

---

## Datenbankzugriff

Mandantenrouting erfolgt über `x-mandant`, `req.database` und die zentralen
SQL-/FX-Verbindungen. Das gemeinsame App-Schema liegt in der zentralen BMS-Datenbank.

## Projektstruktur
- `apps/backend` – API Server (Port 3091)
- `apps/frontend` – React App + Prod Static Server (Port 3090)



## Aufträge finalisieren und per MailService senden (EWS-Fallback)

Alle Auftrags- und Outbox-Tabellen werden mit dem gemeinsamen
[Installationsskript](docs/INSTALLATION.md) eingerichtet.

Bei einer manuellen Lieferadresse bleibt `ta_delivery_address_id` leer; bei
einer Auswahl aus `tblKun_LiefAdress` wird der technische Primärschlüssel
`kdL_ID` des Lieferadress-Datensatzes gespeichert. Das aktuelle Auftragsmodell
ist vollständig im gemeinsamen Installationsskript enthalten.

Das Backend benötigt folgende Werte in `apps/backend/.env`:

```dotenv
BMS_ORDER_MAIL_ENABLED=true
BMS_ORDER_MAIL_TEST_RECIPIENT=n.schroeder@filehouse.net
BMS_ORDER_MAIL_RETRY_INTERVAL_SECONDS=60
BMS_ORDER_MAIL_MAX_ATTEMPTS=10
BMS_MANDANT_MAIL_DISTRIBUTORS=frupack-europe@frupack.de|3
EWS_USERNAME=
EWS_PASSWORD=
EWS_EXCHANGE_VERSION=7
EWS_URL_EXTERN=
INVOICE_ROUTER_ADDRESS_MAP=
EWS_SHARED_MAILBOXES=
BMS_CREDIT_LIMIT_MAIL_ENABLED=true
BMS_CREDIT_LIMIT_MAIL_COOLDOWN_MONTHS=6
BMS_CREDIT_LIMIT_MAIL_RETRY_INTERVAL_SECONDS=60
BMS_CREDIT_LIMIT_MAIL_MAX_ATTEMPTS=10
```

`BMS_MANDANT_MAIL_DISTRIBUTORS` ordnet Verkaufsmails nach BMS-Status 2 einem
Mandanten-Mailverteiler zu. Das Format ist eine kommaseparierte Liste aus
`E-Mail-Adresse|Mandanten-ID`. Für Mandanten ohne Eintrag bleibt der bisherige
Versand an die aktiven AD-Empfänger bestehen. Der Testmandant mit ID `0` bleibt
von dieser Zuordnung ausgenommen.

## Werktäglicher Versand der Verfügbarkeitslisten

Der Backend-Worker erstellt montags bis freitags ab 07:00 Uhr (Zeitzone
`Europe/Berlin`) eine aktuelle klassische VL-Mail pro sichtbarem Verkaufsmandant
für NSC. Mandant `0` (Test) und die ausgeschlossenen Mandanten werden ausgelassen;
MLCompound (Mandant-ID `16`) ist für diesen Tagesversand ausdrücklich einbezogen,
auch wenn die allgemeine Mandantenfilterung die ID ausschließt. Die Outlook-Gruppe hat
`verfuegbarkeitsliste@mlplastics.de` als primäre SMTP-Adresse; ihre weiteren
SMTP-Aliasse zeigen auf dieselbe Gruppe. Für Westpoly (Mandant-ID `9`) wird
stattdessen an `kimaz@mlplastics.de`, `m.winkler@mlholding.org`,
`altendorf@westpoly.de` und `goede@mlholding.org` gesendet.

Die Versandtabellen sind Bestandteil der gemeinsamen Schema-Installation.
Der tägliche Versand wird über folgende Backend-Variablen gesteuert:

```dotenv
BMS_DAILY_VL_MAIL_ENABLED=true
BMS_DAILY_VL_MAIL_FROM_ADDRESS=verfuegbarkeitsliste@mlholding.org
BMS_DAILY_VL_MAIL_FROM_DISPLAY_NAME="Verf\u00fcgbarkeitsliste - MLHolding GmbH"
BMS_DAILY_VL_MAIL_RECIPIENT=verfuegbarkeitsliste@mlplastics.de
BMS_DAILY_VL_MAIL_EXCLUDED_MANDANT_IDS=1,6,8,13,14,15,17,18
BMS_DAILY_VL_MAIL_WESTPOLY_COMPANY_ID=9
BMS_DAILY_VL_MAIL_WESTPOLY_RECIPIENTS=kimaz@mlplastics.de,m.winkler@mlholding.org,altendorf@westpoly.de,goede@mlholding.org
```

Absenderadresse und Anzeigename gelten nur für die täglichen VL-Mails, sowohl
beim MailService als auch beim EWS-Fallback. Beide Versandwege benötigen die
Berechtigung, mit dieser Adresse zu senden. Ohne die beiden Absenderwerte bleibt
der bisherige Standardabsender bestehen. Verkaufsmeldungen nach Auftragsabschluss
behalten ihre eigene Absenderlogik.

Im Anzeigenamen wird `\u00fc` als `ü` gelesen. Diese ASCII-Schreibweise bleibt
auch beim Kopieren über ANSI-Editoren erhalten; korrektes UTF-8 mit einem
direkten `ü` funktioniert weiterhin. Der bekannte beschädigte Wortlaut
`Verf�gbarkeitsliste` wird für diesen Absender ebenfalls korrigiert.

`BMS_DAILY_VL_MAIL_ENABLED` muss in der Produktionskonfiguration auf `true`
stehen. In Entwicklungs- und Testumgebungen bleibt der Standard `false`, damit
der dort gestartete Backend-Prozess nicht an den echten Verteiler sendet. Ein
eindeutiger Datenbankeintrag pro Datum und Mandant verhindert Doppelversand;
nicht zugestellte Mails werden mit begrenzten Wiederholungen erneut versucht.
Enthält die aktuelle VL keine Einträge, wird der Mandant für diesen Tag als
übersprungen markiert und erhält keine Mail.

## Filehouse MailService für den Mailversand

Der Backend-Mailversand verwendet den zentralen Filehouse MailService bevorzugt.
Der wiederverwendbare Node.js-Client liegt unter
`packages/filehouse-mailservice-client`; spätere Node.js-Anwendungen können dieses
Workspace-Paket ebenfalls verwenden. Der Service nimmt die Mail zunächst dauerhaft
an und versendet sie anschließend selbstständig weiter.

Für die BMS-App werden zusätzlich zu den bestehenden EWS-Werten folgende Variablen
benötigt:

```dotenv
FILEHOUSE_MAIL_SERVICE_ENABLED=true
FILEHOUSE_MAIL_SERVICE_BASE_ADDRESS=https://db03.domkimaz.de.local:3300/
FILEHOUSE_MAIL_SERVICE_API_KEY=
FILEHOUSE_MAIL_SERVICE_API_KEY_HEADER_NAME=X-Api-Key
FILEHOUSE_MAIL_SERVICE_TIMEOUT_MS=100000
BMS_ORDER_MAIL_EWS_FALLBACK=true
```

Der API-Key darf nicht in die Versionsverwaltung. Eine erfolgreiche MailService-
Antwort bedeutet, dass die Mail dauerhaft angenommen wurde. Bei Netzwerk- oder
Timeout-Fehlern sowie HTTP 408, 429 und 5xx verwendet die BMS-App bei aktiviertem
Fallback den bisherigen EWS-Versand; fachliche HTTP-4xx-Fehler werden nicht
blind über EWS wiederholt.

Beim Deployment muss der gesamte Monorepo-Inhalt einschließlich
`packages/filehouse-mailservice-client`, der Root-`package.json` und
`package-lock.json` übernommen werden. Nicht nur `apps/backend` kopieren. Nach
dem Kopieren im Projekt-Root einmal `npm install --include=dev` ausführen; damit
wird der Workspace-Client unter `node_modules/@filehouse/mailservice-client`
verfügbar und auch `vite` für `npm run dev` bzw. den Frontend-Build installiert.
Für eine fertige Produktion, deren Frontend bereits gebaut wurde und nur über
`npm start` läuft, kann stattdessen `npm install --omit=dev` verwendet werden.

Wenn `BMS_ORDER_MAIL_TEST_RECIPIENT` gesetzt ist, werden ausnahmslos alle
Auftragsmails an diese Adresse gesendet. Erst nach Abschluss der Tests darf der
Wert geleert werden; danach gilt Customer Service aus
`INVOICE_ROUTER_ADDRESS_MAP` mit `EWS_SHARED_MAILBOXES` als Buchhaltungs-Fallback.
Der Testmandant mit der ID `0` ist davon ausgenommen und sendet Auftragsmails
an `m.frank@filehouse.net`.

### Kreditlimit-Anfrage beim Auftragsversand

Kreditlimit- und Outbox-Tabellen sind Bestandteil der gemeinsamen Schema-Installation.
Beim Klick auf „An BMS senden“ prüft die App das Kreditlimit und zeigt bei
Überschreitung den Dialog zur manuellen Eingabe des gewünschten Kreditlimits.
Der Betrag wird weder aus der erwarteten Auslastung abgeleitet noch auf feste
Schritte gerundet. Der Außendienst entscheidet ausdrücklich, ob die zusätzliche
Kreditlimit-Mail mit dem eingegebenen Betrag gesendet wird; die Auftragsmail
wird in beiden Fällen versendet. Die Überschreitungsprüfung addiert offene
Rechnungen und den aktuellen Auftrag als mögliche neue Rechnung. Andere
offene App-/ERP-Aufträge werden nicht mitgerechnet. Beide Beträge und ihre
Summe bestimmen nicht den manuell eingegebenen Kreditwunsch.

Die Mail verwendet den Betreff `Kreditanfrage <Kundenname>` und enthält den
Kreditwunsch, Kunden- und Mandantendaten, den Kunden-Außendienst, das bisherige
Kreditlimit sowie die optionale Anmerkung. Die Anmerkung ist ein mehrzeiliges
Textfeld; auf dem iPhone kann die Tastatur-Diktierfunktion den gesprochenen
Text eintragen. Die Mail geht an Kimaz und Petschler, mit Meyer, dem
mandantabhängigen Customer Service aus `INVOICE_ROUTER_ADDRESS_MAP` sowie den
mandantabhängigen GF-Empfängern in CC. Die Zuordnung erfolgt über die
Mandanten-ID hinter dem Pipe-Zeichen (`E-Mail-Adresse|Mandanten-ID`). Ein
gesetzter `BMS_ORDER_MAIL_TEST_RECIPIENT` bleibt ein isolierter Testversand an
nur diese Adresse; echte CC-Empfänger werden dann nicht angeschrieben.

Die Kreditlimit-Mail verwendet die E-Mail-Adresse und den Namen des
Auftragserstellers als expliziten Absender. Die Empfänger- und CC-Auswahl bleibt
unverändert. Die erforderlichen Absenderfelder enthält das gemeinsame Schema.
Der MailService muss zum Senden mit dieser Absenderadresse berechtigt sein.

Die aktuelle CHECK-Bedingung enthält `credit_limit_request_user_confirmed`
sowie die weiterhin unterstützten früheren Typen.

Offene Kreditlimit-Mails aus der früheren Automatik werden nicht mehr vom
Worker versendet. Die separate Bankdaten-Erinnerung bleibt bei einem
Kreditlimit von `0` bestehen und wird weiterhin höchstens einmal pro
Cooldown-Zeitraum an den Haupt-Außendienst gesendet. Steht in
`tblKunden.kd_Insolvenz` der Wert `1`, werden Kreditlimit- und Bankdaten-Mail
unterdrückt. Die normale Auftragsmail wird weiterhin gesendet und beginnt mit
dem fett roten Hinweis „Kunde insolvent!“.

## Erinnerung an eigene, noch nicht an BMS übertragene Aufträge

Die serverseitige Prüfung verwendet die Reminder-Tabelle aus dem gemeinsamen
Installationsschema. Der Reminder ist standardmäßig deaktiviert. Zum Aktivieren
wird im Backend mindestens das Intervall gesetzt:

```dotenv
BMS_UNFINALIZED_ORDER_REMINDER_INTERVAL_MINUTES=60
```

`BMS_UNFINALIZED_ORDER_REMINDER_USER_EMAIL` ist optional. Wenn die Variable
gesetzt ist, läuft der Reminder als Test-Override ausschließlich für diesen
Benutzer. Wenn sie leer oder nicht gesetzt ist, werden alle offenen eigenen
Aufträge nach ihrem `ta_CreatedBy`-Mitarbeiterkürzel gruppiert und die
zugehörigen E-Mail-Adressen aus der BMS-FX-Mitarbeiterquelle ermittelt.

Die Aktivierungslogik bleibt unverändert: Beide Reminder-Variablen leer oder ein
ungültiges Intervall deaktivieren den Prozess. Nur ein gültiges Intervall prüft
alle Benutzer mit eigenen offenen Aufträgen. Ist zusätzlich
`BMS_UNFINALIZED_ORDER_REMINDER_USER_EMAIL` gesetzt, wird ausschließlich dieser
Benutzer geprüft. Push wird weiterhin zuerst versucht; die E-Mail ist der bisherige
Fallback. Auch für diese E-Mail wird MailService bevorzugt und EWS bleibt als
Fallback erhalten.

Ein leeres, ungültiges oder nicht positives Intervall deaktiviert den gesamten
Prozess. Der konfigurierte Benutzer wird über die bestehende
Mitarbeiterquelle geprüft; gezählt werden seine eigenen Datensätze mit
`ta_completed = 0` über alle Mandanten. Der Worker meldet zunächst über aktive
Push-Abonnements dieses Benutzers. Wenn kein Push zugestellt werden kann, wird
die E-Mail über den MailService an die ermittelte Benutzeradresse gesendet;
bei einem Servicefehler bleibt EWS der Fallback.

## Rueckgabe eines Temp-Auftrags durch den CS

Das aktuelle Schema enthält `ta_return_comment` und den Zustandsbereich für
die einmalige Push-Zustellung bei einer CS-Rückgabe.

Das Backend prueft die Temp-Auftraege standardmaessig alle 60 Sekunden. Der Abstand
kann ueber `BMS_TEMP_ORDER_REWORK_PUSH_INTERVAL_SECONDS` geaendert werden. Wenn der
CS den Status auf `3` setzt, wird der Auftragsersteller anhand von `ta_CreatedBy`
ermittelt und erhaelt den Rueckgabegrund per Push. Ein Klick auf die Meldung oeffnet
den Auftrag direkt; der Rueckgabegrund steht zusaetzlich im Auftragsdetail. Nach dem
erneuten Senden an BMS wird der alte Rueckgabegrund geloescht.

## Mandantenauswahl

Beim normalen Aufruf der App wird der Hauptmandant des Benutzers gesetzt und direkt
die Kundenliste geöffnet. Eine Auswahl ist nur beim bewussten Mandantenwechsel
erforderlich.

Die im Frontend angezeigten Mandanten koennen ueber `VITE_MANDANT_EXCLUDE_IDS` als
kommagetrennte BMS-Mandanten-IDs ausgeblendet werden. Die Einstellung wirkt auf
die Auswahl im Frontend für reguläre Benutzer. Die Geschäftsführung sieht
alle regulären Mandanten aus dem Serverkatalog.

Der offizielle Testmandant mit ID `0` bleibt fuer die meisten Benutzer ausgeblendet.
Benutzer mit den Kuerzeln `MFR` oder `NSC` sehen ihn wieder, sofern die bestehende
Mandantenberechtigung des Backends den Mandanten ebenfalls liefert.

Beispiel:

```dotenv
VITE_MANDANT_EXCLUDE_IDS=0,1,6,8,13,14,15,16,17,18
```

Nach einer Aenderung muss das Frontend neu gebaut werden. FrupackSweden (ID 19)
verwendet fuer Auftragsmails dieselbe Customer-Service-Adresse wie FrupackNordic:
`cs@frupack.dk`.

## Optionen in der VL (Pilot)

Der Reader speichert normalisierte Preise, positionsbezogene Verpackung und
Gewichte samt Herkunft. Die App unterscheidet Mindestabnahme und Chargenbestand.
Rohwerte bleiben erhalten; Lieferantenregeln und Kontenzuordnungen werden
umgebungsbezogen eingerichtet. Die Tabellen sind vollständig im gemeinsamen
Installationsskript enthalten.

Bekannte MFI-Widersprueche sind ein harter Ausschluss. Der Reader entfernt sie aus den Kandidaten, die App blockiert sie auch bei manueller Artikelsuche ohne uebergehbare Warnung. Die kleine synchronisierte `options/mfi-compatibility.js` validiert nur den einzeln angeklickten Artikel; sie startet keinen Katalogabgleich. Fehlende Messwerte oder Pruefbedingungen werden als ungeprueft gekennzeichnet und erfordern bei manueller Auswahl eine ausdrueckliche Bestaetigung. Bestehende Zuordnungen werden bei Widerspruechen sichtbar markiert und nicht automatisch ersetzt.

Die vier Geschäftsführer und die verifizierten Pilotidentitäten AKI, NSC und MFR
erhalten die Optionsvorschau. Ihre VL nutzt `GET /vl/entries` und sortiert
Bestands- und Optionspositionen gemeinsam vor der Pagination aufsteigend nach
MFI. Optionspositionen sind grün und öffnen die Optionsdetails. Sie bieten in
der VL keine Warenkorb- oder Reservierungsaktionen. Die App prüft Frupack-Gruppen-
und Einzelmandantenrechte serverseitig. Für Schreibvorgänge, die den
Herkunftsmandanten erfordern, wird dieser als aktiver Mandant ausgewählt.

Optionsabgleiche, vollständige Kandidaten, Warteschlange, Lieferantenkonten
und Reader-Verarbeitung sind Bestandteil des gemeinsamen Installationsschemas.
Der OptionReader berechnet Vorschläge im Hintergrund einschließlich
Einkaufshistorie. VL, Detailansicht und Kandidatenabfragen starten keinen
Artikelabgleich.

Eine manuelle Zuordnung prueft Berechtigung, aktiven Artikel, Eingabestand und Artikel-Fingerabdruck. Gespeicherte technische Widersprueche erfordern Bestaetigung. Die manuelle Artikelsuche bleibt eine einfache SQL-Suche ohne automatische Bewertung; ihre Ergebnisse sind ausdruecklich ungeprueft. Die App speichert die Entscheidung und fordert den Reader ueber BMSApp.tblOptionenAbgleichAuftrag zum Aktualisieren und Pruefen einer Lernregel auf. Sie berechnet diese Regel nicht selbst. Vorschlagsstand und laufende Aktualisierung werden angezeigt; der letzte vollstaendige Stand bleibt bei Workerfehlern verfuegbar. Historische Belege und Bestellanzahlen stehen bei den Kandidaten.

Der Reader startet seinen Abgleichprozess automatisch; beide Projekte muessen fuer diese Umstellung aktualisiert werden. Die alte Datei options/article-matching.js wird nur noch von bestehenden Legacy-Unit-Tests referenziert und ist nicht Teil des produktiven Ladepfads. Es werden keine Historientreffer als bestaetigte Wareneingaenge oder neue Chargenmesswerte behandelt.
