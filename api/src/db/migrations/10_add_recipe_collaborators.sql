-- 共同編集者テーブルを追加する。private / 下書きの意味が「自分のみ」から
-- 「メンバー（オーナーと共同編集者）のみ」に広がるが、共同編集者がいない間は従来と同じ。
USE cookhub;

CREATE TABLE IF NOT EXISTS recipe_collaborators (
    recipe_id  INT       NOT NULL,
    user_id    INT       NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (recipe_id, user_id),
    INDEX idx_recipe_collaborators_user_id (user_id),
    FOREIGN KEY (recipe_id) REFERENCES recipes(recipe_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES accounts(user_id) ON DELETE CASCADE
);

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-migration <migration@cookhub.local>', '-m', 'レシピの共同編集者テーブルを追加');
