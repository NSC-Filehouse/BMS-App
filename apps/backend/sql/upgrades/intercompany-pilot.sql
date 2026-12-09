-- Isolated TES documents. No trigger, import status or outbox connects these
-- tables to ERP writes. Both roles use the same physical TES stock pool.
SET XACT_ABORT ON;
SET LOCK_TIMEOUT 5000;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID(N'BMSApp.IntercompanyDocument', N'U') IS NULL
 BEGIN
  CREATE TABLE [BMSApp].[IntercompanyDocument] (
    Id int IDENTITY PRIMARY KEY,
    CompanyId int NOT NULL CHECK (CompanyId=0),
    RequestId uniqueidentifier NULL,
    CreatedBy nvarchar(20) NOT NULL,
    CreatedAt datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME(),
    Kind varchar(16) NOT NULL CHECK (Kind IN ('offer','sale','purchase','counterSale')),
    ParentId int NULL REFERENCES BMSApp.IntercompanyDocument(Id),
    CustomerId nvarchar(50) NOT NULL,
    CustomerName nvarchar(255) NOT NULL,
    Status smallint NOT NULL DEFAULT 0 CHECK (Status IN (0,1,2,3)),
    ConfirmedBy nvarchar(20) NULL,
    ConfirmedAt datetime2(7) NULL,
    CancelledAt datetime2(7) NULL
  );
  CREATE UNIQUE INDEX UX_IntercompanyDocument_Request ON BMSApp.IntercompanyDocument(CreatedBy,RequestId) WHERE RequestId IS NOT NULL;
  CREATE UNIQUE INDEX UX_IntercompanyDocument_Child ON BMSApp.IntercompanyDocument(ParentId,Kind) WHERE ParentId IS NOT NULL;
 END;
 IF OBJECT_ID(N'BMSApp.IntercompanyLine', N'U') IS NULL
 BEGIN
  CREATE TABLE [BMSApp].[IntercompanyLine] (
    Id int IDENTITY PRIMARY KEY,
    DocumentId int NOT NULL REFERENCES BMSApp.IntercompanyDocument(Id),
    ParentLineId int NULL REFERENCES BMSApp.IntercompanyLine(Id),
    InternalPurchase bit NOT NULL,
    SourceBe nvarchar(17) NOT NULL,
    WarehouseId nvarchar(6) NOT NULL,
    ArticleIndex nvarchar(50) NOT NULL,
    Article nvarchar(255) NOT NULL,
    QuantityKg int NOT NULL CHECK (QuantityKg>0),
    PurchasePrice decimal(17,4) NOT NULL,
    SalePrice decimal(17,4) NOT NULL,
    ReserveUntil date NULL,
    TempPurchasePositionId int NULL CONSTRAINT FK_IntercompanyLine_TempPurchase
      REFERENCES BMSApp.tbl_Temp_Best_Position(tbp_id) ON DELETE SET NULL,
    ErpPurchasePositionId nvarchar(17) NULL,
    ErpSalesPositionId nvarchar(17) NULL,
    MatchedPurchaseLineId int NULL REFERENCES BMSApp.IntercompanyLine(Id),
    MatchedSaleLineId int NULL REFERENCES BMSApp.IntercompanyLine(Id)
  );
  CREATE INDEX IX_IntercompanyLine_Stock ON BMSApp.IntercompanyLine(SourceBe,WarehouseId,DocumentId);
  CREATE INDEX IX_IntercompanyLine_Document ON BMSApp.IntercompanyLine(DocumentId,Id);
  CREATE UNIQUE INDEX UX_IntercompanyLine_TempPurchase ON BMSApp.IntercompanyLine(TempPurchasePositionId) WHERE TempPurchasePositionId IS NOT NULL;
  CREATE UNIQUE INDEX UX_IntercompanyLine_Child ON BMSApp.IntercompanyLine(DocumentId,ParentLineId) WHERE ParentLineId IS NOT NULL;
 END;
 IF COL_LENGTH(N'BMSApp.IntercompanyDocument',N'ErpBuyerId') IS NULL
   ALTER TABLE BMSApp.IntercompanyDocument ADD ErpBuyerId nvarchar(50) NULL;
 IF COL_LENGTH(N'BMSApp.IntercompanyLine',N'ErpWarehouseId') IS NULL
   ALTER TABLE BMSApp.IntercompanyLine ADD ErpWarehouseId nvarchar(6) NULL;
 -- Release an optional pilot link when the existing purchase editor replaces a draft line.
 DECLARE @oldPilotLink sysname=(SELECT name FROM sys.foreign_keys
   WHERE parent_object_id=OBJECT_ID('BMSApp.IntercompanyLine')
   AND referenced_object_id=OBJECT_ID('BMSApp.tbl_Temp_Best_Position') AND delete_referential_action=0);
 IF @oldPilotLink IS NOT NULL
 BEGIN
   DECLARE @dropPilotLink nvarchar(300)=N'ALTER TABLE BMSApp.IntercompanyLine DROP CONSTRAINT '+QUOTENAME(@oldPilotLink);
   EXEC sys.sp_executesql @dropPilotLink;
   ALTER TABLE BMSApp.IntercompanyLine WITH CHECK ADD CONSTRAINT FK_IntercompanyLine_TempPurchase
     FOREIGN KEY (TempPurchasePositionId) REFERENCES BMSApp.tbl_Temp_Best_Position(tbp_id) ON DELETE SET NULL;
 END;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
