# Optionen und Forecast

Die Optionsansichten kennzeichnen den Anbieter mit „Anbieter“.
In den Details stehen Beschriftung und Wert auch auf schmalen Ansichten nebeneinander.
Mail- und PDF-Symbole stehen klein direkt am Anbieternamen. Ein eindeutig belegter
Ansprechpartner steht darunter ohne eigene Beschriftung; eine vorhandene Telefon-
oder Mobilnummer ist über das Telefonsymbol per `tel:` erreichbar. Fehlt die
Nummer im Angebot, wird sie vom eindeutig zugeordneten BMS-Ansprechpartner im
aktiven Mandanten ergänzt (Telefon, ersatzweise Privattelefon oder Mobilnummer).
Die Zuordnung bleibt auf passende Lieferantenkonten beschränkt; mehrdeutige
Kontakte oder widersprüchliche Telefonnummern werden nicht automatisch verwendet.
Die ursprünglichen Angebotskontakte und BMS-Kontaktdaten bleiben unverändert. Ohne Person
entfällt die Kontaktzeile vollständig.
Nach der Gültigkeit folgen Produktname, kleiner Artikelname und Preis, darunter
Incoterm/Abholort, Verpackung, Menge, MFI und optionale Charge sowie weitere Angaben.
Die Prüfmethode steht ohne Präfix in Klammern hinter dem MFI. Der Trennstrich vor
dem Produkt entfällt. „Bestellen“ steht unten rechts. Ungeklärte Verpackung heißt
„ungeklärt“.
Truck-Mengen erscheinen etwa als „1–2 LKW (24.750–49.500 kg)“; bei ungeklärter
Verpackung gilt zunächst Sackware mit 24.750 kg je LKW als Berechnungsstandard.
Steht nur „full truck loads“ ohne Anzahl und ohne belegte Gesamtmenge in der
Quelle, setzt die App für Anzeige und Bestellung eine LKW-Ladung an.
„Incoterms 2020“ wird in der kompakten Lieferbedingung ausgeblendet; die gespeicherte
Angabe und angebotene Alternativen bleiben erhalten. Die Blöcke „Verladung/Hinweise“
und „Prüf- und Importhinweise“ werden weder im Angebotskopf noch an den Positionen
angezeigt. Auch die Optionszeilen der VL zeigen keine Import- oder
Normalisierungshinweise. Die Originalbelege bleiben zugänglich; gespeicherte
Quelldaten und die Prüfungen im Bestellablauf bleiben erhalten.

Verpackungsbezeichnungen werden für die Anzeige aus der vorhandenen zweisprachigen
BMS-Liste `dbo.tblSprachenTexte` (Gruppe 1, Ort `BE, AB`) übersetzt. Beispielsweise
wird „BAGS“ zu „Sackware“ und „Bags and / or Bulk“ zu „Sackware und/oder Siloware“;
„Big Bags“ bleibt eine eigene Art. Gewichte, Zusätze, unbekannte Bezeichnungen und
angebotene Alternativen bleiben erhalten. Die Übersetzung wählt keine Verpackung
aus und verändert weder Originalangaben noch Berechnungen oder gespeicherte Daten.

Das Mail-Symbol öffnet den gespeicherten Mailtext in einer isolierten Ansicht
ohne Skripte oder externe Ressourcen. Referenzierte Inline-Grafiken werden vom
OptionReader in `op_QuelleMailbilderJson` gesichert und als lokale Bilddaten angezeigt.
Das PDF-Symbol zeigt das unveränderte Original mit PDF.js innerhalb der App, einschließlich
XFA-Formularen. Nur wenn Abruf, Einlesen oder Darstellung des Originals scheitern,
wird die erzeugte lesbare Vorschau geladen und ausdrücklich als Ersatzansicht bezeichnet.
Bei fehlender Berechtigung wird keine Ersatzdatei angefordert.
Die API lädt Inhalte erst bei Bedarf über
`GET /options/:id/source/mail` bzw. `/source/file`; es gelten dieselben Pilot- und
Mandantenprüfungen sowie dieselbe gemeinsame Sichtbarkeit aktueller Optionen wie
für die Optionsdetails. Der gezielte Nachimport über OptionReader ist unten beschrieben.

## Gegenoption für TotalEnergies im Testbetrieb

Bei TotalEnergies steht die Total-Referenz aus `op_Angebotsnummer` in den
Optionsdetails. „Gegenoption“ ist für FRU mit Schreibzugriff bei Angeboten
mit Referenz und Quelldatei vorgesehen. Das Backend prüft vor dem Öffnen,
der Vorschau und dem Versand das freigegebene Original, die Lieferantenkennung,
das FRU-Käuferkonto, die Frist und die verfügbaren Mengen aller Chargen.
Eine unbekannte XFA-Vorlage oder widersprüchliche Daten stoppen den Vorgang.

Die aktuelle Charge ist vorausgewählt, weitere Chargen derselben Referenz
können hinzugenommen werden. Mengen in ganzen kg, Preis in EUR/t, Incoterm,
Warenempfänger und Datum prüfen. Eine unveränderte Vollannahme ist gesperrt.
Auch die Teilauswahl bei gleichem Preis gilt als Gegenangebot. Erst nach
„Gegenangebot prüfen“ und der eigenen Bestätigung über „Testmail an mich senden“
wird eine Kopie des ausgefüllten XFA-Formulars an den MailService übergeben.
Für die Sichtprüfung der PDF ist ein XFA-fähiger Reader erforderlich.

Einziger Empfänger ist die serverseitig aufgelöste E-Mail-Adresse des Erstellers.
Die Total-Adresse dient nur zum Abgleich mit dem Original. Es gibt keinen
CC, BCC, externen Versandmodus oder Nachversand. Die lokale Testinstanz mit
deaktiviertem Mailversand erlaubt nur die Vorschau. Die Übergabe an den
MailService ist kein Zustellnachweis. Ein Test legt keine Bestellung oder
Reservierung an und ändert weder die Option noch den Bestellablauf.

## Positionsansicht und Quellen (16.11.2026)

### Ansprechpartner

Der OptionReader lässt die KI den vollständigen Namen und vorhandene Kontaktdaten
aus der Anbieter-Signatur bzw. ursprünglichen Absenderzeile lesen. Wörtliche
Personen- und Lieferantenbelege werden gegen die Originalquelle geprüft und in
`op_AnbieterKontaktJson` gespeichert (gemeinsames Installationsschema). Interne
Weiterleiter und CC-Empfänger werden nicht übernommen. Automatische Postfächer
ersetzen keinen ausdrücklich genannten persönlichen Ansprechpartner.

Beim Bestellen wird im gewählten Lieferantenkonto nach der exakten Mailadresse
gesucht, anschließend nach dem eindeutigen vollständigen Namen. Bei abweichender
Mailadresse wird die Namensübereinstimmung ausdrücklich zur Prüfung angezeigt;
gespeicherte Kontaktdaten werden dadurch nicht verändert.
Mehrdeutige Treffer bleiben zur Auswahl offen; ein Standardkontakt nach Ranking
ersetzt keine fehlende Quellenzuordnung. Der Benutzer kann auswählen oder leeren.
Unbekannte Personen öffnen einen vorausgefüllten `ContactCreateDialog` ohne Scanner,
mit bestehender ERP-Vorprüfung, Dublettenprüfung und Idempotenz. Erst die bestätigte
Anlage speichert einen echten Kontakt. Nach Anlage/Übernahme wird er ausgewählt
und sein Name in den Bestellwarenkorb und den bestehenden Bestellablauf übernommen.
Die Kontakt-IDs werden serverseitig gegen das gewählte Lieferantenkonto geprüft.
Für reine Lieferantenkontakte gilt zusätzlich die Einkaufs-Pilotfreigabe.

### Materialregeln und Bestandsabgleich

`ex Sabic` ergibt aufgrund der ausdrücklich freigegebenen Geschäftsregel NT;
`ex Feluy` oder andere ex-Angaben tun dies nicht. Reader und App verwenden denselben
Materialprüfer. Der Reader dokumentiert diese Regel als `business-rule-ex-sabic`.
Der gesicherte rückwirkende Abgleich erfolgt über
`OptionReader/scripts/rebuild-material-facts.js`; vor Übernahme müssen Reader und
Matcher die aktuelle Version nachweisen. Manuelle Zuordnungen und Originaldaten
bleiben erhalten, technische Widersprüche werden gekennzeichnet.

### Darstellung

Jede Position öffnet eine eigene Ansicht unter `/options/:id/positions/:positionId`.
Die Liste verwendet BMS-Kategorien, insbesondere PPCP als PP Copo, und ergänzt den
vorliegenden MFI einmal mit Leerzeichen im Titel. Ein einzelner widerspruchsfreier
Artikelkandidat erscheint klein darunter; bei null oder mehreren fehlt die Zeile.
Die Messmethode erscheint nur bei vorhandenem Quellenwert.

Löschen verlangt einen Bestätigungsdialog und `confirmed:true` beim positionsbezogenen
DELETE. `opp_GeloeschtAm` und `opp_GeloeschtVon` entfernen nur die betreffende Position
aus Anzeige, Bestellauswahl und Hintergrundabgleich. Originalbelege und Referenzen
bestehender Bestellungen bleiben gespeichert. Fokuswechsel am selben Geschäftstag
setzt die Ansicht oder einen geöffneten Bestelldialog nicht mehr zurück.

Das gemeinsame [Installationsschema](../apps/backend/sql/install_BMSApp.sql) enthält
Bildablage, Kontaktvorschläge und logisches Löschen einzelner Positionen. Die Pilot-
und Mandantenprüfungen gelten unverändert. Quellen werden nur bei Bedarf geladen.

Für die PDF-Ansicht nach dem Pull `npm ci` und `npm run build` im Hauptverzeichnis
ausführen. Der Build kopiert die PDF.js-Schriften, Zeichentabellen und WASM-Dateien
in die statischen Assets. Die Ansicht benötigt keinen nativen PDF-Browser-Plugin.
Die Original-PDFs bleiben unverändert gespeichert. Die Gegenoption verwendet
eine eigene Kopie des Originalformulars, unabhängig von der Anzeige und der
internen Bestellanlage.

Im OptionReader prüft `node scripts/backfill-mail-images.js`
die Originalmails der aktuell gültigen Optionen im konfigurierten Mailarchiv.
`--apply` übernimmt die gefundenen referenzierten Grafiken nach Sicherung und
Quellvergleich. Es werden keine neuen Angebote angelegt, keine KI-Neuauswertung
ausgelöst und keine Mails verschoben oder versendet. Berichte und Sicherungen liegen
im ignorierten `outputs/mail-images-...`-Ordner des Readers.

Optionen sind eingehende Lieferantenangebote. Die App liest sie aus der zentralen
DB04-Datenbank `BMS`, Schema `BMSApp`. `tblOptionen` enthält den Angebotskopf,
`tblOptionenPositionen` die angebotenen Materialien oder Chargen. Eine Option
kann mehrere Positionen haben. Alle Spalten tragen `op_` beziehungsweise `opp_`.

## Gemeinsamer Lieferantenbestand (29.10.2026)

Freigegebene Optionen gelten mandantenübergreifend. `op_MandantID` dokumentiert
den Zielmandanten und den Kontext bestehender Artikelabgleiche; es begrenzt
die Sichtbarkeit von Optionen nicht. Optionsübersicht, Details und die
Optionszeilen der VL lesen den gemeinsamen Bestand. Lagerbestände behalten
ihre bisherigen Mandantengrenzen. Die bestehende Pilotfreigabe bleibt bestehen.

Die Restmenge berücksichtigt gespeicherte Bestellungen aller produktiven
Mandanten einschließlich ihrer Entwürfe. Bestellungen des Testmandanten werden
bei der Restmenge und beim Speichern oder Abschließen einer Bestellung ignoriert.

In der Lieferantenansicht steht ein zunächst geschlossenes Accordion „Optionen“
über „Bestellungen“. `/customers/:id/options` prüft die Sichtbarkeit des geöffneten
Firmenkontos und ermittelt dessen Lieferantenfamilie aus Namen bzw. Domain.
Bekannte Namensvarianten (etwa Total und Total Petrochemicals) erhalten dieselbe
Kennung. Hanwha TotalEnergies und Total-Chem bleiben getrennte Anbieter.
Für weitere Anbieter können vorhandene geprüfte Kontoverbindungen helfen.
Die Herkunftsmandanten der passenden Angebote spielen beim Abruf keine Rolle.

Die Liste lädt beim Aufklappen und zeigt gültige Materialpositionen mit Menge,
Preis und Ablaufdatum. Ein Klick öffnet die Option an der jeweiligen Position;
der Zurück-Pfeil stellt Accordion und Scrollposition wieder her und lädt neu.
Das Entfernen einer gemeinsamen Option wirkt für alle Mandanten. Artikelzuordnung,
Neuberechnung und Zugriff auf Einkaufsbelege bleiben an den jeweiligen
BMS-Datenbankkontext gebunden; fremde Optionsherkunft schaltet diese UI aus.

OptionReader verwendet denselben Lieferantenkennungsvertrag. Interne Weiterleiter
werden nicht als Ersatzlieferant gespeichert; ein unklarer Anbieter bleibt
„Unbekannter Lieferant“ mit Prüfhinweis. Widersprüche zwischen bekanntem Anbieter
und Antwortadresse gehen zur Prüfung. Dokumentempfänger und Postfach bestimmen
die Sichtbarkeit nicht. Inhaltsduplikate werden beim Speichern auch über
Herkunftsmandanten hinweg erkannt. Bereits importierte Datensätze werden durch
dieses Codeupdate nicht rückwirkend geändert oder erneut eingelesen.

## Freigabe eingehender Optionen

Neue Optionen sind bis zur Freigabe ausschließlich in „Zu prüfen“ sichtbar.
PBO, KMU, TBR, AKI, MFR und NSC können Originalbelege öffnen und die Option
bearbeiten. Beim Wechsel des Mandanten sind alle Artikel neu zu bestätigen.
Pro Position ist die Artikelbestätigung erforderlich. Nur Korrekturen an
den gelieferten Angaben oder dem Zielmandanten benötigen eine Begründung.
„Freigeben“ bestätigt alle Positionen zusammen. Die bisherigen Gültigkeits- und Mengenregeln gelten anschließend weiter.

Vor Inbetriebnahme das Upgrade `apps/backend/sql/upgrades/option-review.sql`
mit Windows-Anmeldung ausführen. Bestehende Freigaben bleiben unverändert.
Der Reader setzt für neue Einträge `pending/review` und stellt die Eingangsmails an PBO, KMU und TBR in die gemeinsame Warteschlange. Die BMS-App
versendet über den bestehenden Maildienst. Die lokale Testinstanz versendet
keine Optionsmails. Der Verteiler wird aus `BMS_MANDANT_MAIL_DISTRIBUTORS`
ermittelt. Fehlende Verteiler vor Nutzung weiterer Mandanten ergänzen.

Die App speichert Freigabe, Artikelbestätigungen, Änderungsprotokoll und
Verteilerauftrag in einer Transaktion. `BMSApp.tblOptionenAenderungen` hält die
Feldwerte vorher und nachher sowie alle Artikelbestätigungen fest.
`BMSApp.tblOptionenMailOutbox` speichert pro Option und Empfänger einen
Auftrag. Bei Fehlern folgen nach fünf Minuten weitere Versuche bis zur
konfigurierten Grenze. „Gesendet“ bezeichnet die Annahme durch den Transport.

## Datenvertrag des OptionReaders

- `op_MandantID` bestimmt den Zielmandanten. `op_EingangsMandantID` erhält die ursprüngliche Zuordnung. Für Altbestand gilt der bisherige Mandant.
- `op_QuelleSchluessel` und der Inhaltsfingerabdruck dienen der Wiederholungssicherung.
- Lieferant, Originaleingang und mindestens eine Position gehören zum Angebot.
- Eine ausdrücklich genannte Lieferantenfrist bleibt erhalten; sonst gelten drei
  Arbeitstage ab ursprünglichem Eingang nach den Reader-Regeln.
- Mengen-/Messwerte benötigen Quellenbelege. Fehlende Werte bleiben unbekannt.
  Die freigegebene Regel für EUR-Preise ab 100 ohne Preisbezug ist im Reader umgesetzt.
- Lieferantenbezeichnung und interne Artikelzuordnung bleiben getrennt.
- Rohdaten und Originalbelege bleiben nachvollziehbar erhalten.

## Pilot

`apps/backend/src/pilot-features.js` gibt Bestellungen, Optionen und Forecast
für die vier Geschäftsführer und die drei geprüften FX-Identitäten AKI, MFR
und NSC frei. Menü und direkte API-Aufrufe verwenden dieselbe Regel.
Für die Geschäftsführer schließt die gemeinsame Optionsansicht Daten mit
Herkunftsmandant `TES` aus.

Die [Schema-Installation](INSTALLATION.md) legt keine Demo-Angebote an und
übernimmt keine standortspezifischen Kontenzuordnungen. Historische Test-Seeds
sind in der Git-Historie verfügbar.

Forecast ist ein geschützter Platzhalter ohne eigenes Datenschema.
## Kundenangebote aus der VL

Die Käuferkarte verwendet den Artikelindex des Herkunftsmandanten. Fremde
VL-Positionen sind bei vorhandenen Kundenrechten lesbar. Nach der BMSApp-
Basisinstallation ergänzt `apps/backend/sql/upgrades/stock-offers.sql` die Spalte
`StockPositionKey` in der gemeinsamen Versandwarteschlange. `OfferJson`
enthält `stockOrderPosition` und `stockStorageId` für den externen
BMS-Ausgabeprozess. Die Übergabe aus der VL ist standardmäßig aktiv.
Mit `BMS_STOCK_OFFER_MAIL_ENABLED=false` lässt sie sich abschalten.

## Kundenangebote aus einer Option

Die Kundenkarten in Optionsdetails und VL-Artikeldetails zeigen allen Benutzern
mit Zugriff auf die jeweilige Ansicht die Käufer des Artikels mandantenübergreifend an.
Die Suche verwendet den Index des zugeordneten Artikels und gleicht weitere
Mandanten über den Artikelnamen ab. Für ein Angebot sind nur Kunden im aktiven
Mandanten auswählbar, für die der Benutzer die passende Kundenberechtigung hat.
Bei sichtbaren Käufern außerhalb dieser Berechtigung ist die Checkbox deaktiviert.

Im Angebotsdialog ist CFR anhand des Kürzels vorausgewählt. Der angezeigte
Text stammt aus den BMS-Lieferbedingungen. Bei FCA ist der benannte Abholort
Pflicht. Die Menge startet mit 24.750 kg und die bekannte Restmenge begrenzt
die Eingabe. Der Versand verwendet serverseitig geprüfte Daten.

### Interner Testversand

Der Testversand ist standardmäßig aktiv und verwendet „Senden als“ für den
Außendienst im MailService. `BMS_OPTION_OFFER_MAIL_ENABLED=false` schaltet den
Versand und die Übergabe neuer Angebote aus Optionen und VL ab. Pro ausgewähltem Kunden
legt die App ein reguläres Angebot mit einer Position und Status 1 in
`BMSApp.tbl_Temp_Angebot` an. `OptionOfferMailOutbox.TempOfferId` verweist
auf `tag_id`. Optionsposition beziehungsweise VL-Position und Kundennummer
bleiben in der Warteschlange nachvollziehbar.

Der externe BMS-Prozess verarbeitet dasselbe [Angebotsschema](ANGEBOTE.md)
wie bei manuell erstellten App-Angeboten. Er schreibt Angebotsnummer, PDF-Bytes
und Status 2 in den Angebotskopf. Der Mail-Worker verwendet die PDF erst ab
Status 2. Die unveränderlichen Zusatzdaten in `OptionOfferDocument.OfferJson`
enthalten unter anderem `nonBinding=true` für die freibleibende Vorlage.
Die separate Angebots-XML ist ein UBL-2.3-Dokument vom Typ `Quotation`.
Das [offizielle UBL-Schema](https://docs.oasis-open.org/ubl/os-UBL-2.3/xsd/maindoc/UBL-Quotation-2.3.xsd)
gilt für Angebote aus der App, aus Optionen und aus der VL. Verkäuferdaten
kommen aus dem Mandantenstamm, Käuferdaten und Positionen aus dem gespeicherten
Angebot. Lieferanschriften werden als Adresszeilen übernommen, FCA-Abholorte
stehen bei den Lieferbedingungen. Einzelpreise enthalten Menge und Einheit der
Preisbasis. Steuerbeträge werden bei bekannten Steuerdaten ausgegeben. Interne
Notizen, EK, Reservierungen, Lagerbestände und interne Prüfzeugnisanweisungen
gehören nicht in die Kunden-XML. Das [frühere Schema](option-offer-v1.xsd) gilt
für bereits erzeugte XML-Dateien im alten Format.

Die App verwendet den freibleibenden Standardtext mit Anrede,
Angebotsreferenz und Grußformel in der Kontaktsprache.

Die App ergänzt die separate Angebots-XML sowie zwei `mailto:`-Links für
„Angebot annehmen“ und „Angebot nicht interessant“. Die Testmail mit ERP-PDF und XML geht
ausschließlich an den Angebotsersteller.
Die stabil aus `messageKey` abgeleitete `ClientMessageId` hält Wiederholungen
derselben Anfrage zusammen. Der bestätigte Status `Sent` oder `2` markiert die interne
Zustellung in der Warteschlange. In der Kundenhistorie entsteht kein Eintrag.
Unbestätigte Versandfälle ohne MailService-ID bleiben zur Klärung gesperrt.
