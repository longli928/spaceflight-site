// 航天发射日程 API（Vercel Serverless Function，Node ESM）
// 数据源：Next Spaceflight（api.nextspaceflight.com）清单+详情，Go4Liftoff 补充
// 窗口/时间线/助推器/更新/新闻；中文译文、官媒通报、航行通告来自同目录 seeds.json。
// 任一单源失败不拖垮整体；清单抓取总失败或 <25 条时回退种子。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const seeds = require('./seeds.json');

export const config = { maxDuration: 300 };

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const NSF = 'https://api.nextspaceflight.com';
const GO4 = 'https://go4liftoff.com';
const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11,
};

// ---------- 基础工具 ----------
async function fetchText(url, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA, Accept: 'text/html,application/xhtml+xml' },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
    return await res.text();
  } finally {
    clearTimeout(timer);
  }
}

// 并发池：fn 失败返回 null，不中断整体
async function pool(items, concurrency, fn) {
  const out = new Array(items.length).fill(null);
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      try {
        out[idx] = await fn(items[idx], idx);
      } catch {
        out[idx] = null;
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, worker),
  );
  return out;
}

function decodeEntities(s) {
  if (!s) return s;
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&plusmn;/g, '±')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function stripTags(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '\n'),
  );
}

function textLines(html) {
  return stripTags(html)
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function clean(s) {
  return s ? decodeEntities(s).replace(/\s+/g, ' ').trim() : null;
}

// 不精确 NET 约定（与种子一致）：取该时段最后一天 12:00 UTC
function periodEndMs(year, monthIdx, day) {
  return Date.UTC(year, monthIdx, day, 12, 0, 0);
}
function lastDayOfMonth(year, monthIdx) {
  return new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();
}

// 解析 NSF 卡片日期文本 -> { netMs, netPrecision }
function parseCardDate(text) {
  if (!text) return null;
  const t = text.replace(/\s+/g, ' ').trim();
  // Sun Dec 13, 2026 12:15 UTC（精确到分）
  let m = t.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})\s+(\d{1,2}):(\d{2})/);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()] !== undefined) {
    return {
      netMs: Date.UTC(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2], +m[4], +m[5]),
      netPrecision: 'Minute',
    };
  }
  // NET Dec 23, 2026
  m = t.match(/NET\s+([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})/i);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()] !== undefined) {
    return {
      netMs: periodEndMs(+m[3], MONTHS[m[1].slice(0, 3).toLowerCase()], +m[2]),
      netPrecision: 'Day',
    };
  }
  // NET December, 2026
  m = t.match(/NET\s+([A-Za-z]{3,9})\.?,\s*(\d{4})/i);
  if (m && MONTHS[m[1].slice(0, 3).toLowerCase()] !== undefined) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    return { netMs: periodEndMs(+m[2], mo, lastDayOfMonth(+m[2], mo)), netPrecision: 'Month' };
  }
  // NET 4th Quarter, 2026
  m = t.match(/NET\s+(\d)(?:st|nd|rd|th)\s+Quarter,?\s*(\d{4})/i);
  if (m) {
    const q = +m[1];
    const mo = q * 3 - 1;
    return {
      netMs: periodEndMs(+m[2], mo, lastDayOfMonth(+m[2], mo)),
      netPrecision: `Quarter ${q}`,
    };
  }
  // NET 1st Half, 2027 / NET 2nd Half, 2027
  m = t.match(/NET\s+(\d)(?:st|nd|rd|th)\s+Half,?\s*(\d{4})/i);
  if (m) {
    const h = +m[1];
    const mo = h === 1 ? 5 : 11;
    return {
      netMs: periodEndMs(+m[2], mo, lastDayOfMonth(+m[2], mo)),
      netPrecision: `Year Half ${h}`,
    };
  }
  // NET 2026
  m = t.match(/NET\s+(\d{4})/i);
  if (m) return { netMs: periodEndMs(+m[1], 11, 31), netPrecision: 'Year' };
  return null;
}

// ---------- Next Spaceflight 清单 ----------
function parseNsfCards(html, isPast) {
  const cards = [];
  const chunks = html.split(/<div class="mdl-cell/);
  for (const chunk of chunks.slice(1)) {
    const idM = chunk.match(/\/launches\/details\/(\d+)/) || chunk.match(/\.launch\.a(\d+)/);
    if (!idM) continue;
    const numId = idM[1];
    const imgM = chunk.match(/background:\s*url\(([^)]+)\)/);
    const provM = chunk.match(
      /mdl-card__title-text">\s*<span[^>]*>([\s\S]*?)<\/span>/,
    );
    const titleM = chunk.match(/<h5 class="header-style">([\s\S]*?)<\/h5>/);
    const title = clean(titleM?.[1]) || '';
    const [rocketPart, ...missionParts] = title.split('|').map((s) => s.trim());
    // 日期 + 地点在 supporting-text 内
    const supM = chunk.match(/mdl-card__supporting-text">([\s\S]*?)<\/div>/);
    const sup = supM ? supM[1] : '';
    const locM = sup.match(/<br\s*\/?>([\s\S]*?)$/);
    const dateText = clean(sup.replace(/<br\s*\/?>[\s\S]*$/, ''));
    const parsed = parseCardDate(dateText);
    if (!parsed) continue;
    const watchM = chunk.match(
      /href=['"](https?:[^'"]+)['"][^>]*>\s*<span[^>]*>\s*Watch\s*<\/span>/,
    );
    cards.push({
      id: `nsf-${numId}`,
      numId,
      isPast,
      nameEn: title,
      rocketEn: rocketPart || null,
      missionEn: missionParts.join(' | ') || null,
      providerEn: clean(provM?.[1]),
      locationEn: clean(locM?.[1]),
      imageUrl: imgM ? imgM[1].trim() : null,
      webcastUrl: watchM ? watchM[1] : null,
      netMs: parsed.netMs,
      netPrecision: parsed.netPrecision,
    });
  }
  return cards;
}

// ---------- Next Spaceflight 详情 ----------
function parseNsfDetail(html) {
  const lines = textLines(html);
  const d = {
    statusAbbrev: null, note: null, rocketEn: null, imageCredit: null,
    providerEn: null, detailFacts: [], description: null, orbit: null,
    padEn: null, locationEn: null, payloads: null, webcastUrl: null,
    infoUrl: null,
  };
  // Article / Watch 链接
  const artM = html.match(
    /href=['"](https?:[^'"]+)['"][^>]*>\s*<span[^>]*>\s*Article\s*<\/span>/,
  );
  if (artM) d.infoUrl = artM[1];
  const watchM = html.match(
    /href=['"](https?:[^'"]+)['"][^>]*>\s*<span[^>]*>\s*Watch\s*<\/span>/,
  );
  if (watchM) d.webcastUrl = watchM[1];

  const idxStatus = lines.indexOf('Status');
  if (idxStatus >= 0) {
    const v = lines[idxStatus + 1] || '';
    if (/^Success/i.test(v)) d.statusAbbrev = 'Success';
    else if (/^Failure|^Partial Failure/i.test(v)) d.statusAbbrev = 'Failure';
  }
  const idxTime = lines.indexOf('Launch Time');
  const idxRocket = lines.indexOf('Rocket', idxTime >= 0 ? idxTime : 0);
  if (idxTime >= 0 && idxRocket > idxTime) {
    const notes = lines
      .slice(idxTime + 2, idxRocket)
      .filter((l) => !/^(Article|Watch|Details)$/i.test(l));
    if (notes.length) d.note = notes.join(' ');
  }
  if (idxRocket >= 0) {
    d.rocketEn = lines[idxRocket + 1] || null;
    let i = idxRocket + 2;
    if (lines[i]?.startsWith('Image Credit:')) {
      d.imageCredit = lines[i].replace('Image Credit:', '').trim() || null;
      i += 1;
    }
    // provider 行（无冒号的独立行），随后是键值行直到 Details / Mission Details
    if (lines[i] && !lines[i].includes(':') && lines[i] !== 'Details') {
      d.providerEn = lines[i];
      i += 1;
    }
    for (; i < lines.length; i++) {
      const l = lines[i];
      if (l === 'Details' || l === 'Mission Details') break;
      const kv = l.match(/^([^:]{2,40}):\s*(.+)$/);
      if (kv) d.detailFacts.push({ label: kv[1].trim(), value: kv[2].trim() });
    }
  }
  const idxMission = lines.indexOf('Mission Details');
  if (idxMission >= 0) {
    let i = idxMission + 1;
    if (lines[i] === 'Track Payloads') i += 1;
    i += 1; // 任务名行
    const desc = [];
    for (; i < lines.length; i++) {
      const l = lines[i];
      if (/^Payloads:/.test(l)) {
        d.payloads = l.replace('Payloads:', '').trim();
        d.orbit = lines[i + 1] || null;
        break;
      }
      if (l === 'Location') break;
      desc.push(l);
    }
    if (desc.length) d.description = desc.join('\n');
  }
  const idxLoc = lines.lastIndexOf('Location');
  if (idxLoc >= 0 && lines[idxLoc + 1]) {
    const loc = lines[idxLoc + 1];
    const comma = loc.indexOf(',');
    if (comma > 0) {
      d.padEn = loc.slice(0, comma).trim();
      d.locationEn = loc.slice(comma + 1).trim();
    } else {
      d.locationEn = loc;
    }
  }
  if (d.payloads) {
    d.detailFacts.unshift({ label: 'Payloads', value: d.payloads });
  }
  return d;
}

// ---------- Go4Liftoff ----------
function parseGo4List(html) {
  const items = [];
  const chunks = html.split(/<div class="card infinite-item"/);
  for (const chunk of chunks.slice(1)) {
    const titleM = chunk.match(/<h3 class="card-title"[^>]*>([\s\S]*?)<\/h3>/);
    const slugM = chunk.match(/href="(\/launch\/[^"]+)"/);
    const cdM = chunk.match(
      /setLaunchCountdown\("[^"]+",[^)]*?'(\d{4}-\d{2}-\d{2}T[\d:]+[+-]\d{4})'/,
    );
    if (!titleM || !slugM || !cdM) continue;
    const vidM = chunk.match(/videoButton\("([^"]*)"/);
    items.push({
      title: clean(titleM[1]),
      slug: slugM[1],
      netMs: Date.parse(cdM[1]),
      webcastUrl: vidM && vidM[1] ? vidM[1] : null,
    });
  }
  return items;
}

const STOP = new Set(['the', 'a', 'an', 'of', 'and', 'mission', 'launch']);
function tokens(s) {
  return new Set(
    (s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .split(' ')
      .filter((w) => w && !STOP.has(w)),
  );
}
function overlap(a, b) {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / Math.min(a.size, b.size);
}

// Go4 列表与 NSF 清单匹配：NET 精确相等+名称词重叠，或标题近同且 NET 差 ≤48h
function matchGo4(launches, go4Items) {
  const pairs = [];
  for (const g of go4Items) {
    const gt = tokens(g.title);
    for (const l of launches) {
      const ov = overlap(gt, tokens(l.nameEn));
      const dt = Math.abs(g.netMs - l.netMs);
      const exact = g.netMs === l.netMs && ov >= 0.3;
      const near = ov >= 0.6 && dt <= 48 * 3600 * 1000;
      if (exact || near) pairs.push({ g, l, score: ov - dt / (7 * 24 * 3600 * 1000) });
    }
  }
  pairs.sort((a, b) => b.score - a.score);
  const usedG = new Set();
  const usedL = new Set();
  const matched = new Map(); // launchId -> go4 item
  for (const p of pairs) {
    if (usedG.has(p.g.slug) || usedL.has(p.l.id)) continue;
    usedG.add(p.g.slug);
    usedL.add(p.l.id);
    matched.set(p.l.id, p.g);
  }
  return matched;
}

function parseOffsetSec(label) {
  const m = label.match(/^T([+-])(\d+)(?::(\d{2}))?(?::(\d{2}))?$/);
  if (!m) return null;
  let sec;
  if (m[4] !== undefined) sec = +m[2] * 3600 + +m[3] * 60 + +m[4];
  else if (m[3] !== undefined) sec = +m[2] * 60 + +m[3];
  else sec = +m[2];
  return m[1] === '-' ? -sec : sec;
}

// 从 updates comment 推断 direction / targetMs
function analyzeUpdate(comment, atMs) {
  let direction = null;
  if (/\b(advanced|moved up|brought forward)\b/i.test(comment)) direction = 'advanced';
  else if (/\b(delayed|rescheduled|postponed|slipped|pushed back)\b/i.test(comment)) {
    direction = 'delayed';
  } else if (/^added\b/i.test(comment)) direction = 'added';
  let targetMs = null;
  let targetPrecision = null;
  const m = comment.match(
    /\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\.?\s+(\d{1,2})(?:\s*,?\s*(\d{4}))?(?:\s+at\s+(\d{1,2}):(\d{2}))?/i,
  );
  if (m) {
    const mo = MONTHS[m[1].slice(0, 3).toLowerCase()];
    let year = m[3] ? +m[3] : new Date(atMs).getUTCFullYear();
    const hh = m[4] !== undefined ? +m[4] : 12;
    const mm = m[5] !== undefined ? +m[5] : 0;
    targetMs = Date.UTC(year, mo, +m[2], hh, mm);
    if (!m[3] && targetMs < atMs - 30 * 24 * 3600 * 1000) {
      year += 1;
      targetMs = Date.UTC(year, mo, +m[2], hh, mm);
    }
    targetPrecision = m[4] !== undefined ? 'minute' : 'day';
  }
  return { direction, targetMs, targetPrecision };
}

function parseGo4Detail(html, netMs) {
  const lines = textLines(html);
  const d = {
    windowStartMs: null, windowEndMs: null, flightPlan: [], booster: null,
    updates: [], news: [], missionPageUrl: null, trajectoryUrl: null,
    patchUrl: null, description: null,
  };
  // 窗口：正文段优先，内嵌 JSON 兜底
  const parseDt = (s) => {
    const m = s?.match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
    return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null;
  };
  const iOpen = lines.indexOf('Window opens');
  const iClose = lines.indexOf('Window closes');
  if (iOpen >= 0) d.windowStartMs = parseDt(lines[iOpen + 1]);
  if (iClose >= 0) d.windowEndMs = parseDt(lines[iClose + 1]);
  if (d.windowStartMs == null) {
    const ws = html.match(/"window_start":"([^"]+)"/);
    const we = html.match(/"window_end":"([^"]+)"/);
    if (ws) d.windowStartMs = Date.parse(ws[1]);
    if (we) d.windowEndMs = Date.parse(we[1]);
  }
  // 窗口须含 NET 且时长 ≤24h 才采信
  if (
    d.windowStartMs == null || d.windowEndMs == null ||
    !(d.windowStartMs <= netMs && netMs <= d.windowEndMs) ||
    d.windowEndMs - d.windowStartMs > 24 * 3600 * 1000
  ) {
    d.windowStartMs = null;
    d.windowEndMs = null;
  }
  // Flight timeline：原始 HTML 带 data-offset 与 title 详情
  const stepRe =
    /flight-timeline__step[^>]*data-offset="(-?\d+)"[\s\S]*?flight-timeline__label"(?:\s+title="([^"]*)")?[^>]*>([\s\S]*?)<\/span>/g;
  let sm;
  while ((sm = stepRe.exec(html)) !== null) {
    d.flightPlan.push({
      label: clean(sm[3]),
      detail: sm[2] ? clean(sm[2]) : null,
      offsetSec: parseInt(sm[1], 10),
    });
  }
  if (!d.flightPlan.length) {
    // 兜底：文本行 label / T± 形式
    const iTl = lines.indexOf('Flight timeline');
    if (iTl >= 0) {
      for (let i = iTl + 1; i + 1 < lines.length; i++) {
        const off = parseOffsetSec(lines[i + 1]);
        if (off !== null && !/^\d+ steps$/.test(lines[i])) {
          d.flightPlan.push({ label: lines[i], detail: null, offsetSec: off });
          i++;
        } else if (d.flightPlan.length) break;
      }
    }
  }
  // Core / 助推器
  const iCore = lines.indexOf('Core');
  if (iCore >= 0) {
    const kv = {};
    let i = iCore + 1;
    const keys = [
      'Serial', 'Status', 'Flight Proven', 'Flights', 'Landing Attempt',
      'Landing Success', 'Type', 'Location',
    ];
    while (i + 1 < lines.length && keys.includes(lines[i])) {
      kv[lines[i]] = lines[i + 1];
      i += 2;
    }
    const history = [];
    const iHist = lines.indexOf('Flight history', iCore);
    if (iHist >= 0) {
      let j = iHist + 1;
      if (/earlier flights/.test(lines[j] || '')) j++;
      while (j < lines.length && /^#\d+$/.test(lines[j])) {
        const num = lines[j];
        const name = lines[j + 1] || null;
        let k = j + 2;
        let current = false;
        if (lines[k] === 'this launch') {
          current = true;
          k++;
        }
        const date = lines[k] || null;
        const landing = lines[k + 1] || null;
        history.push({ num, name, date, landing, current });
        j = k + 2;
      }
      var statsStart = j;
    }
    const stats = [];
    if (typeof statsStart === 'number') {
      for (let j = statsStart; j + 2 < lines.length; j += 3) {
        if (/^[\d,]+$/.test(lines[j]) && /^(days|of)$/.test(lines[j + 1] || '')) {
          stats.push({ label: lines[j + 2], value: `${lines[j]} ${lines[j + 1]}` });
        } else if (/^\d+ of \d+$/.test(lines[j])) {
          stats.push({ label: lines[j + 1], value: lines[j] });
          j -= 1;
        } else break;
      }
    }
    if (kv.Serial) {
      d.booster = {
        serial: kv.Serial || null,
        status: kv.Status || null,
        flightProven: kv['Flight Proven'] || null,
        flights: kv.Flights || null,
        landingAttempt: kv['Landing Attempt'] || null,
        landingSuccess: kv['Landing Success'] || null,
        landingType: kv.Type || null,
        landingLocation: kv.Location || null,
        history,
        stats,
      };
    }
  }
  // Updates：by / ISO 时间 / comment / Source，来源链接按 socialButton(#update-*) 顺序对齐
  const updateUrls = [...html.matchAll(/socialButton\("([^"]*)",\s*\$\("#update-\d+"\)/g)]
    .map((x) => x[1] || null);
  const iUpd = lines.indexOf('Updates');
  if (iUpd >= 0) {
    let ui = 0;
    for (let i = iUpd + 1; i + 2 < lines.length; i++) {
      if (/^(Related News|Latest news|Launch alerts)/.test(lines[i])) break;
      const iso = lines[i + 1]?.match(/^\d{4}-\d{2}-\d{2}T[\d:]+[+-]\d{4}$/);
      if (iso) {
        const atMs = Date.parse(lines[i + 1]);
        const comment = lines[i + 2];
        d.updates.push({
          atMs,
          by: lines[i],
          comment,
          sourceUrl: updateUrls[ui] || null,
          ...analyzeUpdate(comment, atMs),
        });
        ui++;
        i += 2;
        if (lines[i + 1] === 'Source') i += 1;
      }
    }
  }
  // Related News（任务相关新闻；站内通用 Latest news 不取）
  const iNews = html.indexOf('related-news');
  if (iNews >= 0) {
    const seg = html.slice(iNews, html.indexOf('Latest news', iNews) > 0
      ? html.indexOf('Latest news', iNews)
      : iNews + 20000);
    const cardRe =
      /dateTimeFormat">([^<]+)<\/p>[\s\S]*?<p class="card-text">([\s\S]*?)<\/p>[\s\S]*?<h4>([\s\S]*?)<\/h4>[\s\S]*?href="([^"]+)"[^>]*>[\s\S]*?Read Article/g;
    let nm;
    while ((nm = cardRe.exec(seg)) !== null) {
      d.news.push({
        title: clean(nm[3]),
        url: nm[4],
        source: clean(nm[2]),
        atMs: Date.parse(nm[1].trim()),
      });
    }
  }
  // 官方任务页 / 轨迹 / 徽章
  const mpM = html.match(/socialButton\("([^"]+)",\s*\$\("#missionInfo"\)/);
  if (mpM) d.missionPageUrl = mpM[1];
  const fcM = html.match(/https?:\/\/[^"'\s]*flightclub[^"'\s]*/i);
  if (fcM) d.trajectoryUrl = fcM[0];
  const patchM = html.match(
    /hideinfoimg"[^>]*background-image:\s*url\(([^)]+)\)/,
  );
  if (patchM && !/g4l_patch/.test(patchM[1])) {
    d.patchUrl = patchM[1].trim().replace(/^['"]|['"]$/g, '');
    if (d.patchUrl.startsWith('/')) d.patchUrl = GO4 + d.patchUrl;
  }
  return d;
}

// ---------- 无种子新发射的粗分类 / 国家推断 ----------
function inferCategory(text) {
  const t = (text || '').toLowerCase();
  if (/starlink|communication|satcom|broadband/.test(t)) return '通信';
  if (/\bcrew\b|crewed|astronaut|human spaceflight/.test(t)) return '载人飞行';
  if (/cargo|resupply|freight/.test(t)) return '货运补给';
  if (/earth observation|remote sensing|imaging satellite/.test(t)) return '地球科学';
  if (/navigation|\bgps\b|gnss/.test(t)) return '导航定位';
  if (/lunar|\bmoon\b/.test(t)) return '探月';
  if (/demo|test flight|demonstration/.test(t)) return '试验飞行';
  if (/classified|ussf|nrol/.test(t)) return '政府·保密';
  return '未知';
}

function inferCountry(location) {
  const t = location || '';
  const table = [
    [/China/i, 'CN', '中国'],
    [/USA|United States/i, 'US', '美国'],
    [/New Zealand/i, 'NZ', '新西兰'],
    [/French Guiana|France/i, 'GF', '法属圭亚那'],
    [/Japan/i, 'JP', '日本'],
    [/India/i, 'IN', '印度'],
    [/Russia/i, 'RU', '俄罗斯'],
    [/Kazakhstan/i, 'KZ', '哈萨克斯坦'],
    [/South Korea|Korea/i, 'KR', '韩国'],
    [/Norway/i, 'NO', '挪威'],
    [/Australia/i, 'AU', '澳大利亚'],
  ];
  for (const [re, code, name] of table) {
    if (re.test(t)) return { countryCode: code, countryName: name };
  }
  return { countryCode: null, countryName: '未知' };
}

// ---------- 合并 ----------
function mergeLaunch(card, detail, go4, seed) {
  const freshSln = go4
    ? {
        missionHeadline: null,
        missionPageUrl: go4.missionPageUrl || null,
        news: go4.news || [],
        updates: go4.updates || [],
        flightPlan: go4.flightPlan || [],
        booster: go4.booster || null,
        slnUrl: null,
      }
    : null;
  const statusAbbrev =
    detail?.statusAbbrev ||
    (card.isPast
      ? seed?.statusAbbrev || 'Success'
      : card.netPrecision === 'Minute'
        ? 'Scheduled'
        : 'TBD');

  if (seed) {
    const out = { ...seed };
    // 时间/状态/窗口/直播以新抓为准（新抓缺失时保留种子）
    out.netMs = card.netMs;
    out.netPrecision = card.netPrecision;
    out.statusAbbrev = statusAbbrev;
    if (go4?.windowStartMs != null) {
      out.windowStartMs = go4.windowStartMs;
      out.windowEndMs = go4.windowEndMs;
    }
    out.webcastUrl =
      card.webcastUrl || detail?.webcastUrl || go4?.webcastUrl || seed.webcastUrl || null;
    out.webcastLive = false;
    if (card.imageUrl) out.imageUrl = card.imageUrl;
    if (!out.imageCredit && detail?.imageCredit) out.imageCredit = detail.imageCredit;
    if (go4?.patchUrl) out.patchUrl = go4.patchUrl;
    if (go4?.trajectoryUrl) out.trajectoryUrl = go4.trajectoryUrl;
    if (detail?.infoUrl) out.infoUrl = detail.infoUrl;
    // sln：种子有中文 updates 时保留种子版，仅用新抓 missionPageUrl 补空
    if (seed.sln?.updates?.length) {
      out.sln = { ...seed.sln };
      if (!out.sln.missionPageUrl && freshSln?.missionPageUrl) {
        out.sln.missionPageUrl = freshSln.missionPageUrl;
      }
      out.sln.slnUrl = null;
    } else if (freshSln) {
      out.sln = freshSln;
    }
    return out;
  }

  const locationName = detail?.locationEn || card.locationEn || null;
  const { countryCode, countryName } = inferCountry(locationName);
  const description = detail?.description || null;
  return {
    id: card.id,
    name: card.nameEn,
    missionName: card.missionEn,
    rocket: detail?.rocketEn || card.rocketEn,
    provider: detail?.providerEn || card.providerEn,
    padName: detail?.padEn || null,
    locationName,
    countryCode,
    countryName,
    category: inferCategory(`${card.nameEn} ${description || ''}`),
    categoryFromOfficial: false,
    description,
    note: detail?.note || null,
    orbit: detail?.orbit || null,
    detailFacts: detail?.detailFacts || [],
    imageUrl: card.imageUrl,
    imageCredit: detail?.imageCredit || null,
    heroImageUrl: null,
    patchUrl: go4?.patchUrl || null,
    trajectoryUrl: go4?.trajectoryUrl || null,
    webcastUrl: card.webcastUrl || detail?.webcastUrl || go4?.webcastUrl || null,
    webcastLive: false,
    infoUrl: detail?.infoUrl || null,
    netMs: card.netMs,
    netPrecision: card.netPrecision,
    statusAbbrev,
    windowStartMs: go4?.windowStartMs ?? null,
    windowEndMs: go4?.windowEndMs ?? null,
    notam: null,
    result: null,
    sln: freshSln,
    searchText: [card.nameEn, card.rocketEn, card.missionEn, card.providerEn,
      locationName, countryName].filter(Boolean).join(' '),
  };
}

// ---------- 主流程 ----------
export async function buildSchedule() {
  const stats = {
    listPages: 0, total: 0, upcoming: 0, past: 0,
    detailOk: 0, detailTried: 0, go4List: 0, go4Matched: 0,
    go4DetailOk: 0, windows: 0,
  };
  // 1) NSF 清单并行抓取
  const pageUrls = [
    { url: `${NSF}/launches/`, isPast: false },
    { url: `${NSF}/launches/?page=2`, isPast: false },
    { url: `${NSF}/launches/?page=3`, isPast: false },
    { url: `${NSF}/launches/past/`, isPast: true },
  ];
  const [pages, go4ListHtml] = await Promise.all([
    Promise.all(pageUrls.map((p) => fetchText(p.url).catch(() => null))),
    fetchText(`${GO4}/launches?item_count=40`).catch(() => null),
  ]);
  const byId = new Map();
  pages.forEach((html, i) => {
    if (!html) return;
    stats.listPages++;
    for (const card of parseNsfCards(html, pageUrls[i].isPast)) {
      if (!byId.has(card.id)) byId.set(card.id, card);
    }
  });
  const cards = [...byId.values()];
  stats.total = cards.length;
  stats.upcoming = cards.filter((c) => !c.isPast).length;
  stats.past = cards.filter((c) => c.isPast).length;
  if (cards.length < 25) {
    throw new Error(`清单条数不足: ${cards.length}`);
  }

  // 2) NSF 详情：最近约 45 发未发射 + 全部已发射
  const upcomingSorted = cards
    .filter((c) => !c.isPast)
    .sort((a, b) => a.netMs - b.netMs);
  const detailTargets = [
    ...upcomingSorted.slice(0, 45),
    ...cards.filter((c) => c.isPast),
  ];
  stats.detailTried = detailTargets.length;
  const detailResults = await pool(detailTargets, 8, async (card) => {
    const html = await fetchText(`${NSF}/launches/details/${card.numId}`);
    return parseNsfDetail(html);
  });
  const detailById = new Map();
  detailResults.forEach((d, i) => {
    if (d) {
      detailById.set(detailTargets[i].id, d);
      stats.detailOk++;
    }
  });

  // 3) Go4Liftoff 补充
  const go4ById = new Map();
  if (go4ListHtml) {
    const go4Items = parseGo4List(go4ListHtml);
    stats.go4List = go4Items.length;
    const matched = matchGo4(cards, go4Items);
    stats.go4Matched = matched.size;
    const entries = [...matched.entries()].slice(0, 40);
    const go4Results = await pool(entries, 8, async ([launchId, item]) => {
      const card = byId.get(launchId);
      const html = await fetchText(GO4 + item.slug);
      const parsed = parseGo4Detail(html, card.netMs);
      parsed.webcastUrl = item.webcastUrl;
      return parsed;
    });
    go4Results.forEach((d, i) => {
      if (d) {
        go4ById.set(entries[i][0], d);
        stats.go4DetailOk++;
      }
    });
  }

  // 4) 合并种子
  const seedById = new Map(seeds.launches.map((l) => [l.id, l]));
  const launches = cards
    .map((card) =>
      mergeLaunch(
        card,
        detailById.get(card.id) || null,
        go4ById.get(card.id) || null,
        seedById.get(card.id) || null,
      ),
    )
    .sort((a, b) => a.netMs - b.netMs);
  stats.windows = launches.filter((l) => l.windowStartMs != null).length;
  return { launches, stats };
}

// 下一个偶数整点（北京时间 = UTC+8，奇偶与 UTC 整点一致）
export function nextEvenHourMs(now = Date.now()) {
  const hourIdx = Math.floor(now / 3600000);
  let next = hourIdx + 1;
  if (next % 2 !== 0) next += 1;
  return next * 3600000;
}

export default async function handler(req, res) {
  const now = Date.now();
  const nextUpdateMs = nextEvenHourMs(now);
  try {
    const { launches } = await buildSchedule();
    const sMaxAge = Math.max(60, Math.floor((nextUpdateMs - now) / 1000));
    res.setHeader(
      'Cache-Control',
      `public, s-maxage=${sMaxAge}, stale-while-revalidate=86400`,
    );
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).json({
      launches,
      updatedAt: new Date(now).toISOString(),
      nextUpdateMs,
      source: 'live',
    });
  } catch {
    res.setHeader(
      'Cache-Control',
      'public, s-maxage=300, stale-while-revalidate=86400',
    );
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(200).json({
      launches: [...seeds.launches].sort((a, b) => a.netMs - b.netMs),
      updatedAt: seeds.generatedAt,
      nextUpdateMs,
      source: 'seed',
    });
  }
}
