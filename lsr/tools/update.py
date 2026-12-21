#!/usr/bin/env python3
"""
Обновление квартир ЛСР (Москва) из партнёрского фида (формат ЦИАН, xml.jcat.ru).

В фиде есть только квартиры в продаже. Если квартира пропала из фида, значит
у застройщика её забронировали или продали. Такая квартира остаётся на сайте
с пометкой «Бронь» (поле bk = время, когда она пропала) ещё HOLD_DAYS дней.
Если она возвращается в фид, бронь снимается. Если не возвращается, она удаляется.

Если фид не скачался, пустой или в нём подозрительно мало квартир,
flats.json не меняется.

Запуск: python3 lsr/tools/update.py [путь_к_локальному_фиду.xml]
"""
import collections
import concurrent.futures
import datetime as dt
import hashlib
import io
import json
import os
import re
import struct
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET

FEED = 'https://xml.jcat.ru/f/cian/cbf6e284/6a54c6ece4761/'
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'flats.json')
PHOTOS = os.path.join(HERE, '..', 'photos')   # облегчённые копии фото ЖК (оригиналы в фиде весят до 20 МБ)
PLANS = os.path.join(HERE, '..', 'plans')     # копии планировок квартир: сайт не зависит от сервера картинок фида
PHOTO_MAX = 2000                               # px по длинной стороне
SIZES = os.path.join(HERE, '..', 'imgsize.json')    # размеры картинок квартир (чтобы не запрашивать каждый раз)
SCHEME_SIZES = ((1600, 920), (300, 300))            # такого размера в фиде схемы «где квартира в доме»; прочее — реклама и рендеры
PROMO_SIZES = ((960, 960), (905, 905), (1080, 1080), (2000, 1500))   # рекламные карточки ЛСР: на сайте их не показываем
HOLD_DAYS = 10          # сколько дней держать пропавшую квартиру как «Бронь»
MIN_SHARE = 0.5         # если в фиде меньше половины прежних квартир — считаем фид сломанным
MSK = dt.timezone(dt.timedelta(hours=3))
QUARTER = {'first': 1, 'second': 2, 'third': 3, 'fourth': 4}
DECOR = {'without': 'Без отделки', 'preFine': 'Предчистовая', 'fine': 'Чистовая отделка',
         'fineWithFurniture': 'Отделка с мебелью'}


def log(msg):
    print(f'[{dt.datetime.now(MSK):%H:%M:%S}] {msg}', flush=True)


def download():
    last = None
    for i in range(3):
        try:
            req = urllib.request.Request(FEED, headers={'User-Agent': 'prostor-catalog/1.0'})
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read(), r.headers.get('Last-Modified')
        except Exception as e:  # noqa: BLE001
            last = e
            time.sleep(5 * (i + 1))
    raise RuntimeError(f'Фид не скачался: {last}')


def https(u):
    return re.sub(r'^http://', 'https://', u or '') or None


def num(x, cast=float):
    try:
        return cast(float(x))
    except (TypeError, ValueError):
        return None


_sizes = None
_sizes_new = 0


def png_size(url):
    """Ширина и высота PNG по первым байтам файла; результат запоминается в imgsize.json."""
    global _sizes, _sizes_new
    if _sizes is None:
        try:
            with open(SIZES, encoding='utf-8') as fh:
                _sizes = json.load(fh)
        except (OSError, ValueError):
            _sizes = {}
    url = https(url)
    if url in _sizes:
        return tuple(_sizes[url])
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'prostor-catalog/1.0', 'Range': 'bytes=0-31'})
        with urllib.request.urlopen(req, timeout=30) as r:
            head = r.read(32)
        if head[:8] != b'\x89PNG\r\n\x1a\n':
            return None
        _sizes[url] = list(struct.unpack('>II', head[16:24]))
        _sizes_new += 1
        return tuple(_sizes[url])
    except Exception:  # noqa: BLE001 — не получилось: попробуем в следующий раз
        return None


def warm_sizes(raw):
    """Заранее узнаёт размеры всех новых PNG из фида параллельно (по одной картинке за раз это занимает минуты)."""
    png_size('http://x/')                                   # загрузить imgsize.json в память
    urls = {https(u) for u in re.findall(r'<FullUrl>([^<]+\.png)</FullUrl>', raw.decode('utf-8', 'ignore'), re.I)
            if '/files/orders/' in u}
    todo = [u for u in urls if u not in _sizes]
    log(f'Картинок в фиде: {len(urls)}, размеры неизвестны у {len(todo)}')
    if todo:
        with concurrent.futures.ThreadPoolExecutor(16) as pool:
            list(pool.map(png_size, todo))


def save_sizes():
    if _sizes_new:
        tmp = SIZES + '.tmp'
        with open(tmp, 'w', encoding='utf-8') as fh:
            json.dump(_sizes, fh, separators=(',', ':'), sort_keys=True)
        os.replace(tmp, SIZES)


# Исправления сроков сдачи, где фид ошибается: (начало названия корпуса, срок, год*10+квартал)
DEADLINE_FIX = [
    ('Парксайд, очередь 2', '3 кв. 2028', 20283),   # в фиде «2 кв. 2025» или пусто; по данным агентства (TrendAgent) — 3 кв. 2028
]


def canon_house(h):
    """ЛСР переименовывает корпуса Парксайда в фиде («2 очередь, корп. 1»). Приводим к одному виду:
    на эти названия завязаны сроки, планировки, фильтр очередей и сторис."""
    m = re.match(r'(\d) очередь, корп\. (\d)$', h)
    if m:
        return f'Парксайд, очередь {m[1]}, к. {m[2]}'
    if h == 'Красного Маяка, 26А (1 очередь)':
        return 'Парксайд, очередь 1, Красного Маяка, 26А'
    return h


def fix_deadline(f):
    for house, d, dk in DEADLINE_FIX:
        if f['h'].startswith(house):
            f['d'], f['dk'] = d, dk


# Типы квартир Парксайда, очередь 2 — как в TrendAgent (в фиде они идут обычными 1-, 2-, 3-комнатными):
# две студии, остальные 1- и 2-комнатные — евроформат, 3-комнатные от 88 м² — евро-3 (у них «4Е»), меньше — обычные 3-комнатные
PARKSIDE2_STUDIOS = {'8940014', '8940016'}      # 29,9 и 33,9 м²


def fix_type(f):
    if not f['h'].startswith('Парксайд, очередь 2'):
        return
    if f['id'] in PARKSIDE2_STUDIOS:
        f['r'], f['eu'] = 0, 0
    elif f['r'] in (1, 2):
        f['eu'] = 1
    elif f['r'] == 3:
        f['eu'] = 1 if (f['a'] or 0) >= 88 else 0


# Чужие планировки в фиде: на картинке другая квартира (проверено 03.12.2026 по подписи площади). Такую картинку не показываем.
# Как только ЛСР заменит картинку (ссылка станет другой), планировка появится сама.
BAD_PLANS = {
    '6435463': 'https://stat.jcat.ru/files/orders/2025-06/04/65b62ff6027954be098e85deea864369.png',   # Обручева 30, № 874: квартира 35,7 м², на картинке 2е 53,9 м²
    '6435396': 'https://stat.jcat.ru/files/orders/2026-03/02/e97a294ab0d9a2a11c3b17f150b8d217.png',   # Обручева 30, № 728: квартира 86,8 м², на картинке 2е 62,7 м²
}


def drop_bad_plan(f):
    url = BAD_PLANS.get(f['id'])
    if url and f.get('img') in (url, 'plans/' + hashlib.md5(url.encode()).hexdigest()[:16] + '.png'):
        f['img'] = None


# Фото ЖК, добавленные агентством вручную (лежат в lsr/photos-extra/), показываются после фото из фида
EXTRA_PHOTOS = {'Парксайд': ['photos-extra/parkside-1.jpg', 'photos-extra/parkside-2.jpg']}


# Планировки, поэтажные планы и вид из окон Парксайда, очередь 2 (в фиде их нет). Взяты из каталога агентства
# «Простор» (материалы застройщика, июль 2026): lsr/parkside2/. Ключ таблицы — «корпус:номер квартиры».
PARKSIDE2 = os.path.join(HERE, '..', 'parkside2', 'plans.json')
_p2 = None


def add_parkside2(f):
    global _p2
    if not f['h'].startswith('Парксайд, очередь 2'):
        return
    if _p2 is None:
        try:
            with open(PARKSIDE2, encoding='utf-8') as fh:
                _p2 = json.load(fh)
        except (OSError, ValueError):
            _p2 = {}
    x = _p2.get(f"{f['h'].rsplit('к.', 1)[-1].strip()}:{f['no']}")
    # подставляем, только если совпали этаж и площадь — чтобы не показать чужую квартиру
    if not x or x['fl'] != f['fl'] or abs(x['a'] - (f['a'] or 0)) > 1:
        return
    if not f.get('img') or f['img'].startswith('parkside2/'):
        f['img'] = x['img']
    if x.get('flp') and (not f.get('flp') or f['flp'].startswith('parkside2/')):
        f['flp'] = x['flp']
    f['view'] = {'лес': 'на парк', 'улица': 'на улицу'}.get(x['view'], 'на ' + x['view'])


def mirror_plan(url):
    """Путь к копии планировки на сайте (plans/<hash>.png), скачивает при первом обращении.
    Если не скачалась — оставляет исходную ссылку (попробуем в следующий раз)."""
    name = hashlib.md5(url.encode()).hexdigest()[:16] + '.png'
    path = os.path.join(PLANS, name)
    if os.path.exists(path):
        return 'plans/' + name
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'prostor-catalog/1.0'})
        with urllib.request.urlopen(req, timeout=20) as r:
            raw = r.read()
        if raw[:8] != b'\x89PNG\r\n\x1a\n' or raw[-8:-4] != b'IEND':    # не картинка или оборвалась
            return url
        with open(path + '.tmp', 'wb') as fh:
            fh.write(raw)
        os.replace(path + '.tmp', path)
        return 'plans/' + name
    except Exception:  # noqa: BLE001
        return url


def mirror_plans(flats):
    os.makedirs(PLANS, exist_ok=True)
    need = [f for f in flats if (f.get('img') or '').startswith('https://')]
    with concurrent.futures.ThreadPoolExecutor(8) as pool:
        for f, local in zip(need, pool.map(mirror_plan, [f['img'] for f in need])):
            f['img'] = local
    used = {f['img'][len('plans/'):] for f in flats if (f.get('img') or '').startswith('plans/')}
    for name in os.listdir(PLANS):          # планировки проданных квартир убираем
        if name not in used:
            os.remove(os.path.join(PLANS, name))


def extra_images(o, layout_url):
    """Картинки конкретной квартиры (лежат в /files/orders/, фото ЖК — в /images/).
    Поэтажный план помечен в фиде PhotoType=realtyFloorLayout. Схема расположения в доме —
    картинка без типа из той же загрузки (той же папки), что и планировка, и подходящего размера:
    в той же папке бывают ещё рекламные карточки ЛСР и рендеры дома."""
    folder = layout_url.rsplit('/', 1)[0] if layout_url else ''
    flp = sch = None
    for ph in o.findall('Photos/PhotoSchema'):
        u = ph.findtext('FullUrl') or ''
        if '/files/orders/' not in u or u == layout_url:
            continue
        if ph.findtext('PhotoType') == 'realtyFloorLayout':
            flp = flp or https(u)
        elif not sch and folder and u.rsplit('/', 1)[0] == folder and u.lower().endswith('.png') \
                and png_size(u) in SCHEME_SIZES:
            sch = https(u)
    return flp, sch


def light_photo(url):
    """Возвращает путь к облегчённой копии фото (photos/<hash>.jpg), создаёт её при первом обращении.
    Если Pillow не установлен или фото не скачалось — оставляет исходную ссылку."""
    name = hashlib.md5(url.encode()).hexdigest()[:16] + '.jpg'
    path = os.path.join(PHOTOS, name)
    if os.path.exists(path):
        return 'photos/' + name
    try:
        from PIL import Image
        req = urllib.request.Request(url, headers={'User-Agent': 'prostor-catalog/1.0'})
        with urllib.request.urlopen(req, timeout=120) as r:
            im = Image.open(io.BytesIO(r.read()))
        im = im.convert('RGB')
        im.thumbnail((PHOTO_MAX, PHOTO_MAX), Image.LANCZOS)
        os.makedirs(PHOTOS, exist_ok=True)
        im.save(path + '.tmp', 'JPEG', quality=82, optimize=True, progressive=True)
        os.replace(path + '.tmp', path)
        return 'photos/' + name
    except Exception as e:  # noqa: BLE001
        print(f'Фото не облегчено ({e}): {url}')
        return url


def parse(raw):
    root = ET.fromstring(raw)
    flats, proj = {}, collections.defaultdict(lambda: {'n': 0, 'lat': [], 'lng': [], 'metro': collections.Counter(),
                                                       'addr': collections.Counter(),
                                                       'photos': collections.Counter()})
    for o in root.iter('object'):
        fid = o.findtext('ExternalId')
        pid = o.findtext('JKSchema/Id')
        if not fid or not pid:
            continue
        price = num(o.findtext('BargainTerms/Price'), int)
        if not price:
            continue
        rooms = num(o.findtext('FlatRoomsCount'), int)
        ftype = o.findtext('JKSchema/House/Flat/FlatType') or ''
        studio = rooms == 9 or ftype.startswith('Студия')
        q = QUARTER.get(o.findtext('Building/Deadline/Quarter'))
        y = o.findtext('Building/Deadline/Year')
        desc = o.findtext('Description') or ''
        lay = o.find('LayoutPhoto/FullUrl')
        flp, sch = extra_images(o, lay.text if lay is not None else '')
        if lay is not None and (lay.text or '').lower().endswith('.png') and png_size(lay.text) in PROMO_SIZES:
            lay = None          # вместо планировки прислали рекламную карточку
        f = {
            'id': fid,
            'p': pid,
            'h': (o.findtext('JKSchema/House/Name') or '').strip(),
            's': o.findtext('JKSchema/House/Flat/SectionNumber') or '',
            'no': o.findtext('JKSchema/House/Flat/FlatNumber') or '',
            'fl': num(o.findtext('FloorNumber'), int),
            'ff': num(o.findtext('Building/FloorsCount'), int),
            'r': 0 if studio else rooms,
            'eu': 1 if 'евро' in ftype.lower() or o.findtext('IsEuroFlat') == 'true' else 0,
            'a': num(o.findtext('TotalArea')),
            'la': num(o.findtext('LivingArea')),
            'ka': num(o.findtext('KitchenArea')),
            'pr': price,
            'mp': num(o.findtext('BargainTerms/AdditionalPrices/Option1/Price'), int),
            'dec': DECOR.get(o.findtext('Decoration'), o.findtext('Decoration') or ''),
            'ch': num(o.findtext('Building/CeilingHeight')),
            'd': f'{q} кв. {y}' if q and y else (y or ''),
            'dk': int(y) * 10 + q if q and y and y.isdigit() else 0,
            'img': https(lay.text) if lay is not None else None,
            'ap': 1 if o.findtext('IsApartments') == 'true' else 0,
            'ph': 1 if o.findtext('IsPenthouse') == 'true' else 0,
        }
        if flp:
            f['flp'] = flp      # поэтажный план с выделенной квартирой
        if sch:
            f['sch'] = sch      # схема: где квартира в доме / секции
        flats[fid] = f
        P = proj[pid]
        P['name'] = (o.findtext('JKSchema/Name') or '').strip()
        P['n'] += 1
        P['lat'].append(num(o.findtext('Coordinates/Lat')))
        P['lng'].append(num(o.findtext('Coordinates/Lng')))
        P['addr'][o.findtext('Address') or ''] += 1
        for m in re.findall(r'от м\. ([А-ЯЁ][^.,\n]+)', desc):
            P['metro'][m.strip()] += 1
        for ph in o.findall('Photos/PhotoSchema/FullUrl'):
            if ph.text and '/images/' in ph.text:
                P['photos'][https(ph.text)] += 1
    projects = []
    for pid, P in proj.items():
        lat = sorted(x for x in P['lat'] if x)
        lng = sorted(x for x in P['lng'] if x)
        projects.append({
            'id': pid, 'name': P['name'],
            'addr': P['addr'].most_common(1)[0][0],
            'lat': lat[len(lat) // 2] if lat else None, 'lng': lng[len(lng) // 2] if lng else None,
            'metro': P['metro'].most_common(1)[0][0] if P['metro'] else '',
            'photos': [light_photo(u) for u, c in P['photos'].most_common(8) if c >= P['n'] * 0.3],
        })
    return flats, projects


def main():
    if len(sys.argv) > 1:
        with open(sys.argv[1], 'rb') as fh:
            raw, modified = fh.read(), None
    else:
        log('Скачиваю фид')
        raw, modified = download()
    log(f'Фид получен: {len(raw)} байт')
    warm_sizes(raw)
    fresh, projects = parse(raw)
    log(f'Разобрано квартир: {len(fresh)}')
    save_sizes()
    if not fresh:
        sys.exit('Фид пустой — файл не меняю')

    old = {}
    old_projects = []
    if os.path.exists(OUT):
        with open(OUT, encoding='utf-8') as fh:
            prev = json.load(fh)
        old = {f['id']: f for f in prev.get('flats', [])}
        old_projects = prev.get('projects', [])
        on_sale_before = sum(1 for f in old.values() if not f.get('bk'))
        if on_sale_before and len(fresh) < on_sale_before * MIN_SHARE:
            sys.exit(f'В фиде {len(fresh)} квартир, было {on_sale_before} — похоже на сбой фида, файл не меняю')

    now = dt.datetime.now(MSK)
    now_s = now.isoformat(timespec='seconds')
    cutoff = now - dt.timedelta(days=HOLD_DAYS)
    out, gone, back = [], 0, 0
    for fid, f in fresh.items():
        prev = old.get(fid)
        if prev and prev.get('bk'):
            back += 1
        f['since'] = (prev or {}).get('since') or now_s   # когда впервые появилась в продаже
        out.append(f)
    for fid, f in old.items():
        if fid in fresh:
            continue
        bk = f.get('bk') or now_s
        if dt.datetime.fromisoformat(bk) < cutoff:
            continue
        if not f.get('bk'):
            gone += 1
        if f.get('sch'):                                 # у брони данные старые — тоже убираем рекламную карточку вместо схемы
            size = png_size(f['sch'])
            if size and size not in SCHEME_SIZES:
                del f['sch']
        f['bk'] = bk
        out.append(f)

    save_sizes()
    # ЖК, у которых сегодня нет квартир в фиде, но есть брони, оставляем
    pids = {p['id'] for p in projects}
    projects += [p for p in old_projects if p['id'] not in pids and any(f['p'] == p['id'] for f in out)]

    for f in out:                    # и свежие квартиры, и брони
        f['h'] = canon_house(f['h'])
        fix_deadline(f)
        fix_type(f)
        add_parkside2(f)
        drop_bad_plan(f)
    log('Копирую планировки')
    mirror_plans(out)
    log('Планировки готовы')
    for p in projects:
        own = EXTRA_PHOTOS.get(p['name'], [])
        p['photos'] = [u for u in p['photos'] if u not in own] + own
    out.sort(key=lambda f: (f['p'], f['pr']))
    data = {
        'updated': now_s,
        'feed_modified': modified,
        'projects': sorted(projects, key=lambda p: -sum(1 for f in out if f['p'] == p['id'] and not f.get('bk'))),
        'flats': out,
    }
    # Не переписываем файл, если по квартирам ничего не изменилось (кроме времени проверки)
    if os.path.exists(OUT):
        with open(OUT, encoding='utf-8') as fh:
            prev = json.load(fh)
        if prev.get('flats') == json.loads(json.dumps(out, ensure_ascii=False)) and prev.get('projects') == data['projects']:
            print('Изменений нет')
            return
    tmp = OUT + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(',', ':'))
    os.replace(tmp, OUT)
    print(f'В продаже {len(fresh)}, новых броней {gone}, вернулись в продажу {back}, '
          f'всего в брони {sum(1 for f in out if f.get("bk"))}')


if __name__ == '__main__':
    main()
