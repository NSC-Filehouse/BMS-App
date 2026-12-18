-- Only additive columns in the central BMSApp schema. Existing rows retain NULL (ERP default).
SET XACT_ABORT ON;
SET NOCOUNT ON;
IF DB_NAME() NOT IN (N'BMS',N'BMS.Entwicklung') THROW 51000, N'Unexpected catalog.', 1;
BEGIN TRY
 BEGIN TRANSACTION;
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Ang_Position',N'tagp_description_original') IS NULL
  ALTER TABLE [BMSApp].[tbl_Temp_Ang_Position] ADD [tagp_description_original] nvarchar(max) COLLATE Latin1_General_CI_AS NULL;
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Auf_Position',N'tap_Zusatztext') IS NULL
  ALTER TABLE [BMSApp].[tbl_Temp_Auf_Position] ADD [tap_Zusatztext] nvarchar(max) COLLATE Latin1_General_CI_AS NULL;
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Auf_Position',N'tap_Zusatztext_Original') IS NULL
  ALTER TABLE [BMSApp].[tbl_Temp_Auf_Position] ADD [tap_Zusatztext_Original] nvarchar(max) COLLATE Latin1_General_CI_AS NULL;
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Best_Position',N'tbp_Zusatztext') IS NULL
  ALTER TABLE [BMSApp].[tbl_Temp_Best_Position] ADD [tbp_Zusatztext] nvarchar(max) COLLATE Latin1_General_CI_AS NULL;
 IF COL_LENGTH(N'BMSApp.tbl_Temp_Best_Position',N'tbp_Zusatztext_Original') IS NULL
  ALTER TABLE [BMSApp].[tbl_Temp_Best_Position] ADD [tbp_Zusatztext_Original] nvarchar(max) COLLATE Latin1_General_CI_AS NULL;
 IF EXISTS (
  SELECT 1 FROM (VALUES
   (N'tbl_Temp_Ang_Position',N'tagp_description_original'),
   (N'tbl_Temp_Auf_Position',N'tap_Zusatztext'),
   (N'tbl_Temp_Auf_Position',N'tap_Zusatztext_Original'),
   (N'tbl_Temp_Best_Position',N'tbp_Zusatztext'),
   (N'tbl_Temp_Best_Position',N'tbp_Zusatztext_Original')
  ) AS e(tbl,col)
  LEFT JOIN sys.columns c ON c.object_id=OBJECT_ID(N'BMSApp.'+e.tbl,N'U') AND c.name=e.col
  WHERE c.column_id IS NULL OR TYPE_NAME(c.user_type_id)<>N'nvarchar' OR c.max_length<>-1
     OR c.is_nullable<>1 OR c.is_computed<>0 OR c.collation_name<>N'Latin1_General_CI_AS'
 ) THROW 51001, N'Unexpected article text column type.', 1;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
SELECT DB_NAME() AS dbName, t.name AS tableName,c.name AS columnName,TYPE_NAME(c.user_type_id) AS dataType,c.max_length,c.is_nullable,c.is_computed,c.collation_name
FROM sys.tables t JOIN sys.columns c ON c.object_id=t.object_id
WHERE SCHEMA_NAME(t.schema_id)=N'BMSApp' AND c.name IN (N'tagp_description_original',N'tap_Zusatztext',N'tap_Zusatztext_Original',N'tbp_Zusatztext',N'tbp_Zusatztext_Original');
