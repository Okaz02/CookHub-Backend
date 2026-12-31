#   python scripts/build-jp-networks.py <dbip-city-lite-YYYY-MM.csv.gz> src/data/jp-networks.json
# DB-IP の「IP to City Lite」（CC BY 4.0、https://db-ip.com/db/download/ip-to-city-lite）から、
# 日本の IP アドレスの範囲を都道府県ごとにまとめる。表示する画面に DB-IP.com へのリンクが要る。
import csv, gzip, ipaddress, json, sys

PREFECTURE_BY_ROMAJI = {
    'Hokkaido': '北海道', 'Aomori': '青森県', 'Iwate': '岩手県', 'Miyagi': '宮城県', 'Akita': '秋田県', 'Yamagata': '山形県',
    'Fukushima': '福島県', 'Ibaraki': '茨城県', 'Tochigi': '栃木県', 'Gunma': '群馬県', 'Saitama': '埼玉県', 'Chiba': '千葉県',
    'Tokyo': '東京都', 'Kanagawa': '神奈川県', 'Niigata': '新潟県', 'Toyama': '富山県', 'Ishikawa': '石川県', 'Fukui': '福井県',
    'Yamanashi': '山梨県', 'Nagano': '長野県', 'Gifu': '岐阜県', 'Shizuoka': '静岡県', 'Aichi': '愛知県', 'Mie': '三重県',
    'Shiga': '滋賀県', 'Kyoto': '京都府', 'Osaka': '大阪府', 'Ōsaka': '大阪府', 'Hyōgo': '兵庫県', 'Nara': '奈良県',
    'Wakayama': '和歌山県', 'Tottori': '鳥取県', 'Shimane': '島根県', 'Okayama': '岡山県', 'Hiroshima': '広島県', 'Yamaguchi': '山口県',
    'Tokushima': '徳島県', 'Kagawa': '香川県', 'Ehime': '愛媛県', 'Kochi': '高知県', 'Fukuoka': '福岡県', 'Saga': '佐賀県',
    'Nagasaki': '長崎県', 'Kumamoto': '熊本県', 'Oita': '大分県', 'Miyazaki': '宮崎県', 'Kagoshima': '鹿児島県', 'Okinawa': '沖縄県',
}
CITY_OF_UNLOCATED_NETWORKS = 'Chiyoda'


def address_key(address):
    return f'{int(address):08x}' if address.version == 4 else f'{int(address):032x}'[:16]


def main(csv_path, output_path):
    networks = {4: [], 6: []}
    last_end = None
    with gzip.open(csv_path, 'rt', encoding='utf-8', newline='') as rows:
        for start, end, _, country, region, city, *_ in csv.reader(rows):
            if country != 'JP' or city.startswith(CITY_OF_UNLOCATED_NETWORKS):
                continue
            prefecture = PREFECTURE_BY_ROMAJI[region]
            first_address, last_address = ipaddress.ip_address(start), ipaddress.ip_address(end)
            same_version = networks[first_address.version]
            continues_last_network = (same_version and same_version[-1][2] == prefecture
                                      and last_end.version == first_address.version and last_end + 1 == first_address)
            if continues_last_network:
                same_version[-1][1] = address_key(last_address)
            else:
                same_version.append([address_key(first_address), address_key(last_address), prefecture])
            last_end = last_address
    with open(output_path, 'w', encoding='utf-8') as output:
        json.dump({'ipv4': networks[4], 'ipv6': networks[6]}, output, ensure_ascii=False, separators=(',', ':'))
        output.write('\n')
    print(f'IPv4 {len(networks[4])}件、IPv6 {len(networks[6])}件')


main(*sys.argv[1:])
