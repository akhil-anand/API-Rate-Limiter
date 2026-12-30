-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "Algorithm" AS ENUM ('fixed', 'sliding', 'token');

-- CreateTable
CREATE TABLE "Policy" (
    "name" VARCHAR(48) NOT NULL,
    "algorithm" "Algorithm" NOT NULL,
    "capacity" INTEGER NOT NULL,
    "seconds" INTEGER NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "Policy_pkey" PRIMARY KEY ("name")
);

-- CreateTable
CREATE TABLE "Client" (
    "id" UUID NOT NULL,
    "name" VARCHAR(64) NOT NULL,
    "digest" CHAR(64) NOT NULL,
    "policyName" VARCHAR(48) NOT NULL,
    "revoked" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "Client_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Client_name_key" ON "Client"("name");

-- CreateIndex
CREATE UNIQUE INDEX "Client_digest_key" ON "Client"("digest");

-- CreateIndex
CREATE INDEX "Client_policyName_idx" ON "Client"("policyName");

-- AddForeignKey
ALTER TABLE "Client" ADD CONSTRAINT "Client_policyName_fkey" FOREIGN KEY ("policyName") REFERENCES "Policy"("name") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Policy" ADD CONSTRAINT bounded_policy
CHECK ("capacity" BETWEEN 1 AND 10000 AND "seconds" BETWEEN 1 AND 86400 AND "version" > 0);
