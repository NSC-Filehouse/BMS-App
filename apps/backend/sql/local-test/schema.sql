-- Run only against the development mirror after restoring it.
SET XACT_ABORT ON;
IF DB_NAME() <> N'BMS.Entwicklung' THROW 51000, 'Development mirror required', 1;
BEGIN TRANSACTION;
IF OBJECT_ID(N'BMSApp.LocalTestRecord',N'U') IS NULL
  CREATE TABLE BMSApp.LocalTestRecord (
    Kind varchar(16) NOT NULL,
    RecordId bigint NOT NULL,
    PRIMARY KEY (Kind,RecordId)
  );
IF OBJECT_ID(N'BMSApp.LocalTestPushSubscription',N'U') IS NULL
BEGIN
  -- Inherit the app's column types and identity only. Never copy device keys.
  SELECT TOP (0) * INTO BMSApp.LocalTestPushSubscription FROM BMSApp.PushSubscription;
  ALTER TABLE BMSApp.LocalTestPushSubscription ADD PRIMARY KEY (ps_ID);
  CREATE UNIQUE INDEX UX_LocalTestPush_Endpoint ON BMSApp.LocalTestPushSubscription(ps_Endpoint);
END;
COMMIT;
