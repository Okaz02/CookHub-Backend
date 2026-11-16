-- Ingredient names are matched to USDA foods for converting grams and spoons.
USE cookhub;

CREATE TABLE IF NOT EXISTS ingredients (
    id           INT            NOT NULL AUTO_INCREMENT,
    name         VARCHAR(100)   NOT NULL,
    fdc_id       INT            NULL,
    grams_per_ml DECIMAL(5, 3)  NULL,
    created_at   TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_ingredients_name (name)
);

REPLACE INTO dolt_ignore (pattern, ignored) VALUES ('ingredients', true);
