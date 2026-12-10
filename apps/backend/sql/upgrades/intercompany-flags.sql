SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
BEGIN TRY
 BEGIN TRANSACTION;
 -- BEGIN INTERCOMPANY FLAGS
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Auftrag',N'ta_is_intercompany') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Auftrag] ADD [ta_is_intercompany] [bit] NOT NULL CONSTRAINT [DF_tbl_Temp_Auftrag_ta_is_intercompany] DEFAULT ((0));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Auf_Position',N'tap_is_intercompany') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Auf_Position] ADD [tap_is_intercompany] [bit] NOT NULL CONSTRAINT [DF_tbl_Temp_Auf_Position_tap_is_intercompany] DEFAULT ((0));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Bestellung',N'tb_is_intercompany') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Bestellung] ADD [tb_is_intercompany] [bit] NOT NULL CONSTRAINT [DF_tbl_Temp_Bestellung_tb_is_intercompany] DEFAULT ((0));');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Best_Position',N'tbp_is_intercompany') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Best_Position] ADD [tbp_is_intercompany] [bit] NOT NULL CONSTRAINT [DF_tbl_Temp_Best_Position_tbp_is_intercompany] DEFAULT ((0));');

 -- Use the recorded source and the actual links between app positions.
 EXEC(N'
  UPDATE p SET tbp_is_intercompany=1
  FROM BMSApp.tbl_Temp_Best_Position p
  WHERE p.tbp_foreign_stock IS NOT NULL AND p.tbp_is_intercompany=0;

  UPDATE b SET tb_is_intercompany=1
  FROM BMSApp.tbl_Temp_Bestellung b
  WHERE b.tb_is_intercompany=0 AND EXISTS (
    SELECT 1 FROM BMSApp.tbl_Temp_Best_Position p WHERE p.tbp_tb_id=b.tb_id AND p.tbp_is_intercompany=1
  );

  UPDATE p SET tap_is_intercompany=1
  FROM BMSApp.tbl_Temp_Auf_Position p
  JOIN BMSApp.tbl_Temp_Auftrag a ON a.ta_id=p.tap_ta_id
  JOIN BMSApp.tbl_Temp_Best_Position q ON q.tbp_order_position_id=p.tap_id
  JOIN BMSApp.tbl_Temp_Bestellung b ON b.tb_id=q.tbp_tb_id AND b.tb_company_id=a.ta_company_id
  WHERE p.tap_is_intercompany=0 AND q.tbp_is_intercompany=1
    AND (q.tbp_id=p.tap_purchase_position_id OR (a.ta_Status=-1 AND p.tap_purchase_position_id IS NULL));

  UPDATE a SET ta_is_intercompany=1
  FROM BMSApp.tbl_Temp_Auftrag a
  WHERE a.ta_is_intercompany=0 AND EXISTS (
    SELECT 1 FROM BMSApp.tbl_Temp_Auf_Position p WHERE p.tap_ta_id=a.ta_id AND p.tap_is_intercompany=1
  );');
 -- END INTERCOMPANY FLAGS
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
