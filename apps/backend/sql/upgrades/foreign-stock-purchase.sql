SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
BEGIN TRY
 BEGIN TRANSACTION;
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position',N'tagp_foreign_stock') IS NULL
  ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [tagp_foreign_stock] nvarchar(160) COLLATE Latin1_General_CI_AS NULL;
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Best_Position',N'tbp_foreign_stock') IS NULL
  ALTER TABLE [BMSApp].[tbl_Temp_Best_Position] ADD [tbp_foreign_stock] nvarchar(160) COLLATE Latin1_General_CI_AS NULL;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
