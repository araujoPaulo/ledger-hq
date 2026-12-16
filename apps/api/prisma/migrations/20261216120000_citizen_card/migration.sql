-- Citizen card of an individual. "citizenCardNotifiedOn" is the day the owner
-- marked the client as told about the expiry; the alert itself is computed.
ALTER TABLE "Client"
  ADD COLUMN "citizenCardNo" TEXT,
  ADD COLUMN "citizenCardExpiresOn" DATE,
  ADD COLUMN "citizenCardNotifiedOn" DATE;

-- Same constraint as in the init migration, with the new personal fields
-- also kept off companies.
ALTER TABLE "Client" DROP CONSTRAINT "client_kind_fields";

ALTER TABLE "Client" ADD CONSTRAINT "client_kind_fields" CHECK (
  (
    "kind" = 'COMPANY'::"ClientKind"
    AND "legalForm" IS NOT NULL
    AND "socialSecurityNo" IS NULL
    AND "dateOfBirth" IS NULL
    AND "citizenCardNo" IS NULL
    AND "citizenCardExpiresOn" IS NULL
    AND "citizenCardNotifiedOn" IS NULL
  )
  OR
  ("kind" = 'INDIVIDUAL'::"ClientKind" AND "legalForm" IS NULL)
);
