SET XACT_ABORT ON;
BEGIN TRANSACTION;

IF OBJECT_ID(N'BMSApp.tbl_Temp_Angebot', N'U') IS NULL
    THROW 51001, N'BMSApp.tbl_Temp_Angebot is missing.', 1;

IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'tag_duration_workdays') IS NULL
    ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [tag_duration_workdays] [tinyint] NULL;
IF COL_LENGTH(N'BMSApp.tbl_Temp_Angebot', N'tag_duration_until') IS NULL
    ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [tag_duration_until] [date] NULL;

IF (SELECT COUNT(*) FROM sys.columns WHERE object_id=OBJECT_ID(N'BMSApp.tbl_Temp_Angebot')
    AND is_nullable=1 AND is_computed=0 AND
    ((name=N'tag_duration_workdays' AND user_type_id=TYPE_ID(N'tinyint'))
     OR (name=N'tag_duration_until' AND user_type_id=TYPE_ID(N'date')))) <> 2
    THROW 51001, N'Incompatible offer duration column.', 1;

IF OBJECT_ID(N'BMSApp.CK_Temp_Angebot_duration', N'C') IS NULL
    EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] WITH CHECK ADD CONSTRAINT [CK_Temp_Angebot_duration] CHECK ([tag_duration_workdays] IS NULL OR ([tag_duration_workdays] IN (1,3,5,10,14,30) AND [tag_duration_until] IS NULL));');

COMMIT TRANSACTION;
