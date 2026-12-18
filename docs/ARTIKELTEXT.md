# Artikeltext je Position

In Angebot, Bestellung und Auftrag öffnet der unterstrichene Link **Artikeltext**
das mehrzeilige Feld. Die Position behält den Text beim Zuklappen. Geänderte
Positionen zeigen **Geändert**. **Original wiederherstellen** setzt genau diese
Position auf die gespeicherte Vorbelegung zurück.

## Vorbelegung

- Die App liest die Sprache des ausgewählten Ansprechpartners, ersatzweise die
  des Kunden bzw. Lieferanten. Fehlt die Sprache oder die Übersetzung, verwendet
  sie die deutsche Beschreibung. Die Sprache der Bedienoberfläche ist unabhängig davon.
- Angebote verwenden die Beschreibung. Beim Direktversand aus einer Option mit
  Charge bleibt der bisherige Chargentext die Vorbelegung.
- Bestellungen ergänzen die Warennummer und danach den Sondertext aus
  `agA_TextBestellung` inklusive seiner Markierungen. Für MLConnect und
  Filehouse entfällt die Warennummer.
- Bei Aufträgen mit BE-Bezug stammt der Text aus der Bestellposition. Die App
  entfernt alle Bereiche zwischen paarigen `##`. Bei einem offenen Block blendet
  sie den Rest aus und warnt. Solange die verknüpfte Bestellung noch keine
  ERP-Position hat, dient die gespeicherte App-Bestellposition als Quelle.
- Direkt gewählte Artikel im Auftrag verwenden Beschreibung und Warennummer.
  Bei Artikelgruppe 999 entfällt die Warennummer.
- Die Beschriftung der Warennummer steht in `tblSprachenTexte`, ID 67. Die
  Nummer stammt ausschließlich aus `agA_statNR`, ohne Kürzung oder Auffüllen.
  Bei fehlender Nummer bleibt die Beschriftung stehen.
- Manuelle Änderungen aus dem Angebot haben beim Erstellen des Auftrags Vorrang,
  auch bei einer absichtlich geleerten Position.

## ERP-Übergabe

Vor dem Einsatz die Migration [position-article-text.sql](../apps/backend/sql/upgrades/position-article-text.sql)
auf der zentralen App-Datenbank anwenden. Alle neuen Spalten sind nullable und
vom Typ `nvarchar(max)`. Bestehende Belege bleiben unverändert.

| App-Position im Schema BMSApp | Inhaltsfeld | ERP-Ziel | App-interne Vorbelegung |
|---|---|---|---|
| tbl_Temp_Ang_Position | tagp_description | anP_Zusatztext | tagp_description_original |
| tbl_Temp_Auf_Position | tap_Zusatztext | auP_Zusatztext | tap_Zusatztext_Original |
| tbl_Temp_Best_Position | tbp_Zusatztext | beP_Zusatztext | tbp_Zusatztext_Original |

Die Angebots-API erhält die Bezeichnung in `artikeltext` und den vollständigen
Positionsinhalt in `zusatztext`. Ein Leerstring ist verbindlich. Nur bei NULL
wird die API-Eigenschaft ausgelassen bzw. die Vorbelegung dem ERP überlassen.
Beim Freigeben erfolgt keine erneute Textbildung.
