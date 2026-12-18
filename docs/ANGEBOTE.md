# Angebote in der App

Mitarbeiter von Frupack Deutschland und ML Polymer können im eigenen Hauptmandanten
Angebote bearbeiten und in Kundenaufträge übernehmen. Bei fehlendem Bestand führt
die App zur [verknüpften Bestellung](BESTELLUNGEN.md#kundenauftrag-mit-vorgelagerter-beschaffung).
Die Geschäftsführer können alle App-Angebote im aktiven regulären Mandanten sehen
und im Rahmen des jeweiligen Status bearbeiten. Persönliche Freigaben bleiben erhalten.
Die lesende Anzeige von BMS-Angeboten beim Kunden folgt dem Kundenzugriff.

## Bedienung wie beim Auftrag

Im Burgermenü steht Angebote vor Aufträge. Die Liste verwendet wie die
Auftragsliste eine Suche, Statusschaltflächen, Zeitraum-Radiobuttons,
Seitennavigation und das Plus. Beim Kunden startet der eingerahmte Button NEU.

Der Editor folgt dem Auftragsformular: Kunden-Autocomplete, Kundenname,
Adresse, Ansprechpartner, Kundenreferenz, Incoterm, Verpackungsart,
Liefer-/Abholadresse, aktuelle Zahlungsbedingung und optionale abweichende
Zahlungsbedingung. Danach folgen interne Bemerkungen und Positionen in einem
Formularfluss. Verpackung und Zahlungsbedingungen stammen aus denselben
BMS-Stammdaten wie beim Auftrag. Der doppelte Zahlungstext als Freitextfeld
entfällt. Der Kontakt wird mit Top 1, ersatzweise Top 2, dann Top 3 vorbelegt.
Unbewertete Kontakte werden nicht automatisch ausgewählt: Bitte wählen.

Der Unterschied zur Auftragserfassung ist die Quelle: Die Artikelauswahl liest
alle aktiven Artikel aus dbo.tblArt_Artikel, unabhängig von VL und Bestand.
In der Oberfläche heißt sie einfach Artikel. Suchfeld und Seitennavigation
bleiben außerhalb des scrollbaren Ergebnisbereichs stehen. Suchergebnisse
werden mit resolveProductGroup wie in der gruppierten VL nach Stammbuchartikel
zusammengefasst. Lieferantenbezeichnung, frühere Bezeichnung, Produktnummer und
Handelsname werden ebenfalls durchsucht. Produktcodes wie ML1803, ML 1803
und ML-1803 werden unabhängig von diesen Trennzeichen gefunden. ML1803 liefert
in den geprüften Mandanten beide aktiven Artikel 01298 und 01299; der inaktive
Artikel 05787 bleibt ausgeschlossen. Allgemeine Artikelgruppen ersetzen keine
konkreten Artikeltreffer.

Das Plus im Positionsbereich öffnet die Artikelauswahl und anschließend den
Hinzufügen-Dialog mit Menge, Verkaufspreis, Liefer-/Valutadatum, EP und
WPZ-Anweisung. Positionen sind wie beim Auftrag aufklappbar. Der Artikelname
lässt sich mit dem Stiftsymbol bearbeiten; der Papierkorb steht unten rechts.
Das Löschen der letzten gespeicherten Position bestätigt die Löschung des
Angebots mitsamt seiner eigenen unveränderten Reservierungen.

Kopieren fragt nach dem Zielkunden. Artikel, Mengen, Preise, Liefertermine und
WPZ-Anweisungen bleiben erhalten. Kundenbezogene Kontakte, Referenz,
Adressen und Zahlungsbedingungen werden für den Zielkunden neu gesetzt.
Reservierungen, Angebotsnummer und technische Positions-IDs werden nicht kopiert.
Jede Preisstaffel bleibt eine eigene Position. Angebote werden nicht automatisch
zu Aufträgen. Entwürfe werden pro Benutzer, Mandant und Vorgang in der
Browsersitzung wiederherstellbar gehalten; Versionskonflikte verhindern
unbemerktes Überschreiben.

## Datenmodell für die BMS-Übergabe

Bei neuen Angeboten und Kopien speichert die App die Kundenfrist im Angebotskopf.
Frupack erhält 5 Werktage, MLPolymer, Westpoly, Nordpoly und CHG erhalten 10 Werktage.
Für MLPlastics speichert die App ein festes Datum 30 Kalendertage nach dem Angebotsdatum.
Das gilt auch für Angebote aus Optionen und VL. In Mandanten mit eingerichtetem
MAJA-Angebotsversand lässt sich die Frist im Dropdown oder über das Kalendersymbol ändern.
Im Testmandanten TES ist die Auswahl auch bei ausgeschaltetem API-Versand sichtbar.
Im Dialog „Angebot vorbereiten“ steht sie je Kunde zwischen Kundenname und Ansprechpartner.
Werktage werden als `gueltigkeit.werktage` übergeben und als Anzahl gedruckt.
Ein Festdatum wird als `gueltigkeit.bis` übergeben und als einschließliches Enddatum
gedruckt. MAJA liefert den übersetzten Satz und das Enddatum für den XML-Anhang.
Die Angebotsmail verwendet den von MAJA bestätigten Gültigkeitssatz. Beim bisherigen
Versandweg wird der Satz aus der am Angebotskopf gespeicherten Kundenfrist gebildet.
Ein gespeichertes Angebot ohne Kundenfrist wird ohne Gültigkeitsblock übergeben.
Die Migration für bestehende Installationen ist [offer-duration.sql](../apps/backend/sql/upgrades/offer-duration.sql).

`BMSApp.tbl_Temp_Angebot` enthält alle 39 Felder von `dbo.tblAngebot`.
`BMSApp.tbl_Temp_Ang_Position` enthält alle 24 Felder von `dbo.tblAng_Position`.
Die BMS-Spalten verwenden dieselben SQL-Typen, Längen und Kollationen.
Angebotsnummer und ERP-Positions-ID können bis zur BMS-Anlage leer sein.
Die App verwendet weiterhin ihre eigenen Schlüssel und Dezimalwerte. Die
BMS-Spalten zeigen die entsprechenden Werte in den ERP-Formaten, darunter
`datetime2(7)` für Datumsfelder und `float` für Mengen und Beträge.

| Herkunft | Belegung |
|---|---|
| Kunde und Ansprechpartner | Mandant und Kundennummer, Name und Anschrift, Ansprechpartner-PK `kdA_lfdNR` in `tag_contact_id`, Kontaktname in `an_Kontaktperson` und Abteilung aus `kdA_Abt`. Beim Kopieren werden die Kundenwerte für den Zielkunden neu aufgelöst. |
| Zahlungsbedingung, Lieferbedingung, Verpackung | `tag_payment_id` enthält die fachliche Zahltext-ID `zaS_ID`. `tag_delivery_terms_id` enthält `lib_ID`, `tag_packaging_id` enthält `spT_ID`. BMS speichert Zahltext als `int` sowie Lieferbedingung und Verpackung als Text. Im Options- und VL-Dialog wird eine erkannte Verpackungsart vorbelegt. Bei fehlender eindeutiger Zuordnung steht die Auswahl aus den Stammdaten bereit. |
| Liefer- oder Abholadresse | Bei einer ausgewählten Kunden-Lieferadresse enthält `tag_delivery_address_id` den PK `kdL_ID`. Bei FCA wird der eingegebene Ladeort mit leerer ID gespeichert. Der Sammeldialog für Optionen und VL erfasst bei sonstigen Incoterms keine separate Lieferadresse. |
| Angebotskopf | Angebotsdatum, Sprache, Vertriebskennzeichen, Kundenreferenz, interne Bemerkung, EUR und Nettosummen stehen beim Speichern oder Freigeben zur Verfügung. Positionen werden auf Cent gerundet. Handelsrabatt ist im aktuellen App-Formular null Prozent. Der Ausdruck der Gesamtsumme ist ohne explizite Vorgabe ausgeschaltet. |
| Angebotsposition | Positionsnummer, Artikelnummer, Artikelname, Menge, Einheit, Preis und Positionssumme kommen aus der Position. BMS verwendet den Verkaufspreis je 1.000 Einheiten, auch bei Stück und Litern. Lieferdatum und bekannter Zusatztext, etwa die Charge aus einem Optionsangebot, stehen ebenfalls zur Verfügung. Muster, Auftrag und Ablehnung beginnen mit dem Wert false. |
| App-Zusatzdaten | Einkaufspreis, Preisbasis, Valutadatum, WPZ, Gültigkeit, Lieferadresse und Reservierungs- oder Herkunftsschlüssel bleiben in den App-Spalten verfügbar. Das ERP-Feld `anP_Valuta` ist ein kurzer Text. |
| BMS-Rückgabe und Steuer | BMS vergibt Angebotsnummer und Positions-ID. Auftragsnummer und offizielle Angebotsnummer hängen vom ERP-Vorgang ab. Umsatzsteuer-ID, Steuersatz, Steuerbetrag und Brutto hängen von der ERP-Steuerfindung ab. Die App hinterlegt dafür keinen pauschalen Steuersatz. |
| Optionale ERP-Felder | Titel, Einleitung, Schlusstext, Anfrage-Metadaten, Positionsart, Altpositionsnummer, Betragstext, Positionsmitarbeiter, Gültigkeitsbereich je Position und DM-Beträge haben im aktuellen Angebot keinen eigenen Eingabe- oder Ableitungsweg. Die Felder stehen für die spätere BMS-Verarbeitung bereit. |

Die Neuinstallation verwendet
[`install_BMSApp.sql`](../apps/backend/sql/install_BMSApp.sql).
Für bestehende Installationen enthält
[`temp-offer-erp-schema.sql`](../apps/backend/sql/upgrades/temp-offer-erp-schema.sql)
die Migration für die beiden Angebotstabellen. Weitere Informationen zur
Einrichtung stehen in [INSTALLATION.md](INSTALLATION.md).

Bei einem Angebot aus einer Option verweist `tagp_option_position_id` auf die
Quellposition, über die auch die interne Options-ID verfügbar ist. Die App
erhält den Verweis beim Bearbeiten derselben Position mit demselben Artikel.
Bei der Übernahme in einen Auftrag verknüpft die App Angebots- und
Auftragsposition in beide Richtungen. Über die Auftragsposition ist die
interne Auftrags-ID verfügbar. So können Positionen eines Angebots auch
verschiedenen Aufträgen zugeordnet werden.

## Reservierung und BMS-Übergabe

Ohne ausdrücklich aktivierte Reservierung beeinflussen Angebote keine
Verfügbarkeiten. Eine Reservierung benötigt BE-Position, Lager, passende Menge
in kg und Enddatum. Sie ist standardmäßig aus. Bestehende fremde Reservierungen
werden nicht überschrieben; die Zuordnung enthält die technische Rowversion.
Änderungen außerhalb des Angebots führen zum Konflikt. Speichern und
Reservieren erfolgen atomar unter demselben zentralen Verfügbarkeits-Lock wie
Auftragsübergaben. Offene Temp-Aufträge werden bei der Reservierung abgezogen.
Kopieren legt keine Reservierung an. Es entstehen keine Verkaufsereignisse,
Mails, Pushs oder Kreditlimit-Anfragen.

Bei aktiviertem API-Versand legt die Freigabe von manuellen, Options- und
VL-Angeboten den MAJA-Aufruf und den Mailauftrag in derselben App-Transaktion an.
Status 6 kennzeichnet laufende API-Angebote, Status 1 gehört zum bisherigen
externen Importer. Der neue Worker übernimmt ausschließlich neu eingereihte
API-Vorgänge aus `BMSApp.OfferErpSubmission`. Alte Status-1-Angebote bleiben
beim bisherigen Ablauf. Das gilt auch für neue Angebote aus Mandanten, die
noch beim bisherigen Importer sind. Status 0 bedeutet erstellt, 2 erledigt und
3 Nacharbeit.

Der Worker ruft `POST /api/v1/mandanten/{mandant}/angebote` mit einem dauerhaft
gespeicherten Request und Idempotency-Key auf. Die ERP-Nummer, bestätigten
Summen und Anlageantwort einschließlich Aktivitäts-ID werden gespeichert.
MAJA legt die Aktivität „Angebot nachfassen“ an. Anschließend ruft der Worker
das PDF mit `GET …/dokumente/angebot/{nummer}?modus=vorhanden` ab. Fehlt es,
prüft er den Dokumentstatus und holt es mit einem eigenen Wiederholungsschlüssel
über `POST …/angebote/{nummer}/dokument` nach. Das PDF wird unverändert in
`tag_offer_pdf` gespeichert und die App setzt Status 2. Bei einer
Unterbrechung führt „Fortsetzen“ denselben Vorgang mit denselben Schlüsseln
weiter. Ein bestätigter Validierungsfehler öffnet das Angebot zur Nacharbeit.

Im Mandanten **Test (TES)** erzeugt die App nach bestätigter BMS-Anlage ein
lokales, als Muster gekennzeichnetes PDF aus dem Temp-Angebot. Die Bestätigung
der BMS-Angebotsnummer bleibt Voraussetzung. Für ein bereits bestätigtes
Testangebot mit blockiertem PDF-Schritt kann dieser über „Fortsetzen“ erneut
gestartet werden.

Die API akzeptiert höchstens 99 Positionen. Die Reihenfolge und einzelne
Preisstaffeln bleiben erhalten. Die App rechnet den Verkaufspreis auf die
BMS-Preisbasis um. Verpackung und Incoterm werden als Text aus den Stammdaten
übergeben. Für den gewählten Incoterm verwendet der MAJA-Aufruf die Bezeichnung
aus `tblLieferbedingungen` in der Sprache des Kundenstamms. Die vorhandenen
Kontakt-, Verpackungs-, Lieferbedingungs- und Lieferadress-IDs bleiben im
Temp-Angebot. Der erfasste FCA-Ladeort und eine
abweichende Lieferadresse sind Bestandteil des Temp-Angebots. Der MAJA-Request
enthält dafür derzeit kein Feld.

Aktive Mitarbeiter von Frupack Deutschland (`FRU`, ID `3`) und ML Polymer (`POL`, ID `5`)
können in ihrem Hauptmandanten Angebote, Bestellungen und Optionen bearbeiten.
`BMS_DOCUMENT_MANDANTS` steuert den eigenständigen Belegzugriff.
Die Freigabe über `BMS_LINKED_PROCUREMENT_MANDANTS=FRU,POL` umfasst die benötigten
Belegrechte auch bei der früheren Einstellung `BMS_DOCUMENT_MANDANTS=FRU`.

Über die produktive MAJA-API senden Mitarbeiter beider Firmen im jeweiligen Hauptmandanten
an den ausgewählten Kundenkontakt und erhalten selbst eine Kopie im CC der Angebotsmail.
Die Voreinstellung ist `BMS_OFFER_CUSTOMER_MAIL_MANDANT_IDS=3,5`. Eine explizite Liste
kann den Versand weiter einschränken. `BMS_OFFER_CUSTOMER_MAIL_ENABLED=false` schaltet den
Kundenversand aus. In den übrigen Fällen erhält der Angebotsersteller die Vorschau.
Die zwei Antwortbuttons in der Kundenmail adressieren das Angebotspostfach des Mandanten und setzen den
absendenden AD im Antwortentwurf in CC. Der Mail-Worker prüft die Freigabe für
Kundenmails auch beim Versand. `BMS_OPTION_OFFER_MAIL_ENABLED=false` schaltet den
Mail-Worker ab.

## Kundenantworten

Für einen Ende-zu-Ende-Test im Mandanten **Test (TES)** ein eigenes Angebot neu freigeben oder aus der VL oder den Optionen versenden. Nach bestätigter BMS-Anlage erhält der Ersteller die interne Vorschau mit dem lokal erzeugten Muster-PDF. „Angebot annehmen“ und „Angebot nicht interessant“ öffnen eine Antwort an `angebot@frupack.de` mit dem Ersteller in CC und einer eindeutigen Testkennung im Betreff. Der Reader verarbeitet die Antwort im Testmandanten, wenn die Kennung zum bestätigten Versand passt und die Antwort vom Empfänger der Vorschau stammt. Angebotsnummer und Kennung im Betreff stehen lassen. Je ein frisches Angebot für Annahme und Absage verwenden. Die Zusatzmail an den AD lässt sich durch Entfernen des eigenen CC-Eintrags testen.

Der eigenständige [Angebotsreader](https://github.com/NSC-Filehouse/Angebotsreader) liest die Buchhaltungsordner alle fünf Minuten. Die Migration `apps/backend/sql/upgrades/offer-customer-replies.sql` gehört in die zentrale BMS-Datenbank. Sie legt die Antwort- und Benachrichtigungstabellen im Schema BMSApp an. Eigene Installationen können `BMS_OFFER_REPLY_ADDRESSES` in App und Reader setzen. Die Vorgabe enthält die zehn Angebotsadressen der Mandanten 2 bis 9, 15 und 16. `BMS_OFFER_APP_URL` steuert den Angebotslink in der AD-Mail.

Die Übersicht zeigt die Kundenentscheidung in der vorhandenen Statuszeile. Eine neue Antwort rückt das Angebot im gewählten Filter nach oben. Die Suche findet auch „Angebot angenommen“, „Gegenangebot erhalten“ und „Kunde hat kein Interesse“. Bei einem Gegenangebot stehen die ausgefüllten Konditionen unten im Detail. In der VL- und Optionskundenliste bleibt die Sanduhr bis zur Annahme oder bestätigten Auftragsübernahme stehen. Eine Absage ergibt ein rotes X. Der bestätigte Auftragsweg setzt für alle verknüpften Positionen einen Temp-Auftrag mit Status 2 und einen zugehörigen ERP-Auftragsindex im Mandanten voraus.

Jede wirksame Antwort erhält einen Push-Auftrag für den absendenden AD. Eine zusätzliche App-Mail wird eingereiht, wenn seine Adresse in den ursprünglichen An- und CC-Empfängern fehlt. Beide Zustellungen haben einen eigenen Verarbeitungsstand. Fehlende Push-Abos und Zustellfehler sind in `BMSApp.OfferReplyNotification.LastError` sichtbar.

### API-Versand einschalten

Für bestehende Installationen wird
[`offer-erp-submission.sql`](../apps/backend/sql/upgrades/offer-erp-submission.sql)
in der zentralen App-Datenbank ausgeführt. Die Neuinstallation enthält dieselbe
Warteschlange bereits. Danach werden `BMS_OFFER_API_BASE_ADDRESS`,
`BMS_OFFER_API_KEY`, `BMS_OFFER_API_ENVIRONMENT` und
`BMS_OFFER_API_MANDANTS` konfiguriert. Die Standardeinstellung `*` verwendet
die API in allen Mandanten, für die der Benutzer bereits Angebotsrechte in
der App hat. MAJA prüft weiterhin die Rechte des API-Schlüssels pro Mandant.
Für einen gezielten Test kann der Versand mit `BMS_OFFER_API_MANDANTS=TES`
auf den Testmandanten begrenzt werden. Bei Windows-Anmeldung
nutzt der Dienst `curl.exe` mit SSPI unter seiner eigenen Identität. In der
Betriebsart `produktiv` startet die App direkt mit der Anlage und prüft den
Umgebungsheader der Antwort. Im Testbetrieb sichert `/angebote/pruefung` die
erste Anlage ab. Vor dem Nachholen eines PDFs oder dem Rückbau im Testbetrieb
prüft die App bei Bedarf die konkrete Angebotsnummer.
Der PDF-Abruf beginnt nach der Anlage. Fehlt das PDF-Abrufrecht, bleiben
BMS-Angebot und Angebotsnummer erhalten und der Vorgang kann im
Dokumentenschritt fortgesetzt werden.
`BMS_OFFER_API_ENABLED=true` aktiviert den Angebotsversand. Ein bereits eingereihter Vorgang bleibt
an seine konfigurierte Adresse und Betriebsart gebunden.

### MAJA-Angebote zurückbauen

AKI und NSC können eigene Angebote mit bestätigter MAJA-Anlage im Angebotsdetail löschen.
Der Rückbau gilt auch für Angebote aus VL und Optionen. Die App hält weitere PDF- und
Mailversuche an und ruft `DELETE …/angebote/{nummer}` mit einem dauerhaft gespeicherten
Idempotency-Key auf. Nach MAJAs Bestätigung entfernt die App das Angebot und seinen
Versandvorgang. Bereits zugestellte Testmails bleiben im Postfach des Erstellers.
Bei einer Ablehnung zeigt das Angebotsdetail den Grund. Bei einem unklaren Ergebnis
setzt **Rückbau fortsetzen** denselben Vorgang fort.

Hat MAJA ein Angebot aus VL oder Option bereits bei der Anlage abgelehnt,
können AKI und NSC ihr eigenes Angebot lokal löschen, sofern noch keine Mail
übergeben wurde. Die Quellposition bleibt für einen neuen Versuch verfügbar.

Bestehende Installationen benötigen
[`offer-erp-rollback.sql`](../apps/backend/sql/upgrades/offer-erp-rollback.sql).
Die Neuinstallation enthält das Schema. In MAJA braucht der App-Zugang das Recht
`angebote_zurueckbauen` sowie im Produktivmodus den freigegebenen Schreibweg für den Mandanten.

## Prüfungen

Backend-/Frontend-Tests prüfen Preisberechnung, Kontakt-Rangfolge, Kundenwechsel,
Kopieren, Eigentümer-/Mandantentrennung, Versions- und Reservierungskonflikte.
OFFER_SQL_SMOKE=1 node scripts/smoke-temp-offers.js im Backend prüft echte
SQL-Abfragen und den Speichervorgang inklusive ML1803-Suche in einer am Ende
zurückgerollten Transaktion. Identity-Zähler können dabei weiterlaufen.
Der Windows-Strukturtest führt auch das Kürzungsskript nur im Rollback aus.
Beide Prüfungen starten keine Hintergrundworker. Lokale Tests belegen kein
Deployment und keine tatsächliche Übernahme durch den externen Importer.
