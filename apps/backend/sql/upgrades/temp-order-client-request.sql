SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;

BEGIN TRANSACTION;
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Auftrag',N'ta_client_request_id') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Auftrag] ADD [ta_client_request_id] [uniqueidentifier] NULL;');
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Auftrag',N'ta_client_request_hash') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Auftrag] ADD [ta_client_request_hash] [char](64) COLLATE Latin1_General_CI_AS NULL;');
 IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'BMSApp.tbl_Temp_Auftrag') AND name=N'UX_Temp_Auftrag_ClientRequest')
  EXEC(N'CREATE UNIQUE INDEX [UX_Temp_Auftrag_ClientRequest] ON [BMSApp].[tbl_Temp_Auftrag] ([ta_client_request_id], [ta_company_id], [ta_CreatedBy]) WHERE [ta_client_request_id] IS NOT NULL;');
COMMIT TRANSACTION;
