-- Per-user token version for JWT revocation on password change.
ALTER TABLE "User" ADD COLUMN "tokenVersion" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "User" ADD CONSTRAINT "User_tokenVersion_nonnegative" CHECK ("tokenVersion" >= 0);
