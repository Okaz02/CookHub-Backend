#   python scripts/build-local-recipes.py <ページを保存するフォルダ> src/data/local-recipes.json
# 農林水産省「うちの郷土料理」の文章からレシピの一覧を作る。
# 写真と、提供元が本や冊子のレシピは、第三者に権利があるので使わない。
# 利用条件: 公共データ利用規約（第1.0版） https://www.maff.go.jp/j/use/link.html
import html, http.client, json, re, sys, threading, time, unicodedata
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HOST = 'www.maff.go.jp'
ROOT = '/j/keikaku/syokubunka/k_ryouri'
SITE = f'https://{HOST}{ROOT}'
SECONDS_BETWEEN_REQUESTS = 0.3
PARALLEL_DOWNLOADS = 4
MAX_ATTEMPTS = 5
MAX_SERVINGS = 99
AMOUNT_SPELLINGS = [
    (r'(?<=\d),(?=\d{3})', ''),
    (r'(?<=\d)\s*[・ ]\s*(?=\d/\d)', 'と'),
    (r'^大(?=[\d/と]+$)', '大さじ'),
    (r'^小(?=[\d/と]+$)', '小さじ'),
    (r'^((?:大さじ|小さじ|カップ)[\d/と.]+)杯$', r'\1'),
    (r'^(\d+)(\D{1,3})半$', r'\1と1/2\2'),
    (r'^半(?=\D{1,2}$)', '1/2'),
]
PUBLISHED_WORK = re.compile(r'[「『]|著[者：:]|出版|刊行')


connections = threading.local()


def request_with_retries(path):
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            if getattr(connections, 'site', None) is None:
                connections.site = http.client.HTTPSConnection(HOST, timeout=30)
            connections.site.request('GET', f'{ROOT}/{path}')
            response = connections.site.getresponse()
            body = response.read()
            if response.status != 200:
                raise http.client.HTTPException(f'{response.status} {path}')
            return body
        except (OSError, http.client.HTTPException):
            connections.site = None
            if attempt == MAX_ATTEMPTS:
                raise
            time.sleep(attempt * 2)


def download_page(path, page_folder):
    saved_page = page_folder / path.replace('/', '_')
    if not saved_page.exists():
        saved_page.write_bytes(request_with_retries(path))
        time.sleep(SECONDS_BETWEEN_REQUESTS)
    return saved_page.read_text(encoding='utf-8', errors='replace')


def to_text(markup):
    lines = re.sub(r'<br\s*/?>', '\n', re.sub(r'\s*\n\s*', '', markup))
    return html.unescape(re.sub(r'<[^>]+>', '', lines)).replace('\u3000', ' ').strip()


def first_text(pattern, markup):
    found = re.search(pattern, markup, re.S)
    return to_text(found.group(1)) if found else ''


def without_reading(title):
    return re.sub(r'\s*（[ぁ-ゖー・／/、（）()\s]+[）)]$', '', title)


def normalize_amount(amount):
    amount = unicodedata.normalize('NFKC', amount).strip()
    for written, readable in AMOUNT_SPELLINGS:
        amount = re.sub(written, readable, amount)
    return amount


def split_amount_note(name, amount):
    noted = re.fullmatch(r'([^（(]+)[（(](.+)[)）]', amount)
    if noted:
        name, amount = f'{name}（{noted.group(2)}）', noted.group(1).strip()
    return {'name': name, 'amount': normalize_amount(amount)}


def parse_ingredients(markup):
    return [
        split_amount_note(name, amount)
        for name, amount in (
            (to_text(cells[0]), to_text(cells[1]) if len(cells) > 1 else '')
            for cells in (re.findall(r'<li[^>]*>(.*?)</li>', row, re.S) for row in re.findall(r'<ul class="list">(.*?)</ul>', markup, re.S))
            if cells
        )
        if name
    ]


def parse_recipe(path, page):
    recipe_start = page.find('<ul class="menu_material')
    steps_start = page.find('<ul class="recipe')
    if recipe_start == -1 or steps_start == -1:
        return None
    servings = re.search(r'材料[^<]*?[（(][^<\d０-９]*([\d０-９]+)\s*人', page)
    return {
        'title': without_reading(first_text(r'<span class="name">(.*?)</span>', page)),
        'prefecture': first_text(r'<span class="pref">(.*?)</span>', page),
        'history': first_text(r'歴史・由来・関連行事</span></h3>\s*<p[^>]*>(.*?)</p>', page),
        'provider': first_text(r'レシピ提供元名\s*[:：]\s*(.*?)(?:<br|</p>)', page),
        'source_url': f'{SITE}/{path}',
        'servings': int(servings.group(1)) if servings and int(servings.group(1)) <= MAX_SERVINGS else None,
        'ingredients': parse_ingredients(page[recipe_start:steps_start]),
        'steps': [step for step in map(to_text, re.findall(r'<div class="txt">(.*?)</div>', page[steps_start:], re.S)) if step],
    }


def main(page_folder, output_path):
    page_folder = Path(page_folder)
    page_folder.mkdir(parents=True, exist_ok=True)
    prefecture_paths = sorted(set(re.findall(r'k_ryouri/(search_menu/area/\w+\.html)', download_page('index.html', page_folder))))
    with ThreadPoolExecutor(PARALLEL_DOWNLOADS) as downloads:
        prefecture_pages = list(downloads.map(lambda path: download_page(path, page_folder), prefecture_paths))
        recipe_paths = sorted({f'search_menu/menu/{name}' for page in prefecture_pages for name in re.findall(r'\.\./menu/([\w-]+\.html)', page)})
        recipe_pages = list(downloads.map(lambda path: download_page(path, page_folder), recipe_paths))
    parsed = [parse_recipe(path, page) for path, page in zip(recipe_paths, recipe_pages)]
    recipes = [
        recipe for recipe in parsed
        if recipe and recipe['title'] and recipe['ingredients'] and recipe['steps'] and not PUBLISHED_WORK.search(recipe['provider'])
    ]
    Path(output_path).write_text(json.dumps(recipes, ensure_ascii=False, indent=1) + '\n', encoding='utf-8')
    print(f'{len(prefecture_paths)}都道府県、{len(recipe_paths)}ページ、{len(recipes)}レシピ')


main(*sys.argv[1:])
