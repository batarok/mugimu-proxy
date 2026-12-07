// Mugimu proxy checker — Cloudflare Worker + Durable Object.
//
// Cara kerja:
// - Durable Object `ProxyChecker` bangun tiap 30 detik (alarm); satu siklus
//   selesai dulu baru alarm berikutnya dijadwalkan, jadi siklus tidak
//   bertumpuk.
// - Ia mengambil daftar mentah dari RAW_LIST_URL (repo batarok/mugimu-proxy),
//   lalu mengecek tiap proxy lewat koneksi TCP (cloudflare:sockets).
// - Batas Cloudflare: maksimal 6 koneksi socket simultan per isolate, jadi
//   cek berjalan dalam antrean batch 6. Untuk 79 proxy dengan timeout 5
//   detik, satu siklus worst-case ±70 detik (79/6 ≈ 14 giliran × 5 detik),
//   BUKAN 30 detik.
// - Proxy yang gagal TIDAK langsung dihapus (bukan hard-remove): ia tetap
//   tampil sebagai last-known-good selama gagal < 3 siklus berturut-turut
//   dan terakhir aktif < 10 menit. Baru setelah itu ia disingkirkan sampai
//   hidup lagi.
// - Hasil disimpan di storage Durable Object.
// - Endpoint:
//   GET /proxy-list.txt  -> daftar per region, hanya proxy aktif
//                           (format sama seperti proxy-list.txt, tempel
//                           URL ini ke kolom URL daftar proxy di Mugimu)
//   GET /status.json     -> rincian hasil cek terakhir
//   GET /                -> ringkasan singkat

import { connect } from 'cloudflare:sockets';

const CHECK_INTERVAL_MS = 30_000;
const CHECK_TIMEOUT_MS = 5_000;
// Batas socket simultan Cloudflare per isolate (koreksi review: bukan 20).
const CONCURRENCY = 6;
// Proxy gagal tetap tampil sebagai last-known-good selama di bawah batas ini.
const MAX_FAIL_STREAK = 3;
const LAST_KNOWN_GOOD_MAX_AGE_MS = 10 * 60_000;
const RAW_LIST_URL =
  'https://raw.githubusercontent.com/batarok/mugimu-proxy/main/proxy-list.txt';

function parseGroupedList(text) {
  const regions = new Map();
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const header = line.match(/^\[([A-Za-z]{2})\]$/) || line.match(/^([A-Za-z]{2}):$/);
    if (header) {
      current = header[1].toUpperCase();
      if (current === 'GB') current = 'UK';
      if (!regions.has(current)) regions.set(current, []);
      continue;
    }
    if (current) regions.get(current).push(line);
  }
  return regions;
}

function parseProxy(value) {
  const m = value.match(/^(https?|socks5|socks4):\/\/([^/:@]+):(\d{1,5})/i);
  if (!m) return null;
  return { scheme: m[1].toLowerCase(), host: m[2], port: Number(m[3]) };
}

async function readWithTimeout(reader, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  try {
    return await Promise.race([reader.read(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function checkHttpProxy(proxy) {
  const socket = connect({ hostname: proxy.host, port: proxy.port });
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  try {
    const request =
      'GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n';
    await writer.write(new TextEncoder().encode(request));
    const { value } = await readWithTimeout(reader, CHECK_TIMEOUT_MS);
    const head = new TextDecoder().decode(value || new Uint8Array());
    return /^HTTP\/1\.[01] (200|204|301|302|307|308)\b/.test(head);
  } finally {
    try { await socket.close(); } catch (_) {}
  }
}

async function checkSocks5Proxy(proxy) {
  const socket = connect({ hostname: proxy.host, port: proxy.port });
  const writer = socket.writable.getWriter();
  const reader = socket.readable.getReader();
  try {
    // Greeting: version 5, 1 method, no-auth.
    await writer.write(new Uint8Array([0x05, 0x01, 0x00]));
    const greet = await readWithTimeout(reader, CHECK_TIMEOUT_MS);
    const g = greet.value || new Uint8Array();
    if (g[0] !== 0x05 || g[1] !== 0x00) return false;
    // Connect to example.com:80 by domain name.
    const domain = new TextEncoder().encode('example.com');
    const req = new Uint8Array([0x05, 0x01, 0x00, 0x03, domain.length, ...domain, 0x00, 0x50]);
    await writer.write(req);
    const reply = await readWithTimeout(reader, CHECK_TIMEOUT_MS);
    const r = reply.value || new Uint8Array();
    return r[0] === 0x05 && r[1] === 0x00;
  } finally {
    try { await socket.close(); } catch (_) {}
  }
}

async function checkProxy(value) {
  const proxy = parseProxy(value);
  if (!proxy) return { value, ok: false, ms: null, error: 'format' };
  const start = Date.now();
  try {
    const ok = proxy.scheme.startsWith('socks')
      ? await checkSocks5Proxy(proxy)
      : await checkHttpProxy(proxy);
    return { value, ok, ms: Date.now() - start };
  } catch (err) {
    return { value, ok: false, ms: Date.now() - start, error: String(err && err.message || err) };
  }
}

async function runChecks(regions) {
  const jobs = [];
  for (const [region, list] of regions) {
    for (const value of list) jobs.push({ region, value });
  }
  const results = new Map();
  let index = 0;
  async function worker() {
    while (index < jobs.length) {
      const job = jobs[index++];
      results.set(`${job.region}|${job.value}`, await checkProxy(job.value));
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return results;
}

function renderActiveList(regions, results) {
  const now = Date.now();
  const lines = [
    '# Proxy aktif Mugimu (dicek otomatis; siklus worst-case ±70 detik)',
    '# Proxy yang baru gagal masih tampil sebagai last-known-good (< 3 gagal beruntun, < 10 menit)',
  ];
  for (const [region, list] of regions) {
    const active = list.filter((value) => {
      const r = results.get(`${region}|${value}`);
      if (!r) return false;
      if (r.ok) return true;
      // Last-known-good, bukan hard-remove.
      const lastOkAge = r.last_ok_at ? now - Date.parse(r.last_ok_at) : Infinity;
      return r.fail_streak < MAX_FAIL_STREAK && lastOkAge < LAST_KNOWN_GOOD_MAX_AGE_MS;
    });
    if (!active.length) continue;
    lines.push(`[${region}]`, ...active);
  }
  return lines.join('\n') + '\n';
}

export class ProxyChecker {
  constructor(state) {
    this.state = state;
  }

  async ensureAlarm() {
    const alarm = await this.state.storage.getAlarm();
    if (alarm === null) {
      await this.state.storage.setAlarm(Date.now() + 1000);
    }
  }

  async alarm() {
    await this.refresh();
    await this.state.storage.setAlarm(Date.now() + CHECK_INTERVAL_MS);
  }

  async refresh() {
    try {
      const resp = await fetch(RAW_LIST_URL, { cf: { cacheTtl: 0 } });
      if (!resp.ok) throw new Error(`daftar mentah HTTP ${resp.status}`);
      const regions = parseGroupedList(await resp.text());
      const results = await runChecks(regions);
      const prev = (await this.state.storage.get('status')) || { regions: {} };
      const prevByKey = new Map();
      for (const [region, list] of Object.entries(prev.regions || {})) {
        for (const entry of list || []) {
          if (entry && entry.value) prevByKey.set(`${region}|${entry.value}`, entry);
        }
      }
      const nowIso = new Date().toISOString();
      const merged = new Map();
      for (const [key, r] of results) {
        const old = prevByKey.get(key) || {};
        if (r.ok) {
          merged.set(key, { ...r, last_ok_at: nowIso, fail_streak: 0 });
        } else {
          merged.set(key, {
            ...r,
            last_ok_at: old.last_ok_at || null,
            fail_streak: (old.fail_streak || 0) + 1,
          });
        }
      }
      const status = {
        checked_at: nowIso,
        concurrency: CONCURRENCY,
        regions: Object.fromEntries(
          [...regions.entries()].map(([region, list]) => [
            region,
            list.map((value) => merged.get(`${region}|${value}`)),
          ]),
        ),
      };
      await this.state.storage.put('status', status);
      await this.state.storage.put('active_list', renderActiveList(regions, merged));
    } catch (err) {
      await this.state.storage.put('last_error', String(err && err.message || err));
    }
  }

  async fetch(request) {
    await this.ensureAlarm();
    const url = new URL(request.url);
    if (url.pathname === '/proxy-list.txt') {
      const list = await this.state.storage.get('active_list');
      return new Response(list || '# Belum ada hasil cek\n', {
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    if (url.pathname === '/status.json') {
      const status = await this.state.storage.get('status');
      return Response.json(status || { checked_at: null, regions: {} });
    }
    const status = await this.state.storage.get('status');
    const active = await this.state.storage.get('active_list');
    const activeCount = active
      ? active.split('\n').filter((l) => l && !l.startsWith('#') && !l.startsWith('[')).length
      : 0;
    return new Response(
      `Mugimu proxy checker\nCek terakhir: ${status ? status.checked_at : '-'}\nProxy aktif: ${activeCount}\nDaftar aktif: /proxy-list.txt\nRincian: /status.json\n`,
      { headers: { 'content-type': 'text/plain; charset=utf-8' } },
    );
  }
}

export default {
  async fetch(request, env) {
    const id = env.PROXY_CHECKER.idFromName('mugimu-proxy-checker');
    return env.PROXY_CHECKER.get(id).fetch(request);
  },
};
