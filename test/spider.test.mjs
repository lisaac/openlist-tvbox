// 用 node 模拟 TVBox 壳子提供的同步 req，对爬虫做回归测试
// 运行: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spider-')), 'spider.mjs');
fs.copyFileSync(path.join(root, 'openlist_spider.js'), tmp);

/* ---------------- 模拟的 OpenList 服务器 ---------------- */

const file = (name, extra = {}) => ({ name, is_dir: false, size: 1024 * 1024 * 3, modified: '2025-10-12T08:09:10.123+08:00', sign: 'SIG=:0', thumb: '', ...extra });
const dir = (name) => ({ name, is_dir: true, size: 0, modified: '2025-01-02T03:04:05Z', sign: '', thumb: '' });

// 路径均为服务器上的真实路径
const TREE = {
  '/': [dir('电影'), dir('空'), dir('私密'), dir('tvbox'), file('readme.txt')],
  '/电影': [file('B 10.mkv'), file('B 2.mkv'), file('a#1 $x.mp4'), file('note.pdf')],
  '/空': null,
  '/私密': [file('x.mp4')],
  '/tvbox': [dir('剧')],
  '/tvbox/剧': [
    file('S01E01.mkv'), file('S01E02.mkv'), file('S01E03.mkv'),
    file('S01E01.chs.ASS'), file('S01E01.eng.srt'), file('S01E02.srt'),
    file('link.strm'),
  ],
};

const servers = {
  'http://s1:5244': { base: '/', users: {}, dirPassword: { '/私密': '123' } },
  'http://s2:5244': { base: '/tvbox', users: { tv: 'pass' } },
};
// shell: new=放行 PROPFIND; reject=抛 Unsupported method(FongMi 5.9.4); get=悄悄改成 GET(其它分支)
const state = { log: [], tokens: new Set(), tokenSeq: 0, shell: 'new' };

/* ---------------- 模拟的 WebDAV 服务器，根地址 http://dav:5005/dav ---------------- */

const DAV_AUTH = 'Basic ' + Buffer.from('tv:p@ss字').toString('base64');
const DAV_TREE = {
  '/dav/影视': [['第 1 集 & #1.mkv', 2048], ['第 1 集 & #1.srt', 10], ['子目录', null], ['a.txt', 5]],
  '/dav/影视/子目录': [],
};
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function handleDav(method, url, opt) {
  const real = decodeURIComponent(url.replace('http://dav:5005', '').replace(/\/$/, ''));
  if (opt.headers.Authorization !== DAV_AUTH) return { code: 401, content: 'Unauthorized' };
  if (method !== 'PROPFIND') return { code: 200, content: '<html>index of ' + real + '</html>' };
  assert.equal(opt.headers.Depth, '1');
  assert.match(opt.body, /propfind/);
  if (!(real in DAV_TREE)) return { code: 404, content: 'Not Found' };
  // 故意混用前缀、完整地址 href、不同的日期和 collection 写法
  const self = `<D:response><D:href>${xml(enc(real))}/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>`;
  const rows = DAV_TREE[real].map(([name, size], i) => size === null
    ? `<d:response xmlns:d="DAV:"><d:href>http://dav:5005${xml(enc(real + '/' + name))}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection xmlns:d="DAV:"/></d:resourcetype><d:getlastmodified>Thu, 02 Jan 2025 03:04:05 GMT</d:getlastmodified></d:prop></d:propstat></d:response>`
    : `<D:response>\n<D:href>${xml(enc(real + '/' + name))}</D:href><D:propstat><D:prop><lp1:resourcetype/><lp1:getcontentlength>${size}</lp1:getcontentlength><lp1:getlastmodified>Sun, ${i + 5} Oct 2025 08:09:10 GMT</lp1:getlastmodified></D:prop></D:propstat></D:response>`);
  return { code: 207, content: `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:lp1="DAV:">${self}${rows.join('')}</D:multistatus>` };
}

const ok = (data) => ({ code: 200, message: 'success', data });
const fail = (code, message) => ({ code, message, data: null });

function handle(url, opt) {
  const m = /^(https?:\/\/[^/]+)(\/[^?]*)(\?.*)?$/.exec(url);
  const srv = servers[m[1]];
  if (!srv) throw new Error('connect timeout');
  const api = m[2];
  const body = opt.data || {};
  if (api.startsWith('/d/')) {
    const real = decodeURIComponent(api.substring(2));
    if (real.endsWith('.strm')) return '\n http://cdn.example/real.mp4 \r\n';
    return 'RAW:' + real;
  }
  if (api === '/api/auth/login') {
    if (srv.users[body.username] !== body.password) return fail(400, 'password is incorrect');
    const token = 'tok' + (++state.tokenSeq);
    state.tokens.add(token);
    return ok({ token });
  }
  const needLogin = Object.keys(srv.users).length > 0;
  const token = Object.entries(opt.headers).find(([k]) => k.toLowerCase() === 'authorization')?.[1];
  if (needLogin && !state.tokens.has(token)) return fail(401, 'token is expired');
  const real = (p) => (srv.base === '/' ? '' : srv.base) + (p === '/' ? '' : p) || '/';
  if (api === '/api/fs/list') {
    const p = real(body.path);
    if (!(p in TREE)) return fail(500, 'object not found');
    const need = (srv.dirPassword || {})[p];
    if (need && body.password !== need) return fail(403, 'password is incorrect or you have no permission');
    return ok({ content: TREE[p], total: (TREE[p] || []).length });
  }
  if (api === '/api/fs/get') {
    const p = real(body.path);
    const parent = p.substring(0, p.lastIndexOf('/')) || '/';
    const it = (TREE[parent] || []).find((x) => x.name === p.substring(p.lastIndexOf('/') + 1));
    if (!it) return fail(500, 'object not found');
    return ok({ ...it, raw_url: `${m[1]}/d${p.split('/').map(encodeURIComponent).join('/')}?sign=${it.sign}` });
  }
  if (api === '/api/fs/search') {
    const content = [];
    for (const [parent, items] of Object.entries(TREE)) {
      for (const it of items || []) {
        if (!it.name.includes(body.keywords)) continue;
        if (body.scope === 1 && !it.is_dir) continue;
        if (parent === srv.base || parent.startsWith(srv.base === '/' ? '/' : srv.base + '/')) {
          content.push({ parent, name: it.name, is_dir: it.is_dir, size: it.size, type: 0 });
        }
      }
    }
    return ok({ content, total: content.length });
  }
  return fail(404, 'not found');
}

// 按 FongMi 的 req 行为做约束：同步、方法白名单、data 与 body 互斥
globalThis.req = (url, opt = {}) => {
  state.log.push({ url, opt });
  let method = (opt.method || 'GET').toUpperCase();
  if (method === 'PROPFIND' && state.shell === 'reject') throw new Error('Unsupported method');
  if (method === 'PROPFIND' && state.shell === 'get') method = 'GET';
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'PROPFIND'].includes(method)) throw new Error('Unsupported method');
  if (opt.data != null && opt.body != null) throw new Error('data and body are mutually exclusive');
  for (const v of Object.values(opt.headers || {})) assert.equal(typeof v, 'string');
  if (url === 'http://cfg/openlist.json') return { code: 200, content: JSON.stringify(CONFIG) };
  if (url.startsWith('http://dav:5005/')) return handleDav(method, url, opt);
  const out = handle(url, opt);
  return { code: 200, content: typeof out === 'string' ? out : JSON.stringify(out) };
};

const CONFIG = [
  { name: '离线', server: 'http://down:5244', username: 'a', password: 'b' },
  { name: '访客', server: 'http://s1:5244/', params: { '/私密': { password: '123' } } },
  { name: '登录', server: 'http://s2:5244', realStartPage: '/tvbox', search: true, username: 'tv', password: 'pass' },
  { name: '全部', server: 'http://s1:5244', startPage: '/电影', showAll: true, search: true },
  { name: 'DAV', type: 'webdav', server: 'http://dav:5005/dav/', startPage: '/影视', username: 'tv', password: 'p@ss字', search: true },
  { name: '匿名DAV', type: 'webdav', server: 'http://dav:5005/dav' },
  { name: '坏类型', server: 'http://s1:5244', type: 'samba' },
];

const spider = (await import(pathToFileURL(tmp).href)).default;
const quiet = console.log;
console.log = () => { };
test.after(() => { console.log = quiet; });

const J = (s) => JSON.parse(s);
const names = (s) => J(s).list.map((x) => x.vod_name);
const plays = (s) => J(s).list[0].vod_play_url.split('#').map((x) => x.split('$'));
const fresh = (ext = CONFIG) => { state.log.length = 0; spider.init(ext); };

test('init 不发登录请求，离线或未知类型的驱动不影响其它驱动', () => {
  fresh();
  assert.equal(state.log.length, 0);
  assert.deepEqual(J(spider.home(true)).class.map((x) => x.type_id), ['离线$/', '访客$/', '登录$/', '全部$/电影/', 'DAV$/影视/', '匿名DAV$/']);
});

test('init 支持 http 地址、JSON 字符串、{drives:[]}，非法 ext 不抛异常', () => {
  fresh('http://cfg/openlist.json;7');
  assert.equal(J(spider.home(true)).class.length, 6);
  fresh(JSON.stringify({ drives: CONFIG }));
  assert.equal(J(spider.home(true)).class.length, 6);
  fresh('./openlist.json');
  assert.deepEqual(J(spider.home(true)).class, []);
  fresh();
});

test('离线服务器给出可见的错误条目', () => {
  const list = J(spider.category('离线$/', '1', true, {})).list;
  assert.equal(list.length, 1);
  assert.equal(list[0].vod_id, 'no_data');
  assert.match(list[0].vod_name, /无法连接/);
  assert.deepEqual(J(spider.detail('no_data')).list, []);
  assert.deepEqual(J(spider.category('no_data', '1', true, {})).list, []);
});

test('列目录：过滤非媒体、自然排序、空目录、翻页', () => {
  assert.deepEqual(names(spider.category('访客$/', '1', true, {})), ['tvbox', '电影', '私密', '空']);
  assert.deepEqual(names(spider.category('访客$/电影/', '1', true, {})), ['B 2.mkv', 'B 10.mkv', 'a1 x.mp4']);
  assert.deepEqual(J(spider.category('访客$/空/', '1', true, {})).list, []);
  assert.deepEqual(J(spider.category('访客$/电影/', '2', true, {})).list, []);
  const item = J(spider.category('访客$/电影/', '1', true, {})).list[0];
  assert.equal(item.vod_id, '访客$/电影/B 2.mkv');
  assert.equal(item.vod_remarks, '25-10-12\t3MB');
  assert.equal(J(spider.category('访客$/', '1', true, {})).list[0].vod_id, '访客$/tvbox/');
});

test('showAll 显示全部文件，排序筛选生效', () => {
  assert.deepEqual(names(spider.category('全部$/电影/', '1', true, { order: 'vod_name_desc' })), ['note.pdf', 'a1 x.mp4', 'B 10.mkv', 'B 2.mkv']);
  spider.category('全部$/电影/', '1', true, { order: 'vod_name_asc' });
});

test('目录密码按最长前缀匹配，登录密码不会当作目录密码发送', () => {
  assert.deepEqual(names(spider.category('访客$/私密/', '1', true, {})), ['x.mp4']);
  assert.match(names(spider.category('全部$/私密/', '1', true, {}))[0], /password is incorrect/);
  spider.category('登录$/', '1', true, {});
  const lists = state.log.filter((x) => x.url === 'http://s2:5244/api/fs/list');
  assert.ok(lists.length > 0);
  lists.forEach((x) => assert.equal(x.opt.data.password, ''));
});

test('token 过期后自动重新登录', () => {
  assert.deepEqual(names(spider.category('登录$/', '1', true, {})), ['剧']);
  state.tokens.clear();
  assert.deepEqual(names(spider.category('登录$/剧/', '1', true, {})), ['S01E01.mkv', 'S01E02.mkv', 'S01E03.mkv', 'link.strm']);
});

test('详情：文件取上级目录，字幕按集匹配，特殊字符不破坏选集', () => {
  const p = plays(spider.detail('登录$/剧/S01E02.mkv'));
  assert.deepEqual(p.map((x) => x[0]), ['S01E01.mkv', 'S01E02.mkv', 'S01E03.mkv', 'link.strm']);
  const ids = Object.fromEntries(p.map(([n, id]) => [n, id.split('@@@').map(decodeURIComponent)]));
  assert.deepEqual(ids['S01E01.mkv'], ['/剧/S01E01.mkv', 'S01E01.chs.ASS']);
  assert.deepEqual(ids['S01E02.mkv'], ['/剧/S01E02.mkv', 'S01E02.srt']);
  assert.deepEqual(ids['S01E03.mkv'], ['/剧/S01E03.mkv']);
  const q = plays(spider.detail('访客$/电影/'));
  assert.deepEqual(q.map((x) => x.length), [2, 2, 2]);
  assert.equal(decodeURIComponent(q[2][1]), '/电影/a#1 $x.mp4');
  assert.equal(J(spider.detail('访客$/')).list[0].vod_name, '访客');
});

test('播放：直链、字幕带签名并补上基本目录、strm、旧版 id', () => {
  const [, id] = plays(spider.detail('登录$/剧/'))[0];
  const vod = J(spider.play('登录', id, []));
  assert.equal(vod.url, 'http://s2:5244/d/tvbox/%E5%89%A7/S01E01.mkv?sign=SIG=:0');
  assert.equal(vod.subt, 'http://s2:5244/d/tvbox/%E5%89%A7/S01E01.chs.ASS?sign=SIG%3D%3A0');
  assert.equal(J(spider.play('登录', encodeURIComponent('/剧/link.strm'), [])).url, 'http://cdn.example/real.mp4');
  const old = J(spider.play('登录', '/剧/S01E02.mkv@@@S01E02.srt', []));
  assert.match(old.url, /S01E02\.mkv/);
  assert.match(old.subt, /\/d\/tvbox\/.*S01E02\.srt\?sign=/);
  const special = plays(spider.detail('访客$/电影/'))[2][1];
  assert.equal(J(spider.play('访客', special, [])).url, 'http://s1:5244/d/%E7%94%B5%E5%BD%B1/a%231%20%24x.mp4?sign=SIG=:0');
  assert.equal(J(spider.play('不存在', special, [])).url, '');
});

test('搜索：无需先浏览、多驱动、还原基本目录、结果可进入详情', () => {
  fresh();
  const list = J(spider.search('S01E01', false)).list;
  assert.deepEqual(list.map((x) => x.vod_id), ['登录$/剧/S01E01.mkv#search#', '全部$/tvbox/剧/S01E01.mkv#search#', '全部$/tvbox/剧/S01E01.chs.ASS#search#', '全部$/tvbox/剧/S01E01.eng.srt#search#']);
  assert.equal(plays(spider.detail(list[0].vod_id)).length, 4);
  const dirs = J(spider.search('  剧 ', false)).list;
  assert.equal(dirs[0].vod_id, '登录$/剧/#search#');
  assert.equal(dirs[0].vod_tag, 'folder');
  assert.equal(J(spider.detail(dirs[0].vod_id)).list[0].vod_name, '剧[搜]');
  assert.equal(J(spider.detail('登录$/剧#search##all#')).list[0].vod_name, '剧[搜]');
  assert.deepEqual(J(spider.search('', false)).list, []);
});

test('WebDAV：PROPFIND 列目录、排除自身、解析各种写法', () => {
  fresh();
  const list = J(spider.category('DAV$/影视/', '1', true, {})).list;
  assert.deepEqual(list.map((x) => [x.vod_name, x.vod_tag]), [['子目录', 'folder'], ['第 1 集 & 1.mkv', 'file']]);
  assert.equal(list[0].vod_id, 'DAV$/影视/子目录/');
  assert.equal(list[1].vod_id, 'DAV$/影视/第 1 集 & #1.mkv');
  assert.equal(list[1].vod_remarks, '25-10-05\t2KB🏷️');
  assert.equal(list[0].vod_remarks, '25-01-02\t 文件夹');
  assert.deepEqual(J(spider.category('DAV$/影视/子目录/', '1', true, {})).list, []);
  assert.match(names(spider.category('DAV$/不存在/', '1', true, {}))[0], /目录不存在/);
  assert.match(names(spider.category('匿名DAV$/', '1', true, {}))[0], /认证失败/);
});

test('WebDAV：播放带 Basic 认证头，字幕地址正确，不参与搜索', () => {
  const [[, id]] = plays(spider.detail('DAV$/影视/第 1 集 & #1.mkv'));
  const vod = J(spider.play('DAV', id, []));
  assert.equal(vod.url, 'http://dav:5005/dav/' + ['影视', '第 1 集 & #1.mkv'].map(encodeURIComponent).join('/'));
  assert.deepEqual(vod.header, { Authorization: DAV_AUTH });
  assert.equal(vod.subt, 'http://dav:5005/dav/' + ['影视', '第 1 集 & #1.srt'].map(encodeURIComponent).join('/'));
  state.log.length = 0;
  spider.search('第', false);
  assert.ok(state.log.every((x) => !x.url.startsWith('http://dav')));
});

test('WebDAV：壳子不支持 PROPFIND 时给出明确提示', () => {
  for (const [shell, reg] of [['reject', /不支持 PROPFIND/], ['get', /不是 WebDAV 响应\(200\)/]]) {
    fresh();
    state.shell = shell;
    assert.match(names(spider.category('DAV$/影视/', '1', true, {}))[0], reg);
  }
  state.shell = 'new';
});
