USE cookhub;

-- Ingredient names matched to a USDA food, whose weight per volume converts grams and spoons.
-- A name with no fdc_id was tried and not matched; it stays the recipe author's own.
CREATE TABLE ingredients (
    id           INT            NOT NULL AUTO_INCREMENT,
    name         VARCHAR(100)   NOT NULL,
    fdc_id       INT            NULL,
    grams_per_ml DECIMAL(5, 3)  NULL,
    created_at   TIMESTAMP      NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_ingredients_name (name)
);
