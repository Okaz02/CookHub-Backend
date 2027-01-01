USE cookhub;

DROP TABLE rate_limit_hits;

CREATE TABLE rate_limit_hits (
    hit_id       CHAR(36) NOT NULL,
    bucket_key   CHAR(64) NOT NULL,
    window_start BIGINT   NOT NULL,
    expires_at   BIGINT   NOT NULL,
    PRIMARY KEY (hit_id),
    KEY idx_rate_limit_hits_bucket (bucket_key, window_start),
    KEY idx_rate_limit_hits_expires_at (expires_at)
);
