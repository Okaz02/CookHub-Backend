-- The feed's line under each event is stored instead of the app guessing it from the commit message.
-- Existing rows: generated messages get NULL, merges keep the proposal without the 「提案を取り込み: 」 prefix.
USE cookhub;

ALTER TABLE recipe_events ADD COLUMN feed_note VARCHAR(255) NULL AFTER `message`;

UPDATE recipe_events SET feed_note = CASE
    WHEN message LIKE 'レシピを作成: %' OR message LIKE 'レシピを更新: %' OR message LIKE '以前の作り方に戻す: %' THEN NULL
    WHEN message LIKE '提案を取り込み: %' THEN SUBSTRING(message, CHAR_LENGTH('提案を取り込み: ') + 1)
    ELSE message
END;

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-migration <migration@cookhub.local>', '-m', 'フィードに出す一言を記録する');
