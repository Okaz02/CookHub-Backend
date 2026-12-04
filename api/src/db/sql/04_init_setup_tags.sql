USE cookhub;

-- Every equipment (器具) name anyone has used, offered as tag suggestions.
-- kind is always 'tool'; heat sources were folded into tools.
-- The rows inserted here are the defaults; new names are added when recipes or kitchens are saved.
CREATE TABLE setup_tags (
    id         INT                    NOT NULL AUTO_INCREMENT,
    kind       ENUM('heat', 'tool')   NOT NULL,
    name       VARCHAR(100)           NOT NULL,
    created_at TIMESTAMP              NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uq_setup_tags_kind_name (kind, name)
);

INSERT INTO setup_tags (kind, name) VALUES
    ('tool', 'IH'),
    ('tool', 'ガス'),
    ('tool', '電子レンジ'),
    ('tool', 'オーブン'),
    ('tool', '火を使わない'),
    ('tool', 'フライパン'),
    ('tool', '鍋'),
    ('tool', '炊飯器'),
    ('tool', 'トースター'),
    ('tool', 'ミキサー'),
    ('tool', '蒸し器'),
    ('tool', '圧力鍋'),
    ('tool', 'ホットプレート');
