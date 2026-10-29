#!/bin/bash
# Creates the provisioner account (schema-platform.md §3.2): DDL, users and grants for provisioning,
# migrations and test setup. The API never uses it.
set -euo pipefail
mysql -uroot -p"${MYSQL_ROOT_PASSWORD}" <<SQL
CREATE USER IF NOT EXISTS 'esim_provisioner'@'%' IDENTIFIED BY '${MYSQL_PROVISIONER_PASSWORD}';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES, TRIGGER, CREATE USER,
      CREATE TEMPORARY TABLES, LOCK TABLES, EXECUTE, SHOW VIEW, CREATE VIEW, CREATE ROUTINE, ALTER ROUTINE
  ON *.* TO 'esim_provisioner'@'%' WITH GRANT OPTION;
FLUSH PRIVILEGES;
SQL
