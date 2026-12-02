/* PDF-предложение по квартире (A4) и макет для сторис 9:16.
   Всё рисуется в браузере на canvas: планировки с stat.jcat.ru отдаются с CORS, поэтому их можно класть в файл.
   Использует общие функции страницы: PRJ, CONFIG, DATA, fmt, rooms, area, due, discLabel, ruleFor, monthWord. */

const SH = {
  blue: '#1879d4', blueDark: '#0f5fa8', blueSoft: '#ddebf8', ink: '#012e45', muted: '#536774', line: '#dce5ec',
  surface: '#f5f7fb', accent: '#f89332', accentSoft: '#fee9d6', accentInk: '#c2620a', red: '#d6153c', white: '#fff',
  font: '"Lato","Trebuchet MS",Arial,sans-serif'
};

/* ---------- расчёты ---------- */
function mortgagePlans(f) {
  const M = CONFIG.mortgage; if (!M) return [];
  const loan = Math.round(f.fp * (1 - M.down / 100));
  return M.programs.map(pr => {
    const r = pr.rate / 100 / 12, n = (pr.years || M.years) * 12;
    const pay = r ? loan * r / (1 - Math.pow(1 + r, -n)) : loan / n;
    return {name: pr.name, note: pr.note || '', rate: pr.rate, years: pr.years || M.years, down: Math.round(f.fp * M.down / 100), downPct: M.down, loan, pay: Math.round(pay)};
  });
}
function installmentPlan(f) {
  const r = ruleFor(CONFIG.installments, f); if (!r) return null;
  const now = Math.round(f.fp * r.first / 100);
  const d = new Date(); d.setMonth(d.getMonth() + r.months);
  return {first: r.first, months: r.months, now, rest: f.fp - now, date: d.toLocaleDateString('ru-RU', {day: '2-digit', month: '2-digit', year: 'numeric'})};
}
const fmtMln = n => (n / 1e6).toLocaleString('ru-RU', {maximumFractionDigits: 2}) + ' млн ₽';
const flatUrl = f => location.origin + location.pathname + '#kv-' + f.id;
const fileBase = f => `${PRJ[f.p].name} ${rooms(f)} ${String(f.a).replace('.', ',')} м2 ID${f.id}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, '_');

/* ---------- утилиты рисования ---------- */
function loadImg(src) {
  return new Promise(res => {
    if (!src) return res(null);
    const im = new Image(); im.crossOrigin = 'anonymous';
    im.onload = () => res(im); im.onerror = () => res(null);
    // свой ключ кэша для каждого сайта: иначе браузер может подставить копию без нужного CORS-заголовка
    im.src = src + (src.includes('?') ? '&' : '?') + 'cors=' + encodeURIComponent(location.host);
  });
}
function rr(c, x, y, w, h, r, fill, stroke) {
  c.beginPath(); c.roundRect(x, y, w, h, r);
  if (fill) { c.fillStyle = fill; c.fill(); }
  if (stroke) { c.strokeStyle = stroke; c.lineWidth = 1.5; c.stroke(); }
}
function font(c, size, weight = 400) { c.font = `${weight} ${size}px ${SH.font}`; }
function text(c, s, x, y, {size = 16, weight = 400, color = SH.ink, align = 'left', max} = {}) {
  font(c, size, weight); c.fillStyle = color; c.textAlign = align; c.textBaseline = 'alphabetic';
  if (max) while (c.measureText(s).width > max && size > 8) { size -= 1; font(c, size, weight); }   // уменьшаем, но не обрезаем
  c.fillText(s, x, y); return c.measureText(s).width;
}
function wrap(c, s, x, y, w, lh, opts = {}) {
  font(c, opts.size || 16, opts.weight || 400);
  const words = s.split(' '); let line = '', yy = y;
  for (const wd of words) {
    const t = line ? line + ' ' + wd : wd;
    if (c.measureText(t).width > w && line) { text(c, line, x, yy, opts); line = wd; yy += lh; } else line = t;
  }
  if (line) text(c, line, x, yy, opts);
  return yy;
}
function strike(c, x, y, w, size, color) { c.strokeStyle = color; c.lineWidth = Math.max(1.2, size / 14); c.beginPath(); c.moveTo(x, y - size * 0.33); c.lineTo(x + w, y - size * 0.33); c.stroke(); }
function contain(c, im, x, y, w, h) {
  if (!im) return;
  const k = Math.min(w / im.naturalWidth, h / im.naturalHeight);
  const iw = im.naturalWidth * k, ih = im.naturalHeight * k;
  c.imageSmoothingQuality = 'high';
  c.drawImage(im, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih);
}
// обрезаем белые поля вокруг планировки, чтобы она была крупнее
function trimWhite(im) {
  if (!im) return null;
  try {
    const w = im.naturalWidth, h = im.naturalHeight, t = document.createElement('canvas'); t.width = w; t.height = h;
    const x = t.getContext('2d'); x.drawImage(im, 0, 0);
    const d = x.getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
      const i = (yy * w + xx) * 4;
      if (d[i + 3] > 20 && (d[i] < 235 || d[i + 1] < 235 || d[i + 2] < 235)) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy; }
    }
    if (x1 < 0) return im;
    const pad = Math.round(Math.max(w, h) * 0.015);
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
    const o = document.createElement('canvas'); o.width = x1 - x0 + 1; o.height = y1 - y0 + 1;
    const ox = o.getContext('2d'); ox.fillStyle = '#fff'; ox.fillRect(0, 0, o.width, o.height); ox.drawImage(t, -x0, -y0);
    o.naturalWidth = o.width; o.naturalHeight = o.height;
    return o;
  } catch (e) { return im; }
}
async function fontsReady() {
  try { await Promise.all(['400', '700', '900'].map(w => document.fonts.load(`${w} 20px Lato`, 'АаЯя₽'))); } catch (e) { /* шрифт по умолчанию */ }
}
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.append(s); });
}
function download(blob, name) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
// стили окна предпросмотра сторис
document.head.insertAdjacentHTML('beforeend', `<style>
.sp{position:fixed;inset:0;z-index:2000;background:rgba(1,46,69,.72);display:flex;align-items:center;justify-content:center;padding:16px}
.sp-box{display:flex;flex-direction:column;align-items:center;gap:12px;max-height:100%}
.sp-box img{height:min(calc(100vh - 150px),900px);max-width:calc(100vw - 32px);aspect-ratio:9/16;object-fit:contain;border-radius:18px;box-shadow:0 20px 60px rgba(0,0,0,.35);background:#fff}
.sp-bar{display:flex;gap:8px;flex-wrap:wrap;justify-content:center}
.sp-bar button{border:0;border-radius:14px;padding:11px 18px;font-weight:700;font-size:15px;white-space:nowrap}
.sp-main{background:var(--accent);color:#fff}
.sp-soft{background:#fff;color:var(--ink)}
.sp-hint{color:#e3effb;font-size:13px;text-align:center}
</style>`);

/* ---------- PDF: страница A4 ---------- */
async function makePdf(f) {
  await fontsReady();
  const p = PRJ[f.p];
  const [rawPlan, logo] = await Promise.all([loadImg(f.img), loadImg('prostor-logo.webp')]);
  const plan = trimWhite(rawPlan);
  const W = 595, H = 842, S = 3;                    // A4 в пунктах, рисуем в 3× для чёткости
  const cv = document.createElement('canvas'); cv.width = W * S; cv.height = H * S;
  const c = cv.getContext('2d'); c.scale(S, S);
  c.fillStyle = SH.white; c.fillRect(0, 0, W, H);
  const M = 32;

  // шапка
  if (logo) contain(c, logo, M, 22, 150, 40);
  text(c, 'Предложение по квартире', W - M, 38, {size: 11, weight: 700, color: SH.blue, align: 'right'});
  text(c, 'от ' + new Date().toLocaleDateString('ru-RU'), W - M, 54, {size: 10, color: SH.muted, align: 'right'});
  c.fillStyle = SH.line; c.fillRect(M, 72, W - 2 * M, 1);

  // заголовок
  text(c, `${p.name} · ${f.h}${f.s ? ', секция ' + f.s : ''}`, M, 98, {size: 11, weight: 700, color: SH.blue, max: W - 2 * M});
  text(c, `${rooms(f)}, ${area(f.a)}`, M, 128, {size: 26, weight: 900});
  let bx = W - M;
  if (f.bk) { font(c, 11, 900); const w = c.measureText('БРОНЬ').width + 20; rr(c, bx - w, 108, w, 24, 12, SH.red); text(c, 'БРОНЬ', bx - w / 2, 124, {size: 11, weight: 900, color: SH.white, align: 'center'}); }
  else if (f.steps.length) { const s = (f.steps.length > 1 ? 'Скидка ' : (f.steps[0].label || 'Скидка') + ' ') + discLabel(f); font(c, 11, 900); const w = c.measureText(s).width + 22; rr(c, bx - w, 108, w, 24, 12, SH.accentSoft); text(c, s, bx - w / 2, 124, {size: 11, weight: 900, color: SH.accentInk, align: 'center'}); }

  // планировка + характеристики
  const top = 146, ph = 330, pw = 330;
  rr(c, M, top, pw, ph, 16, SH.surface);
  if (plan) { c.save(); c.globalCompositeOperation = 'multiply'; contain(c, plan, M + 14, top + 14, pw - 28, ph - 28); c.restore(); }
  else text(c, 'Планировки нет в фиде', M + pw / 2, top + ph / 2, {size: 12, color: SH.muted, align: 'center'});

  const fx = M + pw + 14, fw = W - M - fx;
  const facts = [
    ['Общая площадь', area(f.a)], ['Жилая', f.la ? area(f.la) : ''], ['Кухня', f.ka ? area(f.ka) : ''],
    ['Этаж', `${f.fl}${f.ff ? ' из ' + f.ff : ''}`], ['Срок сдачи', due(f)], ['Отделка', f.dec],
    ['Потолки', f.ch ? f.ch.toLocaleString('ru-RU') + ' м' : ''], ['№ квартиры', f.no], ['Метро', p.metro],
  ].filter(x => x[1]);
  const rowH = Math.min(36, (ph - 8) / facts.length);
  facts.forEach(([k, v], i) => {
    const y = top + i * rowH;
    text(c, k, fx, y + 14, {size: 9.5, color: SH.muted});
    text(c, String(v), fx, y + 28, {size: 12.5, weight: 700, max: fw});
    if (i < facts.length - 1) { c.fillStyle = SH.line; c.fillRect(fx, y + rowH - 2, fw, 1); }
  });
  wrap(c, p.addr, M, top + ph + 18, W - 2 * M, 13, {size: 9.5, color: SH.muted});

  // цена
  let y = top + ph + 34;
  const hasBase = f.mp && f.mp > f.pr;
  const lines = [];
  if (hasBase) lines.push(['Базовая цена сайта', fmt(f.mp), 'strike']);
  lines.push([`Цена на сайте${hasBase ? ' (спецпредложение)' : ''}`, fmt(f.pr)]);
  f.steps.forEach((s, i) => {
    lines.push([s.label ? `${s.label} ${s.pct}%` : i ? `Ещё скидка ${s.pct}%` : `Доп. скидка застройщика ${s.pct}%`, '−' + fmt(s.cut), 'disc']);
  });
  const lw = 300;
  lines.forEach(([k, v, kind], i) => {
    const yy = y + i * 19;
    text(c, k, M, yy, {size: 11, color: kind === 'disc' ? SH.accentInk : SH.muted, weight: kind === 'disc' ? 700 : 400});
    const w = text(c, v, M + lw, yy, {size: 11, weight: 700, color: kind === 'disc' ? SH.accentInk : kind === 'strike' ? SH.muted : SH.ink, align: 'right'});
    if (kind === 'strike') strike(c, M + lw - w, yy, w, 11, SH.muted);
  });
  // итог
  const tx = M + lw + 16, tw = W - M - tx, th = Math.max(86, lines.length * 19 + 8);
  rr(c, tx, y - 16, tw, th, 16, SH.blue);
  text(c, f.steps.length ? 'Итоговая цена со скидкой' : 'Цена квартиры', tx + 16, y + 4, {size: 10, color: '#d6e8fa'});
  text(c, fmt(f.fp), tx + 16, y + 34, {size: 24, weight: 900, color: SH.white, max: tw - 32});
  text(c, fmt(f.fp / f.a) + ' за м²', tx + 16, y + 52, {size: 10, color: '#d6e8fa'});
  if (hasBase && f.mp > f.fp) text(c, `выгода ${fmt(f.mp - f.fp)} (−${Math.round((1 - f.fp / f.mp) * 100)}%)`, tx + 16, y + 67, {size: 10, weight: 700, color: SH.white, max: tw - 32});
  y += Math.max(lines.length * 19, th - 16) + 14;

  // способы покупки
  text(c, 'Как купить', M, y + 4, {size: 15, weight: 900});
  y += 16;
  const cw = (W - 2 * M - 14) / 2, ch = H - 64 - y;
  // ипотека
  rr(c, M, y, cw, ch, 16, SH.blueSoft);
  text(c, 'В ипотеку', M + 16, y + 24, {size: 13, weight: 900, color: SH.blueDark});
  const mp = mortgagePlans(f);
  if (mp.length) {
    text(c, `Взнос ${mp[0].downPct}% — ${fmt(mp[0].down)}, кредит ${fmt(mp[0].loan)}`, M + 16, y + 42, {size: 9.5, color: SH.muted, max: cw - 32});
    const rowH2 = Math.min(44, (ch - 64) / mp.length);
    mp.forEach((m, i) => {
      const yy = y + 52 + i * rowH2;
      rr(c, M + 10, yy, cw - 20, rowH2 - 6, 10, SH.white);
      text(c, `${m.name} · ${m.rate.toLocaleString('ru-RU')}%`, M + 20, yy + 15, {size: 10, weight: 700, max: cw - 40});
      text(c, `на ${m.years} лет${m.note ? ' · ' + m.note : ''}`, M + 20, yy + 28, {size: 8.5, color: SH.muted, max: cw - 130});
      text(c, fmt(m.pay), M + cw - 20, yy + 18, {size: 12, weight: 900, color: SH.blueDark, align: 'right'});
      text(c, 'в месяц', M + cw - 20, yy + 30, {size: 8.5, color: SH.muted, align: 'right'});
    });
  } else wrap(c, 'Расчёт ипотеки — по запросу у менеджера.', M + 16, y + 46, cw - 32, 13, {size: 10, color: SH.muted});
  // рассрочка
  const ix = M + cw + 14;
  rr(c, ix, y, cw, ch, 16, SH.accentSoft);
  text(c, 'В рассрочку', ix + 16, y + 24, {size: 13, weight: 900, color: SH.accentInk});
  const ip = installmentPlan(f);
  if (ip) {
    text(c, `${ip.first}% / ${100 - ip.first}% на ${ip.months} ${monthWord(ip.months)}, без удорожания`, ix + 16, y + 42, {size: 9.5, color: SH.muted, max: cw - 32});
    [[`Сейчас · ${ip.first}%`, fmt(ip.now)], [`Через ${ip.months} ${monthWord(ip.months)} · ${100 - ip.first}%`, fmt(ip.rest)]].forEach(([k, v], i) => {
      const yy = y + 52 + i * 40;
      rr(c, ix + 10, yy, cw - 20, 34, 10, SH.white);
      text(c, k, ix + 20, yy + 21, {size: 10, weight: 700, max: cw - 130});
      text(c, v, ix + cw - 20, yy + 22, {size: 12, weight: 900, color: SH.accentInk, align: 'right'});
    });
    wrap(c, `Остаток одним платежом, ориентир ${ip.date} при брони сегодня. Итого ${fmt(f.fp)} — как при 100% оплате.`, ix + 16, y + 142, cw - 32, 12, {size: 8.5, color: SH.muted});
  } else wrap(c, CONFIG.installmentText || 'Условия рассрочки застройщика — по запросу у менеджера «Простор Недвижимость».', ix + 16, y + 46, cw - 32, 14, {size: 10, color: SH.muted});

  // подвал
  c.fillStyle = SH.line; c.fillRect(M, H - 46, W - 2 * M, 1);
  wrap(c, `Цены и наличие — по данным застройщика на ${new Date(DATA.updated).toLocaleString('ru-RU', {day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'})}. Не является публичной офертой. Платёж по ипотеке — ориентировочный, итоговые условия определяет банк. ID квартиры ${f.id}.`, M, H - 32, W - 2 * M, 11, {size: 8, color: SH.muted});

  if (!window.jspdf) await loadScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js');
  const doc = new window.jspdf.jsPDF({unit: 'pt', format: 'a4', compress: true});
  doc.addImage(cv.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, W, H);
  doc.link(M, 92, W - 2 * M, 40, {url: flatUrl(f)});

  // страница 2: поэтажный план и расположение в доме (если есть в фиде)
  const extra = (await Promise.all([[f.flp, 'Поэтажный план'], [f.sch, 'Расположение в доме']].filter(x => x[0])
    .map(async ([u, t]) => [trimWhite(await loadImg(u)), t]))).filter(x => x[0]);
  if (extra.length) {
    const c2v = document.createElement('canvas'); c2v.width = W * S; c2v.height = H * S;
    const c2 = c2v.getContext('2d'); c2.scale(S, S); c2.fillStyle = SH.white; c2.fillRect(0, 0, W, H);
    if (logo) contain(c2, logo, M, 22, 150, 40);
    text(c2, `${p.name} · ${rooms(f)}, ${area(f.a)} · этаж ${f.fl}`, W - M, 46, {size: 11, weight: 700, color: SH.blue, align: 'right', max: W - 2 * M - 170});
    c2.fillStyle = SH.line; c2.fillRect(M, 72, W - 2 * M, 1);
    const bh = (H - 72 - 60 - (extra.length - 1) * 18) / extra.length;
    extra.forEach(([im, t], i) => {
      const yy = 92 + i * (bh + 18);
      text(c2, t, M, yy + 8, {size: 15, weight: 900});
      if (t === 'Поэтажный план') text(c2, 'квартира выделена цветом', W - M, yy + 8, {size: 10, color: SH.muted, align: 'right'});
      rr(c2, M, yy + 18, W - 2 * M, bh - 30, 16, SH.surface);
      c2.save(); c2.globalCompositeOperation = 'multiply'; contain(c2, im, M + 16, yy + 34, W - 2 * M - 32, bh - 62); c2.restore();
    });
    text(c2, `ID квартиры ${f.id} · ${flatUrl(f)}`, M, H - 30, {size: 8, color: SH.muted, max: W - 2 * M});
    doc.addPage('a4', 'p');
    doc.addImage(c2v.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, W, H);
  }
  doc.setProperties({title: `${p.name} — ${rooms(f)}, ${area(f.a)}`, author: 'Простор Недвижимость'});
  doc.save(fileBase(f) + '.pdf');
}

/* ---------- Сторис 1080×1920 (в стиле макета «Простор»: светлый фон, синий заголовок, персиковые плашки) ---------- */
const ST = {blue: '#0d55b3', ink: '#0b2a4a', peach: '#fde4cc', peachLine: '#f6c89c', orange: '#f28a2e', strikeRed: '#e0262f'};

// главное преимущество — заголовок над планировкой
function storyHeadline(f, p) {
  if (f.dk && f.dk < NOWQ) return 'КВАРТИРА В ГОТОВОМ ДОМЕ!';
  if (f.steps.length) return `СКИДКА ${discLabel(f).replace(' и ', ' + ')} В ЖК ${p.name.toUpperCase()}!`;
  return `${rooms(f).toUpperCase()} В ЖК ${p.name.toUpperCase()}`;
}
// второе преимущество — персиковая плашка под ценой
function storyPerk(f) {
  if (f.dk && f.dk < NOWQ) return 'КЛЮЧИ СРАЗУ';
  const ip = installmentPlan(f); if (ip) return `РАССРОЧКА ${ip.first}/${100 - ip.first}`;
  const mp = mortgagePlans(f)[0]; if (mp) return `ИПОТЕКА ОТ ${(Math.round(mp.pay / 1000)).toLocaleString('ru-RU')} ТЫС/МЕС`;
  return `СДАЧА ${f.d.toUpperCase()}`;
}
// подбираем размер шрифта, чтобы строки влезли по ширине; не больше 2 строк
function fitLines(c, s, maxW, maxSize, weight) {
  const words = s.split(' ');
  for (let size = maxSize; size > 30; size -= 2) {
    font(c, size, weight);
    if (c.measureText(s).width <= maxW) return {size, lines: [s]};
    let best = null;
    for (let i = 1; i < words.length; i++) {
      const l1 = words.slice(0, i).join(' '), l2 = words.slice(i).join(' ');
      const w = Math.max(c.measureText(l1).width, c.measureText(l2).width);
      if (w <= maxW && (!best || w < best.w)) best = {w, lines: [l1, l2]};
    }
    if (best) return {size, lines: best.lines};
  }
  return {size: 30, lines: [s]};
}
function shadowCard(c, x, y, w, h, r, fill, stroke) {
  c.save(); c.shadowColor = 'rgba(11,42,74,.14)'; c.shadowBlur = 40; c.shadowOffsetY = 12;
  rr(c, x, y, w, h, r, fill); c.restore();
  if (stroke) rr(c, x, y, w, h, r, null, stroke);
}
function iconMetro(c, x, y, s) {   // красная «М» в круге
  c.save(); c.fillStyle = '#e42313'; c.beginPath(); c.arc(x + s / 2, y + s / 2, s / 2, 0, Math.PI * 2); c.fill();
  text(c, 'М', x + s / 2, y + s * 0.7, {size: s * 0.58, weight: 900, color: '#fff', align: 'center'}); c.restore();
}
function iconHouse(c, x, y, s) {   // дом линиями в цвет бренда
  c.save(); c.strokeStyle = ST.blue; c.lineWidth = s * 0.07; c.lineJoin = 'round'; c.beginPath();
  c.moveTo(x + s * .1, y + s * .48); c.lineTo(x + s * .5, y + s * .12); c.lineTo(x + s * .9, y + s * .48);
  c.moveTo(x + s * .2, y + s * .4); c.lineTo(x + s * .2, y + s * .9); c.lineTo(x + s * .8, y + s * .9); c.lineTo(x + s * .8, y + s * .4);
  c.rect(x + s * .42, y + s * .62, s * .16, s * .28); c.stroke(); c.restore();
}

async function makeStory(f) {
  await fontsReady();
  const p = PRJ[f.p];
  const [rawPlan, logo, photo] = await Promise.all([loadImg(f.img), loadImg('prostor-logo.webp'), loadImg(p.photos[0])]);
  const plan = trimWhite(rawPlan);
  const W = 1080, H = 1920, cx = W / 2;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d');

  // фон: фото ЖК, сильно высветленное
  c.fillStyle = '#f4f7fb'; c.fillRect(0, 0, W, H);
  if (photo) {
    const k = Math.max(W / photo.naturalWidth, H / photo.naturalHeight);
    c.save(); c.filter = 'blur(3px)'; c.drawImage(photo, (W - photo.naturalWidth * k) / 2, (H - photo.naturalHeight * k) / 2, photo.naturalWidth * k, photo.naturalHeight * k); c.restore();
  }
  const g = c.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, 'rgba(255,255,255,.72)'); g.addColorStop(.45, 'rgba(255,255,255,.82)'); g.addColorStop(1, 'rgba(255,255,255,.95)');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
  const side = c.createLinearGradient(0, 0, W, 0);   // середина светлее, края с фото видны
  side.addColorStop(0, 'rgba(255,255,255,0)'); side.addColorStop(.25, 'rgba(255,255,255,.55)'); side.addColorStop(.75, 'rgba(255,255,255,.55)'); side.addColorStop(1, 'rgba(255,255,255,0)');
  c.fillStyle = side; c.fillRect(0, 0, W, H);

  // логотип
  if (logo) contain(c, logo, cx - 180, 46, 360, 100);

  // заголовок-преимущество
  const hl = fitLines(c, storyHeadline(f, p), W - 110, 128, 900);
  const lh = hl.size * 1.02;
  hl.lines.forEach((l, i) => text(c, l, cx, 168 + hl.size * 0.82 + i * lh, {size: hl.size, weight: 900, color: ST.blue, align: 'center'}));
  let y = 168 + hl.lines.length * lh + 26;

  // планировка
  const old = f.fp < f.pr ? f.pr : (f.mp && f.mp > f.fp ? f.mp : null);
  const below = 36 + (old ? 128 : 0) + 264 + 132 + 64 + 34 + 140 + 40;     // всё, что ниже планировки
  const pw = 820, ph = Math.max(420, Math.min(760, H - y - below));
  shadowCard(c, cx - pw / 2, y, pw, ph, 36, '#fff');
  if (plan) contain(c, plan, cx - pw / 2 + 30, y + 30, pw - 60, ph - 60);
  else text(c, 'Планировка по запросу', cx, y + ph / 2, {size: 40, color: SH.muted, align: 'center'});
  const tag = `${rooms(f)} · ${area(f.a)} · этаж ${f.fl}`;
  font(c, 30, 700); const tw = c.measureText(tag).width + 44;
  rr(c, cx - pw / 2 + 24, y + ph - 70, tw, 50, 25, 'rgba(11,42,74,.82)');
  text(c, tag, cx - pw / 2 + 46, y + ph - 34, {size: 30, weight: 700, color: '#fff'});
  if (f.bk) { rr(c, cx + pw / 2 - 220, y + 24, 196, 64, 32, SH.red); text(c, 'БРОНЬ', cx + pw / 2 - 122, y + 68, {size: 34, weight: 900, color: '#fff', align: 'center'}); }
  y += ph + 36;

  // цена застройщика (зачёркнута) и цена с нашей скидкой
  const bw = 940, bx = cx - bw / 2;
  if (old) {
    shadowCard(c, bx + 20, y, bw - 40, 150, 32, '#fff', SH.line);
    const l1 = f.steps.length ? 'Стоимость на сайте' : 'Базовая цена', l2 = 'застройщика';
    text(c, l1, bx + 66, y + 66, {size: 36, weight: 700, color: ST.ink});
    text(c, l2, bx + 66, y + 108, {size: 36, weight: 700, color: ST.ink});
    c.fillStyle = ST.orange; c.fillRect(cx + 10, y + 40, 5, 70);
    const ow = text(c, fmt(old), bx + bw - 66, y + 92, {size: 52, weight: 700, color: ST.ink, align: 'right', max: bw / 2 - 90});
    c.save(); c.strokeStyle = ST.strikeRed; c.lineWidth = 6; c.lineCap = 'round'; c.beginPath();
    c.moveTo(bx + bw - 66 - ow - 6, y + 80); c.lineTo(bx + bw - 60, y + 66); c.stroke(); c.restore();
    y += 128;
  }
  shadowCard(c, bx, y, bw, 230, 40, ST.peach);
  text(c, f.steps.length ? 'Стоимость с НАШЕЙ СКИДКОЙ' : old ? 'Цена по спецпредложению' : 'Стоимость квартиры', cx, y + 72, {size: 46, weight: 900, color: ST.ink, align: 'center', max: bw - 80});
  text(c, fmt(f.fp), cx, y + 190, {size: 136, weight: 900, color: ST.blue, align: 'center', max: bw - 70});
  y += 230 + 34;

  // второе преимущество
  const perk = storyPerk(f);
  rr(c, cx - 420, y, 840, 132, 50, ST.peach);
  text(c, perk, cx, y + 96, {size: 86, weight: 900, color: ST.blue, align: 'center', max: 780});
  y += 132 + 64;

  // ЖК и две карточки
  text(c, `ЖК ${p.name}`, cx, y, {size: 54, weight: 900, color: ST.ink, align: 'center', max: W - 120});
  y += 34;
  const cw = 460, ch = 140, gap = 20, c1 = cx - cw - gap / 2, c2 = cx + gap / 2;
  [[c1, iconMetro, p.metro ? 'м. ' + p.metro : 'Москва', p.addr.replace(/^Москва,\s*/, '').replace(/улица/i, 'ул.')],
   [c2, iconHouse, due(f) === 'Дом сдан' ? 'Дом сдан' : 'Сдача ' + f.d, f.dec || '']].forEach(([x, icon, t1, t2]) => {
    shadowCard(c, x, y, cw, ch, 32, 'rgba(255,255,255,.92)', SH.line);
    icon(c, x + 34, y + ch / 2 - 40, 80);
    c.fillStyle = ST.orange; c.fillRect(x + 140, y + 34, 4, ch - 68);
    text(c, t1, x + 166, y + ch / 2 - 6, {size: 38, weight: 900, color: ST.ink, max: cw - 190});
    text(c, t2, x + 166, y + ch / 2 + 40, {size: 30, weight: 700, color: SH.muted, max: cw - 190});
  });

  const blob = await new Promise(r => cv.toBlob(r, 'image/png'));
  storyPreview(blob, fileBase(f) + '_stories.png');
}

/* Окно предпросмотра сторис: посмотреть, затем скачать / поделиться или просто сделать скриншот */
function storyPreview(blob, name) {
  document.querySelector('.sp')?.remove();
  const url = URL.createObjectURL(blob);
  const file = new File([blob], name, {type: 'image/png'});
  const canShare = matchMedia('(pointer:coarse)').matches && navigator.canShare && navigator.canShare({files: [file]});
  const el = document.createElement('div'); el.className = 'sp';
  el.innerHTML = `<div class="sp-box" role="dialog" aria-modal="true" aria-label="Сторис 9:16">
      <img src="${url}" alt="Макет сторис 9:16">
      <div class="sp-bar">
        ${canShare ? '<button class="sp-main" data-sp="share">Поделиться / сохранить</button>' : ''}
        <button class="${canShare ? 'sp-soft' : 'sp-main'}" data-sp="dl">Скачать PNG</button>
        <button class="sp-soft" data-sp="close">Закрыть</button>
      </div>
      <div class="sp-hint">${canShare ? 'Можно также удержать палец на картинке и выбрать «Сохранить в Фото».' : 'Файл 1080×1920 — сохранится в «Загрузки».'}</div>
    </div>`;
  const close = () => { el.remove(); URL.revokeObjectURL(url); document.removeEventListener('keydown', esc, true); };
  const esc = e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
  document.addEventListener('keydown', esc, true);
  el.addEventListener('click', async e => {
    const b = e.target.closest('[data-sp]');
    if (!b) { if (e.target === el) close(); return; }
    if (b.dataset.sp === 'close') return close();
    if (b.dataset.sp === 'dl') { download(blob, name); b.textContent = 'Скачано ✓'; return; }
    try { await navigator.share({files: [file]}); } catch (err) { if (err.name !== 'AbortError') download(blob, name); }
  });
  document.body.append(el);
}

/* ---------- кнопки в окне квартиры ---------- */
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-pdf],[data-story]'); if (!b) return;
  e.preventDefault();
  const f = BY[b.dataset.pdf || b.dataset.story]; if (!f || b.disabled) return;
  const label = b.innerHTML; b.disabled = true; b.classList.add('busy');
  b.querySelector('span').textContent = b.dataset.pdf ? 'Готовлю PDF…' : 'Рисую сторис…';
  try { if (b.dataset.pdf) { await makePdf(f); toast('PDF скачан — ищите его в папке «Загрузки»'); } else await makeStory(f); }
  catch (err) { console.error(err); toast('Не удалось подготовить файл. Попробуйте ещё раз.'); }
  finally { b.disabled = false; b.classList.remove('busy'); b.innerHTML = label; }
});
