USE cookhub;

REPLACE INTO dolt_ignore (pattern, ignored) VALUES ('uploads', true);

CREATE TABLE uploads (
    object_key VARCHAR(100) NOT NULL,
    user_id    INT          NOT NULL,
    bytes      INT          NOT NULL,
    created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (object_key),
    KEY idx_uploads_user_id (user_id)
);

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-migration <migration@cookhub.local>', '-m', '画像の記録を追加');
