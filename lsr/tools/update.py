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
import datetime as dt
import hashlib
import io
import json
import os
import re
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET

FEED = 'https://xml.jcat.ru/f/cian/cbf6e284/6a54c6ece4761/'
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'flats.json')
PHOTOS = os.path.join(HERE, '..', 'photos')   # облегчённые копии фото ЖК (оригиналы в фиде весят до 20 МБ)
PHOTO_MAX = 2000                               # px по длинной стороне
HOLD_DAYS = 10          # сколько дней держать пропавшую квартиру как «Бронь»
MIN_SHARE = 0.5         # если в фиде меньше половины прежних квартир — считаем фид сломанным
MSK = dt.timezone(dt.timedelta(hours=3))
QUARTER = {'first': 1, 'second': 2, 'third': 3, 'fourth': 4}
DECOR = {'without': 'Без отделки', 'preFine': 'Предчистовая', 'fine': 'Чистовая отделка',
         'fineWithFurniture': 'Отделка с мебелью'}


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


def extra_images(o, layout_url):
    """Картинки конкретной квартиры (лежат в /files/orders/, фото ЖК — в /images/).
    Поэтажный план помечен в фиде PhotoType=realtyFloorLayout. Схема расположения в доме —
    картинка без типа из той же загрузки (той же папки), что и планировка квартиры."""
    folder = layout_url.rsplit('/', 1)[0] if layout_url else ''
    flp = sch = None
    for ph in o.findall('Photos/PhotoSchema'):
        u = ph.findtext('FullUrl') or ''
        if '/files/orders/' not in u or u == layout_url:
            continue
        if ph.findtext('PhotoType') == 'realtyFloorLayout':
            flp = flp or https(u)
        elif folder and u.rsplit('/', 1)[0] == folder and u.lower().endswith('.png'):
            sch = sch or https(u)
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
        raw, modified = download()
    fresh, projects = parse(raw)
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
        f['bk'] = bk
        out.append(f)

    # ЖК, у которых сегодня нет квартир в фиде, но есть брони, оставляем
    pids = {p['id'] for p in projects}
    projects += [p for p in old_projects if p['id'] not in pids and any(f['p'] == p['id'] for f in out)]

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
