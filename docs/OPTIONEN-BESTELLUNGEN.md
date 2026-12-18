# Optionen bestellen

Optionen verwenden Bestellwarenkorb, Bestellmaske, Temp-Bestellung und den
bestehenden Status-/Mailablauf. Lieferant wird nach Herkunft, Kontenzuordnung
und ERP-Daten vorgeschlagen. Der Einstieg aus einer Lieferantenseite bevorzugt
deren passendes Konto. Der Benutzer kann den Lieferanten ändern; ein einzelner
zulässiger Artikelvorschlag wird vorbelegt. Eine zusätzliche Lieferanten-Bestätigungsbox
entfällt; die Übernahme in den Bestellwarenkorb bestätigt die aktuelle Auswahl.
Eine abweichende Lieferantenauswahl
und die manuelle Artikelsuche bleiben möglich. Technische MFI-Widersprüche sperren
den Artikel. Fehlende Materialangaben oder Prüfbedingungen verlangen keine
zusätzliche Bestätigungsbox; die Übernahme bestätigt die gewählte Artikelzuordnung.
Die Auswahl ändert keine gemeinsame Optionszuordnung und erzeugt keine Lernregel.
Der Dialog zeigt Lieferant, Artikel, Verpackungsart und Mengenangaben von Beginn
an. Die Artikelsuche wird über die Lupe geöffnet. Genau ein widerspruchsfreier
Artikelkandidat wird vorausgewählt, auch bei unvollständigen Quellenangaben.
Bei mehreren oder keinen Kandidaten bleibt die Auswahl
leer. Die Artikelbezeichnung enthält keine angehängte interne Artikelkennung.
Bei fehlenden Vorschlägen erscheint der Hinweis auf die Artikelsuche.
Lieferant und Artikel verwenden eine kleinere Schrift in Auswahl und Trefferliste.
Die Bestellmenge ist stets sichtbar und startet mit der maximal verfügbaren
Restmenge; der Benutzer kann sie reduzieren. Die Auswahl übernimmt genau diese
Menge in den Warenkorb. Die API prüft positive Mengen auf Gramm genau gegen die
für die gewählte Verpackung verfügbare Restmenge; Speichern und Übergabe prüfen
weiterhin unter Sperre gegen konkurrierende Bestellungen.
Bei einem anderen Lieferanten im bestehenden Warenkorb führt die Fehlermeldung
über "Zum Bestellwarenkorb" direkt dorthin. Der Rückweg führt zur Optionsseite und
zur betroffenen Position; der Bestelldialog wird nicht automatisch wieder geöffnet.
Der Link verändert keine vorhandenen Warenkorbpositionen.
Andere Warenkorbeinstiege behalten ihr eigenes Rücksprungziel inklusive Suchfilter,
Seite und aufgeklappten Bereichen. Das beim aktuellen Einstieg mitgegebene Ziel
hat Vorrang vor einem älteren gespeicherten Optionsziel; bei direktem Aufruf gilt
weiter das gespeicherte Ziel beziehungsweise die bisherige Lieferantenansicht.

## Fristen

OptionReader verwendet `OPTION_READER_DEFAULT_VALIDITY_WORKDAYS=3`. Eine echte
Lieferantenfrist bleibt erhalten. Sonst gelten drei Tage Montag bis Freitag ab
dem ursprünglichen Maileingang (Europe/Berlin); Eingangstag zählt nicht, Feiertage
werden mitgezählt. Gültigkeit endet am Tagesende. Die alte Variable
`OPTION_READER_DEFAULT_VALIDITY_DAYS` ist außer Betrieb.

Alle Optionsansichten schließen abgelaufene Positionen und Demos aus. Auch
`preview=1` hebt den Filter nicht mehr auf. Vorschläge, Speichern und Übergabe
prüfen die Gültigkeit ebenfalls. Bestehende übergebene Bestellungen bleiben in
der Bestellhistorie sichtbar. Die fachlichen Pilot-Berechtigungen bleiben erhalten.

## Schnittstelle für ERP/BMS

Die zentrale Tabelle `BMSApp.tbl_Temp_Best_Position` erhält:

| Spalte | Typ | Bedeutung |
| --- | --- | --- |
| `OptionID` | `INT NULL` | `NULL`: normale Bestellung; sonst `BMSApp.tblOptionen.op_id` |
| `OptionPositionID` | `INT NULL` | Konkrete `BMSApp.tblOptionenPositionen.opp_id` innerhalb dieser Option |
| `tbp_option_mfi_acknowledged` | `BIT NOT NULL` | Historische Einzelbestätigung; im Bestellweg nicht mehr erforderlich |

Die beiden IDs sind gemeinsam gesetzt oder gemeinsam `NULL`. Fremdschlüssel
prüfen auch ihre Zusammengehörigkeit. Es gibt kein zusätzliches Windows-Userfeld.
Die integrierte Windows-Anmeldung wird nur für die Schema-/Datenanpassung genutzt.

Positionskopien behalten die Optionsreferenzen. Änderungen, Nacharbeit und erneutes
Laden erhalten sie ebenfalls. Normale Bestellungen benötigen weiterhin einen
historischen Einkauf; bestätigte Optionspositionen dürfen aktive ERP-Artikel ohne
Einkaufshistorie verwenden. Lieferantennachweis ist die bestehende Lieferantenzuordnung,
eine vorhandene Einkaufshistorie oder eine aktive Optionskontenzuordnung im Zielmandanten.
Damit wird z.B. Borealis LF0124 trotz fehlender Kunden-Lieferanten-Verknüpfung erkannt.

Der Zwischendialog „Option bestellen“ zeigt den Ladeort aus der Option. Bei FCA
und EXW können im Bestellwarenkorb Abholadressen aus dem Lieferantenstamm
ausgewählt oder neue Ladeorte über das kleine Plus in einer eigenen
Maske erfasst: Firma/Lager, Straße, PLZ, Ort, Land sowie optionale Ladezeiten,
Kontakt und Hinweise. Die Länderauswahl verwendet dieselben BMS-Länder wie neue
Lieferadressen bei Aufträgen. Der vollständige Text wird in die Bestellung
übernommen; ein neuer Ladeort behält die manuelle Herkunft und keine technische
Adress-ID.
Die Auswahl verwendet dieselbe kompakte Darstellung wie Lieferadressen bei
Aufträgen: Firma fett, Ort/Adresse klein darunter. Wiederholte Adressüberschriften
und Transporthinweise erscheinen nicht als riesige Dropdown-Einträge. Die
Bestellung speichert die vollständige Adresse einschließlich aller Hinweise.
Ansprechpartner stehen aus den Lieferantenkontakten zur Auswahl; vorhandene
manuelle Kontakttexte bleiben erhalten und sind weiterhin eingebbar. Im
Bestellwarenkorb entfallen Artikelindex und die zusätzliche blaue Optionszeile.
"Weiter einkaufen" steht links vor "Bestellentwurf speichern".
Ein neuer Ladeort wird als Text mit `tb_loading_location_source='manual'`,
`tb_loading_location_changed=1` und technischer Adress-ID `NULL` gespeichert.

Status bleibt: 0 Entwurf, 1 an BMS übergeben, 2 durch BMS übernommen, 3 Nacharbeit.
Die interne CS-Mail nennt die Optionsreferenzen. Der ERP-Importer muss `OptionID` übernehmen/auswerten. Die App erfindet
keinen externen Bestellendpunkt, solange dieser nicht existiert.

## Automatisches Optionsblatt

Beim Speichern einer Optionsbestellung erzeugt die App ein gemeinsames
`Option.pdf` für die bestellten Optionspositionen. Das PDF steht in der
Bestellung und in der internen CS-Mail vor den manuell hochgeladenen Anhängen.
Bei Änderungen aktualisiert die App die Bestellwerte anhand der gespeicherten
Optionsdaten. Wird die letzte Optionsposition entfernt, entfällt das Optionsblatt.
Bestehende bearbeitbare Optionsbestellungen erhalten es beim nächsten Speichern
oder bei der Übergabe. Bereits übergebene Bestellungen werden nicht rückwirkend geändert.

Bestehende Installationen führen vor der Nutzung
[`purchase-option-pdf.sql`](../apps/backend/sql/upgrades/purchase-option-pdf.sql)
in der zentralen BMS-Datenbank aus. Die Neuinstallation enthält die Spalte bereits.

## Teilmengen und Gleichzeitigkeit

Eine von BMS übernommene Bestellung (Status 2) belegt nur die bestellten
Mengen der jeweiligen Optionspositionen. Die Optionsliste, die VL und die
Lieferantenansicht zeigen jede gültige Position mit Restmenge oder noch
ungeklärter Gesamtmenge. Ausgeschöpfte Positionen entfallen in der Auswahl.
Sind alle Positionen ausgeschöpft, entfällt dort auch die Option.

Bei Teilbestellungen bleibt die ursprüngliche Menge sichtbar. „Verfügbare Menge“
zeigt den verbleibenden Anteil. Dieser ist im Bestelldialog vorbelegt und
kann erneut reduziert werden. Über einen direkten Positionslink bleiben
Belegungen auch bei 0 kg nachvollziehbar. Eine weitere Bestellung ist dann
gesperrt. Die Regeln für unverbindliche Kundenangebote bleiben unverändert.

Die Obergrenze gilt pro Optionsposition gemeinsam für alle Mandanten/Lieferanten.
Ein belegter Chargenbestand ist die Gesamtgrenze; sonst gilt die angebotene maximale
kg-Menge, bei einer Einzelmenge diese. Eine Mindestabnahme ist keine Gesamtmenge.
Konkrete Truck-Anzahlen werden automatisch berechnet. Eine eindeutig erkannte
Verpackungsart wird vorausgewählt: über die normierte Verpackungs-ID oder eine
eindeutige Bezeichnung aus der Bestellauswahlliste. Reine Vermutungen und Angaben
wie "Sackware / Big Bags / Octabins" gelten nicht als eindeutige Verpackungsart.
Fehlende, vermutete oder nicht zuordenbare Verpackung wird im Bestelldialog mit
Sackware vorbelegt. Originale und bereits bestätigte Verpackungen haben Vorrang.
Die Angebotsansicht zeigt die ursprüngliche Verpackung weiterhin als „ungeklärt“;
die Vorbelegung verändert keine Quelldaten. Siloware ergibt nach Auswahl 25.000 kg je Truck.
Bei Sackware und anderen Verpackungsarten gelten
24.750 kg je Truck. Eine Spanne 1–2 Trucks verwendet die Obergrenze 2. Der Dialog
zeigt direkt die kg-Gesamtmenge, ohne Einheitenauswahl und ohne zusätzliche
Mengenbestätigung. Bereits belegte kleinere kg-/Chargenmengen begrenzen weiterhin
das Angebot. Frühere manuelle Truck-Bestätigungen ändern diese feste Regel nicht.
Liste und Detailansicht berechnen ihre verfügbare Menge anhand der erkannten
Verpackung und ziehen gespeicherte Bestellungen ab. Bei ungeklärter Verpackung
rechnen sie zunächst mit 24.750 kg Sackware je LKW. Im Bestellweg
bleibt die ausdrücklich gewählte Verpackungsart für die Mengenprüfung maßgeblich.

Steht in der Quelle nur "full truck loads" ohne Anzahl oder bekannte Gesamtmenge,
setzt die App automatisch eine LKW-Ladung an und berechnet die kg-Menge anhand
der gewählten Verpackung.
Nur sonstige Optionen ohne belegte kg-Gesamtmenge benötigen weiterhin eine
manuelle Menge mit ausdrücklicher kg-/t-Auswahl. Eindeutig normalisierte Mengen
benötigen diese Bestätigung nicht. Der OptionReader erkennt Originaleinheiten,
bestimmte Tabellenüberschriften und freigegebene Lieferanten-/Ladegewichtsregeln.
Ungeklärte Angaben werden nicht pauschal als kg oder Tonnen interpretiert.
Die Eingabe betrifft die gesamte Optionsposition, nicht nur eine Teilbestellung;
der Bestellpreis wird weiterhin in EUR/t eingegeben.

Die manuelle Bestätigung liegt an der Optionsposition in
`opp_GesamtmengeBestaetigtKg`, `opp_MengeBestaetigtQuellHash`,
`opp_MengeBestaetigtVon` und `opp_MengeBestaetigtAm`. Bei Truck-Optionen speichern
`opp_MengeBestaetigtVerpackungsartID` und `opp_MengeBestaetigtTrucks` zusätzlich die
gewählte Verpackung und gegebenenfalls die Truck-Anzahl. Der Hash bindet sie an die
ursprünglichen Mengenangaben. Der Hintergrundabgleich überschreibt diese Felder
nicht; bloße Änderungen am Matching-Zeitpunkt entwerten die Bestätigung nicht.
Veränderte ursprüngliche Mengen verlangen dagegen eine neue Bestätigung.
Eine manuell bestätigte Gesamtmenge kann im selben Dialog korrigiert werden,
aber nicht unter bereits verplante Mengen. Konkurrierende Korrekturen werden
über Quellsperre und Vergleich der vorher bestätigten Menge abgefangen.

Ein Verpackungswechsel berechnet konkrete Truck-Mengen sofort neu. Nur bei
manuell ergänzter Truck-Anzahl wird die Mengenbestätigung zurückgesetzt.
Die gewählte Verpackung geht in den Bestellkopf über;
die ursprüngliche Quellenverpackung bleibt als Positions-Snapshot erhalten.
Ein bereits anders verpackter Warenkorb wird nicht still überschrieben. Auch beim
Bearbeiten und Abschließen begrenzt die gewählte Verpackung die zulässige Truck-Menge.

Alle gespeicherten Temp-Positionen zählen: Entwurf, Übergabe, ERP-Übernahme und
Nacharbeit. Auch Positionskopien werden addiert. Eine eigene Änderung schließt
die bisherige Bestellung aus und prüft stattdessen ihre vollständige neue Menge.
Die Quelle wird in einer Transaktion mit `UPDLOCK,HOLDLOCK` gesperrt. So können
konkurrierende Bestellungen dieselbe Restmenge nicht doppelt vergeben.
Löschen/Reduzieren eines bearbeitbaren Entwurfs gibt Menge frei; ein Browserwarenkorb
allein reserviert noch nichts. Übernommene Temp-Zeilen müssen erhalten bleiben,
solange sie die Mengennachverfolgung bilden. ERP-Zeilen werden nicht doppelt addiert.
Ein künftiger ERP-Endpunkt benötigt dieselbe Mengen-/Idempotenzregel.

## Installation und Prüfung

Das gemeinsame [Installationsskript](../apps/backend/sql/install_BMSApp.sql)
enthält alle Options-/Bestelltabellen und Verknüpfungen. Einrichtung und isolierter
Neuaufbau-Test stehen in [INSTALLATION.md](INSTALLATION.md). Alte Einmalmigrationen
und Fristkorrekturen gehören nicht zur Neuinstallation.

Für den separaten SQL-Test wird der Microsoft ODBC Driver 18 für SQL Server
benötigt. Auf dem Testrechner das Node-Modul im Skriptordner installieren.

```powershell
npm.cmd install --prefix apps/backend/scripts --no-save --package-lock=false odbc@2.4.9
```

`node apps/backend/scripts/smoke-option-purchases.js` prüft mit integrierter
Windows-Anmeldung die echten Sperren in zwei konkurrierenden Verbindungen,
mandantenübergreifende Mengen, Eigenänderungen und Übermengen. Alle Testzeilen
werden zurückgerollt; es wird nichts an BMS übergeben und keine Mail ausgelöst.
