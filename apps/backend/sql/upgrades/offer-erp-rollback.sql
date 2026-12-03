/* Run in the central BMSApp database after offer-erp-submission.sql. */
SET XACT_ABORT ON;
SET NOCOUNT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID(N'BMSApp.OfferErpSubmission',N'U') IS NULL
  THROW 51000, N'Install the BMSApp offer submission schema before upgrading it.', 1;

 -- BEGIN OFFER ROLLBACK SCHEMA
 IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'BMSApp.OfferErpSubmission')
    AND name=N'CK_OfferErpSubmission_State' AND definition NOT LIKE N'%rollback%')
 BEGIN
  ALTER TABLE [BMSApp].[OfferErpSubmission] DROP CONSTRAINT [CK_OfferErpSubmission_State];
  ALTER TABLE [BMSApp].[OfferErpSubmission] WITH CHECK ADD CONSTRAINT [CK_OfferErpSubmission_State]
    CHECK ([State] IN (N'pending',N'document',N'done',N'rejected',N'blocked',N'rollback'));
 END;

 -- Keep the receipt even after the temp offer and its submission are removed.
 IF OBJECT_ID(N'BMSApp.OfferErpRollback',N'U') IS NULL
  EXEC(N'CREATE TABLE [BMSApp].[OfferErpRollback] (
    [TempOfferId] int NOT NULL CONSTRAINT [PK_OfferErpRollback] PRIMARY KEY,
    [CompanyId] int NOT NULL,
    [RequestedBy] nvarchar(10) COLLATE Latin1_General_CI_AS NOT NULL,
    [Mandant] nvarchar(12) COLLATE Latin1_General_CI_AS NOT NULL,
    [ApiBaseAddress] nvarchar(300) COLLATE Latin1_General_CI_AS NOT NULL,
    [Environment] nvarchar(12) COLLATE Latin1_General_CI_AS NOT NULL,
    [OfferNumber] nvarchar(80) COLLATE Latin1_General_CI_AS NOT NULL,
    [OperationKey] uniqueidentifier NOT NULL,
    [OriginalOfferStatus] int NOT NULL,
    [OriginalSubmissionState] nvarchar(16) COLLATE Latin1_General_CI_AS NOT NULL,
    [State] nvarchar(16) COLLATE Latin1_General_CI_AS NOT NULL,
    [LeaseId] uniqueidentifier NULL,
    [LeaseUntil] datetime2(7) NULL,
    [Uncertain] bit NOT NULL CONSTRAINT [DF_OfferErpRollback_Uncertain] DEFAULT (0),
    [LastError] nvarchar(1500) COLLATE Latin1_General_CI_AS NULL,
    [ResponseBody] nvarchar(max) COLLATE Latin1_General_CI_AS NULL,
    [UpdatedAt] datetime2(7) NOT NULL CONSTRAINT [DF_OfferErpRollback_UpdatedAt] DEFAULT (SYSUTCDATETIME()),
    CONSTRAINT [CK_OfferErpRollback_State] CHECK ([State] IN (N''pending'',N''erp_deleted'',N''done'',N''refused'')),
    CONSTRAINT [CK_OfferErpRollback_Json] CHECK ([ResponseBody] IS NULL OR ISJSON([ResponseBody])=1)
  );');
 -- END OFFER ROLLBACK SCHEMA

 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
