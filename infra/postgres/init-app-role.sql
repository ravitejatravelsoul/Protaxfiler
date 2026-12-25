\getenv app_db_user APP_DB_USER
\getenv app_db_password APP_DB_PASSWORD
\getenv test_db POSTGRES_TEST_DB

CREATE ROLE :"app_db_user" LOGIN PASSWORD :'app_db_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
CREATE DATABASE :"test_db";
GRANT CONNECT ON DATABASE :"test_db" TO :"app_db_user";
