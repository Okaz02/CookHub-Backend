-- 初期スキーマを Dolt のコミットとして記録する（以降の変更はAPIがコミットする）
USE cookhub;

CALL DOLT_COMMIT('-A', '--skip-empty', '--author', 'cookhub-init <init@cookhub.local>', '-m', 'アカウント / レシピ / プルリクエスト / Issue / いいね / 共同編集者 の初期スキーマ');
