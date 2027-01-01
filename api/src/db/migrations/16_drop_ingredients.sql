-- Weights come from the Japanese food table in the API, so USDA matches are no longer stored.
USE cookhub;

DROP TABLE IF EXISTS ingredients;
DELETE FROM dolt_ignore WHERE pattern = 'ingredients';
