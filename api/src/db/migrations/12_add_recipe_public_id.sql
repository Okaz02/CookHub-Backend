-- The API stops exposing the sequential recipe_id. Existing recipes get a random
-- 12-character hex id; new ones get base62 ids from the API.
USE cookhub;

ALTER TABLE recipes ADD COLUMN public_id CHAR(12) NULL AFTER recipe_id;

UPDATE recipes SET public_id = SUBSTRING(SHA2(CONCAT(recipe_id, '-', RAND(), '-', UUID()), 256), 1, 12);

ALTER TABLE recipes MODIFY public_id CHAR(12) NOT NULL;
ALTER TABLE recipes ADD UNIQUE KEY uq_recipes_public_id (public_id);
