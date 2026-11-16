-- Tag suggestions move from the app's code into the database. Names already used
-- by recipes are carried over; kitchens add theirs the next time they are saved.
USE cookhub;

CREATE TABLE IF NOT EXISTS setup_tags (
    id         INT                    NOT NULL AUTO_INCREMENT,
    kind       ENUM('heat', 'tool')   NOT NULL,
    name       VARCHAR(100)           NOT NULL,
    created_at TIMESTAMP              NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_setup_tags_kind_name (kind, name)
);

INSERT IGNORE INTO setup_tags (kind, name) VALUES
    ('heat', 'IH'),
    ('heat', 'ガス'),
    ('heat', '電子レンジ'),
    ('heat', 'オーブン'),
    ('heat', '火を使わない'),
    ('tool', 'フライパン'),
    ('tool', '鍋'),
    ('tool', '炊飯器'),
    ('tool', 'トースター'),
    ('tool', 'ミキサー'),
    ('tool', '蒸し器'),
    ('tool', '圧力鍋'),
    ('tool', 'ホットプレート');

INSERT IGNORE INTO setup_tags (kind, name) SELECT DISTINCT kind, name FROM recipe_tools;

REPLACE INTO dolt_ignore (pattern, ignored) VALUES ('setup_tags', true);
