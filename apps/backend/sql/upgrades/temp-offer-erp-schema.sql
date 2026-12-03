/* Apply in the central BMS database. Only the two temporary offer tables are changed. */
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'BMSApp.tbl_Temp_Angebot', N'U') IS NULL OR OBJECT_ID(N'BMSApp.tbl_Temp_Ang_Position', N'U') IS NULL
 THROW 51001, N'Select the central BMS database containing the BMSApp offer tables.', 1;

BEGIN TRY
 BEGIN TRANSACTION;

 -- ERP offer columns. Preserve the existing offer concurrency token.
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'zz_rowver') IS NULL
  EXEC sys.sp_rename N'BMSApp.tbl_Temp_Angebot.tag_version', N'zz_rowver', N'COLUMN';
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Auftragsnummer') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Auftragsnummer] nvarchar(17) COLLATE Latin1_General_CI_AS NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Nettosumme_DM') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Nettosumme_DM] float NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Rabattbetrag_DM') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Rabattbetrag_DM] float NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_SumUndRabatt_DM') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_SumUndRabatt_DM] float NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_MWStBetrag_DM') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_MWStBetrag_DM] float NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Bruttosumme_DM') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Bruttosumme_DM] float NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_AngebNrOfficial') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_AngebNrOfficial] nvarchar(17) COLLATE Latin1_General_CI_AS NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_KostenVoranschlag') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_KostenVoranschlag] bit NOT NULL CONSTRAINT [DF_tbl_Temp_Angebot_an_KostenVoranschlag] DEFAULT (0);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_MwSt_ID') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_MwSt_ID] int NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_AnlagenAnz') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_AnlagenAnz] smallint NULL CONSTRAINT [DF_tbl_Temp_Angebot_an_AnlagenAnz] DEFAULT (0);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'zz_rowver') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [zz_rowver] timestamp NOT NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'tag_sales_rep') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [tag_sales_rep] nvarchar(3) COLLATE Latin1_General_CI_AS NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_AngebotsNr') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_AngebotsNr] nvarchar(17) COLLATE Latin1_General_CI_AS NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_PosNRold') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_PosNRold] int NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_ArtPos') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_ArtPos] smallint NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Valuta') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Valuta] nvarchar(3) COLLATE Latin1_General_CI_AS NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_BetragText') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_BetragText] nvarchar(50) COLLATE Latin1_General_CI_AS NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_VK_DM') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_VK_DM] float NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_VK_Gesamt_DM') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_VK_Gesamt_DM] float NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Mitarbeiter') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Mitarbeiter] nvarchar(35) COLLATE Latin1_General_CI_AS NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_vonDatum') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_vonDatum] datetime2(7) NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_bisDatum') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_bisDatum] datetime2(7) NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Auftrag') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Auftrag] bit NOT NULL CONSTRAINT [DF_tbl_Temp_Ang_Position_anP_Auftrag] DEFAULT (0);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'zz_rowver') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [zz_rowver] timestamp NOT NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'zz_ID') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [zz_ID] int NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Angebotsnummer') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Angebotsnummer] AS (CONVERT(nvarchar(17), CASE WHEN LEN(COALESCE(NULLIF(LTRIM(RTRIM([BMS_Angebotsnummer])), N''''), NULLIF(LTRIM(RTRIM([tag_bms_offer_number])), N''''))) <= 17 THEN COALESCE(NULLIF(LTRIM(RTRIM([BMS_Angebotsnummer])), N''''), NULLIF(LTRIM(RTRIM([tag_bms_offer_number])), N'''')) END) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_SprachID') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_SprachID] AS (CONVERT(nvarchar(2), [tag_language]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Angebotsdatum') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Angebotsdatum] AS (CONVERT(datetime2(7), COALESCE([tag_offer_date], CONVERT(date, [tag_created_at]))));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_KdNR') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_KdNR] AS (CONVERT(nvarchar(10), [tag_customer_id]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Abteilung') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Abteilung] AS (CONVERT(nvarchar(50), [tag_department]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Kontaktperson') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Kontaktperson] AS (CONVERT(nvarchar(50), [tag_contact]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_KundenRef') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_KundenRef] AS (CONVERT(nvarchar(50), [tag_customer_reference]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_AdresseAN') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_AdresseAN] AS (CONVERT(nvarchar(max), CONCAT_WS(NCHAR(13)+NCHAR(10), NULLIF([tag_customer_name], N''''), NULLIF(REPLACE(REPLACE([tag_customer_address], NCHAR(13)+NCHAR(10), NCHAR(10)), NCHAR(10), NCHAR(13)+NCHAR(10)), N''''))) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Angebotstitel') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Angebotstitel] AS (CONVERT(nvarchar(100), [tag_title]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Anfrage_vom') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Anfrage_vom] AS (CONVERT(datetime2(7), [tag_inquiry_date]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Anfrage_per') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Anfrage_per] AS (CONVERT(nvarchar(15), [tag_inquiry_via]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_ErsteZeile') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_ErsteZeile] AS (CONVERT(nvarchar(max), [tag_intro]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Nettosumme_EU') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Nettosumme_EU] AS (CONVERT(float, [tag_net_amount]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Rabattprozent') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Rabattprozent] AS (CONVERT(float, [tag_discount_percent] / 100.0));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Rabattbetrag_EU') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Rabattbetrag_EU] AS (CONVERT(float, [tag_discount_amount]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_SumUndRabatt_EU') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_SumUndRabatt_EU] AS (CONVERT(float, [tag_subtotal]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_MWStSatz') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_MWStSatz] AS (CONVERT(float, [tag_vat_percent] / 100.0));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_MWStBetrag_EU') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_MWStBetrag_EU] AS (CONVERT(float, [tag_vat_amount]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Bruttosumme_EU') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Bruttosumme_EU] AS (CONVERT(float, [tag_total_amount]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Schlusstext') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Schlusstext] AS (CONVERT(nvarchar(max), [tag_closing_text]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_BasisValuta') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_BasisValuta] AS (CONVERT(nvarchar(3), ISNULL([tag_currency], N''EUR'')) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Devisenkurs') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Devisenkurs] AS (CONVERT(float, CASE WHEN ISNULL([tag_currency], N''EUR'') = N''EUR'' THEN 1 END));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_SummeJaNein') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_SummeJaNein] AS (CONVERT(bit, ISNULL([tag_print_totals], 0))) PERSISTED NOT NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_ZahlText') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_ZahlText] AS (CONVERT(int, [tag_payment_id]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Lieferbedingung') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Lieferbedingung] AS (CONVERT(nvarchar(250), [tag_delivery_terms]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Bemerkung') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Bemerkung] AS (CONVERT(nvarchar(max), [tag_internal_note]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Verpackung') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Verpackung] AS (CONVERT(nvarchar(100), [tag_packaging]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'an_Aussendienst') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [an_Aussendienst] AS (CONVERT(nvarchar(3), COALESCE([tag_sales_rep], CASE WHEN LEN([tag_created_by]) <= 3 THEN [tag_created_by] END)) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'tag_version') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [tag_version] AS (CONVERT(binary(8), [zz_rowver]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_PosNR') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_PosNR] AS (CONVERT(int, [tagp_line_no]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Artikelindex') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Artikelindex] AS (CONVERT(nvarchar(50), [tagp_article_index]) COLLATE Latin1_General_CI_AS) PERSISTED NOT NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Artikel') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Artikel] AS (CONVERT(nvarchar(75), [tagp_article]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Anzahl') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Anzahl] AS (CONVERT(float, [tagp_quantity]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Einheit') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Einheit] AS (CONVERT(nvarchar(50), [tagp_unit]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_VK_EU') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_VK_EU] AS (CONVERT(float, [tagp_price] * 1000 / NULLIF([tagp_price_basis], 0)));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_VK_Gesamt_EU') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_VK_Gesamt_EU] AS (CONVERT(float, COALESCE([tagp_total], ROUND([tagp_quantity] * [tagp_price] / NULLIF([tagp_price_basis], 0), 2))));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Zusatztext') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Zusatztext] AS (CONVERT(nvarchar(max), [tagp_description]) COLLATE Latin1_General_CI_AS);');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Lieferdatum') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Lieferdatum] AS (CONVERT(datetime2(7), [tagp_delivery_date]));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_Muster') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_Muster] AS (CONVERT(bit, ISNULL([tagp_sample], 0))) PERSISTED NOT NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position', N'anP_abgelehnt') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [anP_abgelehnt] AS (CONVERT(bit, ISNULL([tagp_rejected], 0))) PERSISTED NOT NULL;');

 DECLARE @expectedColumns nvarchar(max)=N'[
{"table":"tbl_Temp_Angebot","column":"an_Angebotsnummer","type":"nvarchar","length":34,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_SprachID","type":"nvarchar","length":4,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_Angebotsdatum","type":"datetime2","length":8,"precision":27,"scale":7,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Auftragsnummer","type":"nvarchar","length":34,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_KdNR","type":"nvarchar","length":20,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_Abteilung","type":"nvarchar","length":100,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_Kontaktperson","type":"nvarchar","length":100,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_KundenRef","type":"nvarchar","length":100,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_AdresseAN","type":"nvarchar","length":-1,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_Angebotstitel","type":"nvarchar","length":200,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_Anfrage_vom","type":"datetime2","length":8,"precision":27,"scale":7,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Anfrage_per","type":"nvarchar","length":30,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_ErsteZeile","type":"nvarchar","length":-1,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_Nettosumme_DM","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Nettosumme_EU","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Rabattprozent","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Rabattbetrag_DM","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Rabattbetrag_EU","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_SumUndRabatt_DM","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_SumUndRabatt_EU","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_MWStSatz","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_MWStBetrag_DM","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_MWStBetrag_EU","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Bruttosumme_DM","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Bruttosumme_EU","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Schlusstext","type":"nvarchar","length":-1,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_BasisValuta","type":"nvarchar","length":6,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_Devisenkurs","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_AngebNrOfficial","type":"nvarchar","length":34,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_SummeJaNein","type":"bit","length":1,"precision":1,"scale":0,"nullable":false,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_ZahlText","type":"int","length":4,"precision":10,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Lieferbedingung","type":"nvarchar","length":500,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_KostenVoranschlag","type":"bit","length":1,"precision":1,"scale":0,"nullable":false,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Bemerkung","type":"nvarchar","length":-1,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_MwSt_ID","type":"int","length":4,"precision":10,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Verpackung","type":"nvarchar","length":200,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"an_AnlagenAnz","type":"smallint","length":2,"precision":5,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Angebot","column":"an_Aussendienst","type":"nvarchar","length":6,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"zz_rowver","type":"timestamp","length":8,"precision":0,"scale":0,"nullable":false,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Angebot","column":"tag_sales_rep","type":"nvarchar","length":6,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Angebot","column":"tag_version","type":"binary","length":8,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_AngebotsNr","type":"nvarchar","length":34,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Ang_Position","column":"anP_PosNR","type":"int","length":4,"precision":10,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_PosNRold","type":"int","length":4,"precision":10,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_Artikelindex","type":"nvarchar","length":100,"precision":0,"scale":0,"nullable":false,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Ang_Position","column":"anP_ArtPos","type":"smallint","length":2,"precision":5,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_Artikel","type":"nvarchar","length":150,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Ang_Position","column":"anP_Anzahl","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_Einheit","type":"nvarchar","length":100,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Ang_Position","column":"anP_Valuta","type":"nvarchar","length":6,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Ang_Position","column":"anP_BetragText","type":"nvarchar","length":100,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Ang_Position","column":"anP_VK_DM","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_VK_EU","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_VK_Gesamt_DM","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_VK_Gesamt_EU","type":"float","length":8,"precision":53,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_Mitarbeiter","type":"nvarchar","length":70,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Ang_Position","column":"anP_Zusatztext","type":"nvarchar","length":-1,"precision":0,"scale":0,"nullable":true,"identity":false,"computed":true,"collation":"Latin1_General_CI_AS"},
{"table":"tbl_Temp_Ang_Position","column":"anP_vonDatum","type":"datetime2","length":8,"precision":27,"scale":7,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_bisDatum","type":"datetime2","length":8,"precision":27,"scale":7,"nullable":true,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_Lieferdatum","type":"datetime2","length":8,"precision":27,"scale":7,"nullable":true,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_Muster","type":"bit","length":1,"precision":1,"scale":0,"nullable":false,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_Auftrag","type":"bit","length":1,"precision":1,"scale":0,"nullable":false,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"anP_abgelehnt","type":"bit","length":1,"precision":1,"scale":0,"nullable":false,"identity":false,"computed":true,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"zz_rowver","type":"timestamp","length":8,"precision":0,"scale":0,"nullable":false,"identity":false,"computed":false,"collation":null},
{"table":"tbl_Temp_Ang_Position","column":"zz_ID","type":"int","length":4,"precision":10,"scale":0,"nullable":true,"identity":false,"computed":false,"collation":null}
]';
 IF EXISTS (
  SELECT e.tableName,e.columnName,e.typeName,e.maxLength,e.precisionValue,e.scaleValue,e.nullableValue,e.identityValue,e.computedValue,e.collationName
  FROM OPENJSON(@expectedColumns) WITH(tableName sysname '$.table',columnName sysname '$.column',typeName sysname '$.type',maxLength smallint '$.length',precisionValue tinyint '$.precision',scaleValue tinyint '$.scale',nullableValue bit '$.nullable',identityValue bit '$.identity',computedValue bit '$.computed',collationName nvarchar(128) '$.collation') e
  EXCEPT
  SELECT t.name,c.name,ty.name,c.max_length,c.precision,c.scale,c.is_nullable,c.is_identity,c.is_computed,c.collation_name
  FROM sys.tables t JOIN sys.schemas s ON s.schema_id=t.schema_id JOIN sys.columns c ON c.object_id=t.object_id JOIN sys.types ty ON ty.user_type_id=c.user_type_id
  WHERE s.name=N'BMSApp'
 ) THROW 51001, N'Temporary offer columns differ from the expected types.', 1;

 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
