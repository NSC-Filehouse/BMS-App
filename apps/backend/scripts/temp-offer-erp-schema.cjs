// Native columns from dbo.tblAngebot / dbo.tblAng_Position. App values that
// already have a source column are projected so existing drafts stay readable.
const H = 'tbl_Temp_Angebot';
const P = 'tbl_Temp_Ang_Position';
const collation = 'Latin1_General_CI_AS';
const issueDate = 'COALESCE([tag_offer_date], CONVERT(date, [tag_created_at]))';
const offerNumber = "COALESCE(NULLIF(LTRIM(RTRIM([BMS_Angebotsnummer])), N''), NULLIF(LTRIM(RTRIM([tag_bms_offer_number])), N''))";

const header = {
  an_Angebotsnummer: ['nvarchar(17)', `CASE WHEN LEN(${offerNumber}) <= 17 THEN ${offerNumber} END`],
  an_SprachID: ['nvarchar(2)', '[tag_language]'],
  an_Angebotsdatum: ['datetime2(7)', issueDate],
  an_Auftragsnummer: ['nvarchar(17)'],
  an_KdNR: ['nvarchar(10)', '[tag_customer_id]'],
  an_Abteilung: ['nvarchar(50)', '[tag_department]'],
  an_Kontaktperson: ['nvarchar(50)', '[tag_contact]'],
  an_KundenRef: ['nvarchar(50)', '[tag_customer_reference]'],
  an_AdresseAN: ['nvarchar(max)', "CONCAT_WS(NCHAR(13)+NCHAR(10), NULLIF([tag_customer_name], N''), NULLIF(REPLACE(REPLACE([tag_customer_address], NCHAR(13)+NCHAR(10), NCHAR(10)), NCHAR(10), NCHAR(13)+NCHAR(10)), N''))"],
  an_Angebotstitel: ['nvarchar(100)', '[tag_title]'],
  an_Anfrage_vom: ['datetime2(7)', '[tag_inquiry_date]'],
  an_Anfrage_per: ['nvarchar(15)', '[tag_inquiry_via]'],
  an_ErsteZeile: ['nvarchar(max)', '[tag_intro]'],
  an_Nettosumme_DM: ['float'],
  an_Nettosumme_EU: ['float', '[tag_net_amount]'],
  an_Rabattprozent: ['float', '[tag_discount_percent] / 100.0'],
  an_Rabattbetrag_DM: ['float'],
  an_Rabattbetrag_EU: ['float', '[tag_discount_amount]'],
  an_SumUndRabatt_DM: ['float'],
  an_SumUndRabatt_EU: ['float', '[tag_subtotal]'],
  an_MWStSatz: ['float', '[tag_vat_percent] / 100.0'],
  an_MWStBetrag_DM: ['float'],
  an_MWStBetrag_EU: ['float', '[tag_vat_amount]'],
  an_Bruttosumme_DM: ['float'],
  an_Bruttosumme_EU: ['float', '[tag_total_amount]'],
  an_Schlusstext: ['nvarchar(max)', '[tag_closing_text]'],
  an_BasisValuta: ['nvarchar(3)', "ISNULL([tag_currency], N'EUR')"],
  an_Devisenkurs: ['float', "CASE WHEN ISNULL([tag_currency], N'EUR') = N'EUR' THEN 1 END"],
  an_AngebNrOfficial: ['nvarchar(17)'],
  an_SummeJaNein: ['bit', 'ISNULL([tag_print_totals], 0)'],
  an_ZahlText: ['int', '[tag_payment_id]'],
  an_Lieferbedingung: ['nvarchar(250)', '[tag_delivery_terms]'],
  an_KostenVoranschlag: ['bit', null, '0'],
  an_Bemerkung: ['nvarchar(max)', '[tag_internal_note]'],
  an_MwSt_ID: ['int'],
  an_Verpackung: ['nvarchar(100)', '[tag_packaging]'],
  an_AnlagenAnz: ['smallint', null, '0', true],
  an_Aussendienst: ['nvarchar(3)', 'COALESCE([tag_sales_rep], CASE WHEN LEN([tag_created_by]) <= 3 THEN [tag_created_by] END)'],
  zz_rowver: ['timestamp', null, null, false],
  tag_sales_rep: ['nvarchar(3)'],
  tag_version: ['binary(8)', '[zz_rowver]'],
};

const position = {
  anP_AngebotsNr: ['nvarchar(17)'],
  anP_PosNR: ['int', '[tagp_line_no]'],
  anP_PosNRold: ['int'],
  anP_Artikelindex: ['nvarchar(50)', '[tagp_article_index]'],
  anP_ArtPos: ['smallint'],
  anP_Artikel: ['nvarchar(75)', '[tagp_article]'],
  anP_Anzahl: ['float', '[tagp_quantity]'],
  anP_Einheit: ['nvarchar(50)', '[tagp_unit]'],
  anP_Valuta: ['nvarchar(3)'],
  anP_BetragText: ['nvarchar(50)'],
  anP_VK_DM: ['float'],
  // BMS stores the price per 1,000 units, including non-kg units.
  anP_VK_EU: ['float', '[tagp_price] * 1000 / NULLIF([tagp_price_basis], 0)'],
  anP_VK_Gesamt_DM: ['float'],
  anP_VK_Gesamt_EU: ['float', 'COALESCE([tagp_total], ROUND([tagp_quantity] * [tagp_price] / NULLIF([tagp_price_basis], 0), 2))'],
  anP_Mitarbeiter: ['nvarchar(35)'],
  anP_Zusatztext: ['nvarchar(max)', '[tagp_description]'],
  anP_vonDatum: ['datetime2(7)'],
  anP_bisDatum: ['datetime2(7)'],
  anP_Lieferdatum: ['datetime2(7)', '[tagp_delivery_date]'],
  anP_Muster: ['bit', 'ISNULL([tagp_sample], 0)'],
  anP_Auftrag: ['bit', null, '0'],
  anP_abgelehnt: ['bit', 'ISNULL([tagp_rejected], 0)'],
  zz_rowver: ['timestamp', null, null, false],
  zz_ID: ['int'],
};

const metadata = {
  int: [4, 10, 0],
  smallint: [2, 5, 0],
  bit: [1, 1, 0],
  float: [8, 53, 0],
  datetime2: [8, 27, 7],
  timestamp: [8, 0, 0],
  binary: [8, 0, 0],
};
const requiredExpressions = new Set(['an_SummeJaNein', 'anP_Artikelindex', 'anP_Muster', 'anP_abgelehnt']);

const columns = Object.entries({ [H]: header, [P]: position }).flatMap(([tableName, definitions]) =>
  Object.entries(definitions).map(([name, [type, source, defaultValue, nullable = !defaultValue]]) => {
    const typeName = type.split('(')[0];
    const isText = typeName === 'nvarchar';
    const [maxLength, precision, scale] = isText
      ? [type.endsWith('(max)') ? -1 : Number(type.match(/\d+/)[0]) * 2, 0, 0]
      : metadata[typeName];
    const collate = isText ? ` COLLATE ${collation}` : '';
    const required = requiredExpressions.has(name);
    const definition = source ? `AS (CONVERT(${type}, ${source})${collate})${required ? ' PERSISTED NOT NULL' : ''}`
      : `${type}${collate} ${nullable ? 'NULL' : 'NOT NULL'}${defaultValue ? ` CONSTRAINT [DF_${tableName}_${name}] DEFAULT (${defaultValue})` : ''}`;
    return {
      tableName, name, definition,
      manifest: {
        table: tableName, column: name, type: typeName, length: maxLength, precision, scale,
        nullable: source ? !required : nullable,
        identity: false, computed: Boolean(source), collation: isText ? collation : null,
      },
    };
  }),
);

function installColumns() {
  const physical = columns.filter(({ manifest }) => !manifest.computed);
  const computed = columns.filter(({ manifest }) => manifest.computed);
  const statements = [...physical, ...computed].map(({ tableName, name, definition }) =>
    ` IF COL_LENGTH(N'BMSApp.${tableName}', N'${name}') IS NULL\n  EXEC(N'ALTER TABLE [BMSApp].[${tableName}] ADD [${name}] ${definition.replaceAll("'", "''")};');`,
  );
  return `
 -- ERP offer columns. Preserve the existing offer concurrency token.
 IF COL_LENGTH(N'BMSApp.${H}', N'zz_rowver') IS NULL
  EXEC sys.sp_rename N'BMSApp.${H}.tag_version', N'zz_rowver', N'COLUMN';
${statements.join('\n')}
`;
}

module.exports = { columns, installColumns };
