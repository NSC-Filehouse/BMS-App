SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF COL_LENGTH(N'BMSApp.tblOptionen',N'op_EingangsMandantID') IS NULL
 ALTER TABLE BMSApp.tblOptionen ADD op_EingangsMandantID int NULL;
IF COL_LENGTH(N'BMSApp.tblOptionen',N'op_FreigegebenAm') IS NULL
 ALTER TABLE BMSApp.tblOptionen ADD op_FreigegebenAm datetime2(7) NULL, op_FreigegebenVon nvarchar(100) NULL;

-- Older clients also allowed pending/open. Keep imports closed until atomic approval.
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID(N'BMSApp.tblOptionen')
 AND name=N'CK_tblOptionen_Geschaeftsstatus' AND definition NOT LIKE N'%review%')
 ALTER TABLE BMSApp.tblOptionen DROP CONSTRAINT CK_tblOptionen_Geschaeftsstatus;
IF OBJECT_ID(N'BMSApp.CK_tblOptionen_Geschaeftsstatus', N'C') IS NULL
 ALTER TABLE BMSApp.tblOptionen WITH CHECK ADD CONSTRAINT CK_tblOptionen_Geschaeftsstatus
 CHECK (op_Geschaeftsstatus IN (N'accepted',N'withdrawn',N'open',N'review'));

IF OBJECT_ID(N'BMSApp.tblOptionenAenderungen',N'U') IS NULL
 CREATE TABLE BMSApp.tblOptionenAenderungen(
  OptionID int PRIMARY KEY REFERENCES BMSApp.tblOptionen(op_id),
  Bearbeiter nvarchar(100) NOT NULL, Zeitpunkt datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME(),
  Begruendung nvarchar(2000) NULL, Aenderungen nvarchar(max) NOT NULL CHECK (ISJSON(Aenderungen)=1),
  Zuordnungen nvarchar(max) NOT NULL CHECK (ISJSON(Zuordnungen)=1)
 );
IF OBJECT_ID(N'BMSApp.tblOptionenMailOutbox',N'U') IS NULL
 CREATE TABLE BMSApp.tblOptionenMailOutbox(
  OptionID int NOT NULL REFERENCES BMSApp.tblOptionen(op_id),
  Empfaenger varchar(12) NOT NULL CHECK(Empfaenger IN ('PBO','KMU','TBR','Verteiler')),
  MandantID int NOT NULL, Adresse nvarchar(320) NULL, Daten nvarchar(max) NOT NULL CHECK(ISJSON(Daten)=1),
  Versuche int NOT NULL DEFAULT 0, Faellig datetime2(7) NOT NULL DEFAULT SYSUTCDATETIME(),
  Lease uniqueidentifier NULL, Gesendet datetime2(7) NULL, Fehler nvarchar(500) NULL,
  PRIMARY KEY (OptionID,Empfaenger)
 );
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID(N'BMSApp.tblOptionenMailOutbox') AND name='IX_OptionMail_Faellig')
 EXEC(N'CREATE INDEX IX_OptionMail_Faellig ON BMSApp.tblOptionenMailOutbox(Faellig) WHERE Gesendet IS NULL');
COMMIT TRANSACTION;
