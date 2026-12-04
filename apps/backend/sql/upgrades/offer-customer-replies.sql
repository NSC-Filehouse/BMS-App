SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
IF OBJECT_ID(N'BMSApp.tbl_Temp_Angebot', N'U') IS NULL
    THROW 51000, N'Das zentrale BMSApp-Angebotsschema fehlt.', 1;

IF OBJECT_ID(N'BMSApp.OfferCustomerReply', N'U') IS NULL
BEGIN
    CREATE TABLE [BMSApp].[OfferCustomerReply] (
        Id bigint IDENTITY PRIMARY KEY,
        CompanyId int NOT NULL,
        TempOfferId int NULL REFERENCES BMSApp.tbl_Temp_Angebot(tag_id) ON DELETE SET NULL,
        MailJobId bigint NOT NULL,
        MessageKey char(64) NOT NULL,
        InternetMessageId nvarchar(998) NULL,
        ReceivedAt datetime2(3) NOT NULL,
        SenderEmail nvarchar(320) NOT NULL,
        Recipients nvarchar(max) NOT NULL CHECK (ISJSON(Recipients)=1),
        ReplyText nvarchar(max) NOT NULL,
        Kind varchar(12) NOT NULL CHECK (Kind IN ('accepted','counter','declined')),
        PricePerTonne decimal(19,4) NULL,
        QuantityKg decimal(19,3) NULL,
        Comment nvarchar(4000) NULL,
        Recognition varchar(12) NOT NULL,
        Applied bit NOT NULL,
        CONSTRAINT UQ_OfferCustomerReply_Message UNIQUE (CompanyId, MessageKey)
    );
END;

IF COL_LENGTH('BMSApp.tbl_Temp_Angebot','tag_customer_reply_id') IS NULL
    ALTER TABLE [BMSApp].[tbl_Temp_Angebot] ADD [tag_customer_reply_id] bigint NULL;

IF OBJECT_ID(N'BMSApp.OfferReplyNotification', N'U') IS NULL
BEGIN
    CREATE TABLE [BMSApp].[OfferReplyNotification] (
        ReplyId bigint NOT NULL REFERENCES BMSApp.OfferCustomerReply(Id),
        Channel varchar(4) NOT NULL CHECK (Channel IN ('push','mail')),
        Recipient nvarchar(320) NOT NULL,
        AvailableAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
        Lease uniqueidentifier NULL,
        Attempts int NOT NULL DEFAULT 0,
        ServiceId nvarchar(100) NULL,
        CompletedAt datetime2 NULL,
        LastError nvarchar(500) NULL,
        PRIMARY KEY (ReplyId, Channel)
    );
    CREATE INDEX IX_OfferReplyNotification_Due ON BMSApp.OfferReplyNotification(AvailableAt)
        WHERE CompletedAt IS NULL;
END;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
