USE cookhub;

-- Versioned tables. line_id is shared between a recipe and its forks so that Dolt
-- can match rows across them when a proposal is merged.
CREATE TABLE recipe_contents (
    recipe_id   INT          NOT NULL,
    title       VARCHAR(255) NOT NULL,
    description TEXT         NULL,
    thumbnail   VARCHAR(512) NULL,
    servings    INT          NULL,
    PRIMARY KEY (recipe_id)
);

-- The equipment (器具) the recipe needs. kind is always 'tool' now; 'heat' rows only exist in
-- versions saved before heat sources were folded into tools.
CREATE TABLE recipe_tools (
    recipe_id INT                    NOT NULL,
    kind      ENUM('heat', 'tool')   NOT NULL,
    name      VARCHAR(100)           NOT NULL,
    PRIMARY KEY (recipe_id, kind, name)
);

CREATE TABLE recipe_ingredients (
    recipe_id  INT            NOT NULL,
    line_id    CHAR(36)       NOT NULL,
    sort_order INT            NOT NULL,
    name       VARCHAR(255)   NOT NULL,
    amount     DECIMAL(10, 2) NULL,
    unit       VARCHAR(50)    NULL,
    PRIMARY KEY (recipe_id, line_id)
);

CREATE TABLE recipe_steps (
    recipe_id  INT          NOT NULL,
    line_id    CHAR(36)     NOT NULL,
    sort_order INT          NOT NULL,
    body       TEXT         NOT NULL,
    image_url  VARCHAR(512) NULL,
    PRIMARY KEY (recipe_id, line_id)
);
