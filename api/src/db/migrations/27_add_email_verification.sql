USE cookhub;

REPLACE INTO dolt_ignore (pattern, ignored) VALUES
    ('pending_registrations', true),
    ('password_resets', true);

CREATE TABLE pending_registrations (
    registration_id_hash CHAR(64)     NOT NULL,
    code_hash            CHAR(64)     NOT NULL,
    username             VARCHAR(255) NOT NULL,
    email                VARCHAR(255) NOT NULL,
    password_hash        VARCHAR(255) NOT NULL,
    expires_at           TIMESTAMP    NOT NULL,
    PRIMARY KEY (registration_id_hash),
    KEY idx_pending_registrations_expires_at (expires_at)
);

CREATE TABLE password_resets (
    reset_id_hash CHAR(64)  NOT NULL,
    code_hash     CHAR(64)  NOT NULL,
    user_id       INT       NOT NULL,
    expires_at    TIMESTAMP NOT NULL,
    PRIMARY KEY (reset_id_hash),
    KEY idx_password_resets_user_id (user_id),
    KEY idx_password_resets_expires_at (expires_at)
);

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-migration <migration@cookhub.local>', '-m', 'メールアドレスの確認とパスワードの再設定を追加');
