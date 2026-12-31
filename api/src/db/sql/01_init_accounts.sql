USE cookhub;

CREATE TABLE accounts (
    user_id             INT          NOT NULL AUTO_INCREMENT,
    username            VARCHAR(255) NOT NULL,
    email               VARCHAR(255) NOT NULL,
    avatar_url          VARCHAR(512) NULL,
    bio                 VARCHAR(300) NULL,
    is_active           BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    comparable_username VARCHAR(255) NULL,
    PRIMARY KEY (user_id),
    UNIQUE KEY uq_accounts_username (username),
    UNIQUE KEY uq_accounts_email (email),
    UNIQUE KEY uq_accounts_comparable_username (comparable_username)
);

CREATE TABLE account_credentials (
    user_id       INT          NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    updated_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (user_id)
);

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

CREATE TABLE auth_tokens (
    token_id     INT          NOT NULL AUTO_INCREMENT,
    user_id      INT          NOT NULL,
    name         VARCHAR(255) NOT NULL,
    token_hash   CHAR(64)     NOT NULL,
    created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at   TIMESTAMP    NOT NULL,
    last_used_at TIMESTAMP    NULL,
    PRIMARY KEY (token_id),
    UNIQUE KEY uq_auth_tokens_token_hash (token_hash),
    KEY idx_auth_tokens_user_id (user_id),
    KEY idx_auth_tokens_expires_at (expires_at)
);

CREATE TABLE account_follows (
    follower_id INT       NOT NULL,
    followee_id INT       NOT NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (follower_id, followee_id),
    KEY idx_account_follows_followee_id (followee_id)
);

-- A user's saved cooking setups ("my kitchens"), used as one-tap search filters.
CREATE TABLE account_kitchens (
    id           INT          NOT NULL AUTO_INCREMENT,
    user_id      INT          NOT NULL,
    name         VARCHAR(50)  NOT NULL,
    servings     INT          NULL,
    tools        JSON         NOT NULL,
    created_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_account_kitchens_user_id (user_id)
);

CREATE TABLE rate_limit_hits (
    hit_id       CHAR(36) NOT NULL,
    bucket_key   CHAR(64) NOT NULL,
    window_start BIGINT   NOT NULL,
    expires_at   BIGINT   NOT NULL,
    PRIMARY KEY (hit_id),
    KEY idx_rate_limit_hits_bucket (bucket_key, window_start),
    KEY idx_rate_limit_hits_expires_at (expires_at)
);

CREATE TABLE uploads (
    object_key VARCHAR(100) NOT NULL,
    user_id    INT          NOT NULL,
    bytes      INT          NOT NULL,
    created_at TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (object_key),
    KEY idx_uploads_user_id (user_id)
);
