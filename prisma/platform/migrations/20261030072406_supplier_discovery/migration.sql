-- D97/D98: one Yesim URL instead of base URL + V1/V2 paths, plus the values tenant:supplier discovers.
-- Dropping columns is safe here: no supplier connection rows existed before this migration (tenant:supplier
-- was introduced together with it).
/*
  Warnings:

  - You are about to drop the column `base_url` on the `tenant_supplier_connections` table. All the data in the column will be lost.
  - You are about to drop the column `path` on the `tenant_supplier_connections` table. All the data in the column will be lost.
  - You are about to drop the column `v2_path` on the `tenant_supplier_connections` table. All the data in the column will be lost.
  - Added the required column `url` to the `tenant_supplier_connections` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE `tenant_supplier_connections` DROP COLUMN `base_url`,
    DROP COLUMN `path`,
    DROP COLUMN `v2_path`,
    ADD COLUMN `discovered_at` DATETIME(3) NULL,
    ADD COLUMN `url` VARCHAR(255) NOT NULL,
    ADD COLUMN `yesim_account_name` VARCHAR(150) NULL,
    ADD COLUMN `yesim_network_profile_id` INTEGER UNSIGNED NULL,
    ADD COLUMN `yesim_network_profile_name` VARCHAR(150) NULL,
    ADD COLUMN `yesim_reseller_name` VARCHAR(150) NULL,
    ADD COLUMN `yesim_sponsor_id` INTEGER UNSIGNED NULL,
    ADD COLUMN `yesim_sponsor_name` VARCHAR(150) NULL;
