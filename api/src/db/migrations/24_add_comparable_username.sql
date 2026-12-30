USE cookhub;

ALTER TABLE accounts ADD COLUMN comparable_username VARCHAR(255) NULL;
ALTER TABLE accounts ADD UNIQUE KEY uq_accounts_comparable_username (comparable_username);
