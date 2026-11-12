-- レシピの共同編集者。オーナーが招待したユーザーで、レシピの閲覧・編集ができる。
-- 公開範囲が private / 下書きでも、オーナーと共同編集者（＝メンバー）には見える。
-- オーナー本人はここに入れない（オーナーは recipes.owner_id で判定する）。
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
