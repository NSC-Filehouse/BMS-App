/* Run in the central BMSApp database before enabling BMS_OFFER_API_ENABLED. */
SET XACT_ABORT ON;
SET NOCOUNT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID(N'BMSApp.tbl_Temp_Angebot', N'U') IS NULL
  THROW 51000, N'Install the BMSApp offer schema before upgrading it.', 1;

 -- BEGIN OFFER SUBMISSION SCHEMA
 IF OBJECT_ID(N'BMSApp.OfferErpSubmission', N'U') IS NULL
  EXEC(N'CREATE TABLE [BMSApp].[OfferErpSubmission] (
    [TempOfferId] int NOT NULL,
    [Mandant] nvarchar(12) COLLATE Latin1_General_CI_AS NOT NULL,
    [ApiBaseAddress] nvarchar(300) COLLATE Latin1_General_CI_AS NOT NULL,
    [Environment] nvarchar(12) COLLATE Latin1_General_CI_AS NOT NULL,
    [CreateKey] uniqueidentifier NOT NULL,
    [DocumentKey] uniqueidentifier NOT NULL,
    [RequestBody] nvarchar(max) COLLATE Latin1_General_CI_AS NOT NULL,
    [ResponseBody] nvarchar(max) COLLATE Latin1_General_CI_AS NULL,
    [State] nvarchar(16) COLLATE Latin1_General_CI_AS NOT NULL CONSTRAINT [DF_OfferErpSubmission_State] DEFAULT (N''pending''),
    [AttemptCount] int NOT NULL CONSTRAINT [DF_OfferErpSubmission_Attempt] DEFAULT (0),
    [RetryAt] datetime2(7) NOT NULL CONSTRAINT [DF_OfferErpSubmission_RetryAt] DEFAULT (SYSUTCDATETIME()),
    [LeaseId] uniqueidentifier NULL,
    [LastError] nvarchar(1500) COLLATE Latin1_General_CI_AS NULL,
    CONSTRAINT [PK_OfferErpSubmission] PRIMARY KEY ([TempOfferId]),
    CONSTRAINT [FK_OfferErpSubmission_Offer] FOREIGN KEY ([TempOfferId]) REFERENCES [BMSApp].[tbl_Temp_Angebot] ([tag_id]) ON DELETE CASCADE,
    CONSTRAINT [CK_OfferErpSubmission_State] CHECK ([State] IN (N''pending'',N''document'',N''done'',N''rejected'',N''blocked'')),
    CONSTRAINT [CK_OfferErpSubmission_Environment] CHECK ([Environment] IN (N''test'',N''produktiv'')),
    CONSTRAINT [CK_OfferErpSubmission_Json] CHECK (ISJSON([RequestBody])=1 AND ([ResponseBody] IS NULL OR ISJSON([ResponseBody])=1))
  );');
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'BMSApp.OfferErpSubmission') AND name=N'IX_OfferErpSubmission_Due')
  EXEC(N'CREATE INDEX [IX_OfferErpSubmission_Due] ON [BMSApp].[OfferErpSubmission] ([State],[RetryAt],[TempOfferId]);');

 -- Status 1 belongs to the external importer. It must not pick up API jobs.
 IF EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'BMSApp.tbl_Temp_Angebot')
    AND name=N'CK_Temp_Angebot_status' AND definition NOT LIKE N'%[(]6[)]%')
  ALTER TABLE [BMSApp].[tbl_Temp_Angebot] DROP CONSTRAINT [CK_Temp_Angebot_status];
 IF OBJECT_ID(N'BMSApp.CK_Temp_Angebot_status',N'C') IS NULL
  EXEC(N'ALTER TABLE [BMSApp].[tbl_Temp_Angebot] WITH CHECK ADD CONSTRAINT [CK_Temp_Angebot_status] CHECK ([tag_status] IN (0,1,2,3,4,5,6));');
 -- END OFFER SUBMISSION SCHEMA

 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
