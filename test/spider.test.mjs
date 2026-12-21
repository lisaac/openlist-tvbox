// 用 node 模拟 TVBox 壳子，对两个成品文件做回归测试
//   旧式壳子：同步的全局 req，导出对象，方法返回 JSON 字符串
//   新版 FongMi：import { Spider, net } from 'catvod'，异步 net.req，导出类，方法返回对象
// 运行: node --test
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { targets } from '../build.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spider-'));

/* ---------------- 模拟的 OpenList 服务器 ---------------- */

const file = (name, extra = {}) => ({ name, is_dir: false, size: 1024 * 1024 * 3, modified: '2025-10-12T08:09:10.123+08:00', sign: 'SIG=:0', thumb: '', ...extra });
const dir = (name) => ({ name, is_dir: true, size: 0, modified: '2025-01-02T03:04:05Z', sign: '', thumb: '' });

// 路径均为服务器上的真实路径
const TREE = {
  '/': [dir('电影'), dir('空'), dir('私密'), dir('tvbox'), dir('@eaDir'), file('readme.txt'), file('.DS_Store')],
  '/电影': [file('B 10.mkv', { size: 1024 * 1024 * 5 }), file('B 2.mkv'), file('a#1 $x.mp4'), file('note.pdf'), file('B 2.jpg')],
  '/空': null,
  '/私密': [file('x.mp4')],
  '/@eaDir': [],
  '/tvbox': [dir('剧'), dir('分段剧'), dir('分季剧')],
  '/tvbox/剧': [
    file('S01E01.mkv'), file('S01E02.mkv'), file('S01E03.mkv'),
    file('S01E01.chs.ASS'), file('S01E01.eng.srt'), file('S01E02.srt'),
    file('link.strm'), file('S01E01.xml'),
  ],
  '/tvbox/分段剧': [dir('1-20'), dir('21-40'), dir('花絮')],
  '/tvbox/分段剧/1-20': [file('Show.S01E01.1080p.mkv'), file('Show.S01E02.1080p.mkv')],
  '/tvbox/分段剧/21-40': [file('Show.S01E21.1080p.mkv'), file('Show.S01E22.1080p.mkv')],
  '/tvbox/分段剧/花絮': [file('making.mp4')],
  '/tvbox/分季剧': [dir('Season 1'), dir('Season 2'), file('tvshow.nfo', { size: 300 }), file('poster.jpg')],
  '/tvbox/分季剧/Season 1': [file('E01.mkv'), file('E02.mkv')],
  '/tvbox/分季剧/Season 2': [file('E01.mkv')],
};
const NFO = `<?xml version="1.0" encoding="UTF-8"?><tvshow><title>某剧 &amp; 续</title><year>2021</year>
<plot><![CDATA[一段简介]]></plot><genre>剧情</genre><genre>悬疑</genre><rating>8.5</rating>
<actor><name>张三</name><role>甲</role></actor><actor><name>李四</name></actor></tvshow>`;

const servers = {
  'http://s1:5244': { base: '/', users: {}, dirPassword: { '/私密': '123' } },
  'http://s2:5244': { base: '/tvbox', users: { tv: 'pass' } },
};
// shell: new=放行 PROPFIND; reject=抛 Unsupported method; get=悄悄改成 GET
const state = { log: [], tokens: new Set(), tokenSeq: 0, shell: 'new' };

const ok = (data) => ({ code: 200, message: 'success', data });
const fail = (code, message) => ({ code, message, data: null });
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

function handleOpenlist(origin, api, opt) {
  const srv = servers[origin];
  const body = opt.data || {};
  if (api.startsWith('/d/') || api.startsWith('/p/')) {
    const real = decodeURIComponent(api.substring(2));
    if (real.endsWith('.strm')) return '\n http://cdn.example/real.mp4 \r\n';
    if (real.endsWith('.nfo')) return NFO;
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
  const lookup = (p) => (TREE[p.substring(0, p.lastIndexOf('/')) || '/'] || []).find((x) => x.name === p.substring(p.lastIndexOf('/') + 1));
  if (api === '/api/fs/list') {
    const p = real(body.path);
    if (!(p in TREE)) return fail(500, 'object not found');
    const need = (srv.dirPassword || {})[p];
    if (need && body.password !== need) return fail(403, 'password is incorrect or you have no permission');
    return ok({ content: TREE[p], total: (TREE[p] || []).length });
  }
  if (api === '/api/fs/get') {
    const p = real(body.path);
    const it = lookup(p);
    if (!it) return fail(500, 'object not found');
    return ok({ ...it, raw_url: `${origin}/d${enc(p)}?sign=${it.sign}` });
  }
  if (api === '/api/fs/other') {
    if (body.method !== 'video_preview' || !lookup(real(body.path))) return fail(500, 'not supported');
    return ok({ video_preview_play_info: { live_transcoding_task_list: [
      { template_id: 'HD', status: 'finished', url: 'http://cdn.example/hd.m3u8' },
      { template_id: 'FHD', status: 'finished', url: 'http://cdn.example/fhd.m3u8' },
      { template_id: 'QHD', status: 'running', url: '' },
    ] } });
  }
  if (api === '/api/fs/search') {
    const scope = real(body.parent);
    const content = [];
    for (const [parent, items] of Object.entries(TREE)) {
      if (!(parent === scope || parent.startsWith(scope === '/' ? '/' : scope + '/'))) continue;
      for (const it of items || []) {
        if (!it.name.includes(body.keywords)) continue;
        if (body.scope === 1 && !it.is_dir) continue;
        content.push({ parent, name: it.name, is_dir: it.is_dir, size: it.size, type: 0 });
      }
    }
    assert.ok(body.per_page >= 1);
    return ok({ content: content.slice(0, body.per_page), total: content.length });
  }
  return fail(404, 'not found');
}

/* ---------------- 模拟的 WebDAV 服务器 ---------------- */
// http://dav:5005/dav   href 与配置的路径一致
// http://dav2:5005/x    经过反向代理，href 落在 /remote.php/webdav 下

const DAV_AUTH = 'Basic ' + Buffer.from('tv:p@ss字').toString('base64');
const DAV_TREE = {
  '': [['影视', null]],
  '/影视': [['第 1 集 & #1.mkv', 2048], ['第 1 集 & #1.srt', 10], ['子目录', null], ['a.txt', 5]],
  '/影视/子目录': [['深处的第2集.mp4', 1]],
};
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');

function handleDav(method, origin, pathname, opt) {
  const [mount, hrefRoot] = origin === 'http://dav:5005' ? ['/dav', '/dav'] : ['/x', '/remote.php/webdav'];
  if (opt.headers.Authorization !== DAV_AUTH) return { code: 401, content: 'Unauthorized' };
  const rel = decodeURIComponent(pathname).substring(mount.length).replace(/\/$/, '');
  if (method !== 'PROPFIND') return { code: 200, content: '<html>index of ' + rel + '</html>' };
  assert.equal(opt.headers.Depth, '1');
  assert.match(opt.body, /propfind/);
  if (!(rel in DAV_TREE)) return { code: 404, content: 'Not Found' };
  const real = hrefRoot + rel;
  // 故意混用前缀、完整地址 href、不同的日期和 collection 写法
  const self = `<D:response><D:href>${xml(enc(real))}/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>`;
  const rows = DAV_TREE[rel].map(([name, size], i) => size === null
    ? `<d:response xmlns:d="DAV:"><d:href>${origin}${xml(enc(real + '/' + name))}/</d:href><d:propstat><d:prop><d:resourcetype><d:collection xmlns:d="DAV:"/></d:resourcetype><d:getlastmodified>Thu, 02 Jan 2025 03:04:05 GMT</d:getlastmodified></d:prop></d:propstat></d:response>`
    : `<D:response>\n<D:href>${xml(enc(real + '/' + name))}</D:href><D:propstat><D:prop><lp1:resourcetype/><lp1:getcontentlength>${size}</lp1:getcontentlength><lp1:getlastmodified>Sun, ${i + 5} Oct 2025 08:09:10 GMT</lp1:getlastmodified></D:prop></D:propstat></D:response>`);
  return { code: 207, content: `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:" xmlns:lp1="DAV:">${self}${rows.join('')}</D:multistatus>` };
}

/* ---------------- 壳子 ---------------- */

// 按 FongMi 的 req 行为做约束：方法白名单、data 与 body 互斥、请求头必须是字符串
function serve(url, opt = {}) {
  state.log.push({ url, opt });
  let method = (opt.method || 'GET').toUpperCase();
  if (method === 'PROPFIND' && state.shell === 'reject') throw new Error('Unsupported method');
  if (method === 'PROPFIND' && state.shell === 'get') method = 'GET';
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'PROPFIND'].includes(method)) throw new Error('Unsupported method');
  if (opt.data != null && opt.body != null) throw new Error('data and body are mutually exclusive');
  for (const v of Object.values(opt.headers || {})) {
    assert.equal(typeof v, 'string');
    assert.match(v, /^[\x20-\x7e]*$/);
  }
  if (url === 'http://cfg/openlist.json') return { code: 200, content: JSON.stringify(CONFIG) };
  const m = /^(https?:\/\/[^/]+)(\/[^?]*)?(\?.*)?$/.exec(url);
  if (m[1].startsWith('http://dav')) return handleDav(method, m[1], m[2] || '/', opt);
  if (!servers[m[1]]) throw new Error('connect timeout');
  const out = handleOpenlist(m[1], m[2] || '/', opt);
  return { code: 200, content: typeof out === 'string' ? out : JSON.stringify(out) };
}

const CONFIG = [
  { name: '离线', server: 'http://down:5244', username: 'a', password: 'b' },
  { name: '访客', server: 'http://s1:5244/', params: { '/私密': { password: '123' } } },
  { name: '登录', server: 'http://s2:5244', realStartPage: '/tvbox', search: true, username: 'tv', password: 'pass' },
  { name: '全部', server: 'http://s1:5244', startPage: '/电影', showAll: true, search: true },
  { name: 'DAV', type: 'webdav', server: 'http://dav:5005/dav/', startPage: '/影视', username: 'tv', password: 'p@ss字', search: true },
  { name: '匿名DAV', type: 'webdav', server: 'http://dav:5005/dav' },
  { name: 'DAV2', type: 'webdav', server: 'http://dav2:5005/x', username: 'tv', password: 'p@ss字' },
  { name: '分页', server: 'http://s1:5244', startPage: '/电影', showAll: true, pageSize: 2, order: 'vod_size_desc', hide: ['^note'], home: true },
  { name: '海报', server: 'http://s2:5244', realStartPage: '/tvbox', username: 'tv', password: 'pass', folderThumb: true },
  { name: 'P模式', server: 'http://s1:5244', playMode: 'p', playHeaders: { 'User-Agent': 'X' } },
  { name: '转码', server: 'http://s1:5244', transcode: true },
  { name: '坏类型', server: 'http://s1:5244', type: 'samba' },
];
const CLASS_IDS = ['离线$/', '访客$/', '登录$/', '全部$/电影/', 'DAV$/影视/', '匿名DAV$/', 'DAV2$/', '分页$/电影/', '海报$/', 'P模式$/', '转码$/'];

// 旧式壳子
globalThis.req = (url, opt) => serve(url, opt);
fs.writeFileSync(path.join(tmp, 'legacy.mjs'), targets['openlist_spider.js']());
const legacy = (await import(pathToFileURL(path.join(tmp, 'legacy.mjs')).href)).default;

// 新版 FongMi：按它的 spider.js 检查入口是类、返回值是对象
globalThis.__mockServe = serve;
fs.writeFileSync(path.join(tmp, 'catvod.mjs'), `
export class Spider { init() {} }
export const net = {
  req(url, options = {}) {
    return Promise.resolve().then(() => globalThis.__mockServe(url, options))
      .catch(error => ({ code: '', headers: {}, content: '', error: 'Error: ' + error.message }));
  }
};`);
const fmSource = targets['openlist_spider_fm.js']();
assert.ok(fmSource.includes("from 'catvod'"));
fs.writeFileSync(path.join(tmp, 'fm.mjs'), fmSource.replace("from 'catvod'", "from './catvod.mjs'"));
const catvod = await import(pathToFileURL(path.join(tmp, 'catvod.mjs')).href);
const FmSpider = (await import(pathToFileURL(path.join(tmp, 'fm.mjs')).href)).default;
assert.ok(typeof FmSpider === 'function' && FmSpider.prototype instanceof catvod.Spider);
const fm = new FmSpider();
const obj = async (p) => {
  const value = await p;
  assert.ok(value && typeof value === 'object', '新版壳子要求返回对象');
  return JSON.parse(JSON.stringify(value));
};

const hosts = [
  {
    name: '旧式壳子',
    init: async (ext) => legacy.init(ext),
    home: async () => JSON.parse(legacy.home(true)),
    homeVod: async () => JSON.parse(legacy.homeVod()),
    category: async (...a) => JSON.parse(legacy.category(...a)),
    detail: async (id) => JSON.parse(legacy.detail(id)),
    play: async (flag, id) => JSON.parse(legacy.play(flag, id, [])),
    search: async (...a) => JSON.parse(legacy.search(...a)),
  },
  {
    name: '新版FongMi',
    init: (ext) => fm.init(ext),
    home: () => obj(fm.homeContent(true)),
    homeVod: () => obj(fm.homeVideoContent()),
    category: (...a) => obj(fm.categoryContent(...a)),
    detail: (id) => obj(fm.detailContent([id])),
    play: (flag, id) => obj(fm.playerContent(flag, id, [])),
    search: (...a) => obj(fm.searchContent(...a)),
  },
];

const quiet = console.log;
console.log = () => { };
test.after(() => { console.log = quiet; });

test('成品文件与 src 一致', () => {
  for (const [name, make] of Object.entries(targets)) {
    assert.equal(fs.readFileSync(path.join(root, name), 'utf8'), make(), `${name} 过期，请运行 node build.mjs`);
  }
});

for (const h of hosts) {
  const T = (name, fn) => test(`${h.name}：${name}`, fn);
  const fresh = async (ext = CONFIG) => { state.shell = 'new'; await h.init(ext); state.log.length = 0; };
  const cat = async (tid, pg = '1', extend = {}) => (await h.category(tid, pg, true, extend));
  const names = async (tid, pg, extend) => (await cat(tid, pg, extend)).list.map((x) => x.vod_name);
  const vodOf = async (id) => (await h.detail(id)).list[0];
  const lines = (vod) => vod.vod_play_url.split('$$$').map((l) => l.split('#').filter((x) => x).map((x) => x.split('$')));
  const parts = (id) => id.substring(1).split('@@@').map(decodeURIComponent);

  T('init 不发登录请求，离线或未知类型的驱动不影响其它驱动', async () => {
    await fresh();
    assert.equal(state.log.length, 0);
    assert.deepEqual((await h.home()).class.map((x) => x.type_id), CLASS_IDS);
  });

  T('init 支持 http 地址、JSON 字符串、{drives:[]}；配置错误时首页有提示', async () => {
    await fresh('http://cfg/openlist.json;7');
    assert.equal((await h.home()).class.length, CLASS_IDS.length);
    await fresh(JSON.stringify({ drives: CONFIG }));
    assert.equal((await h.home()).class.length, CLASS_IDS.length);
    await fresh('./openlist.json');
    assert.deepEqual((await h.home()).class.map((x) => x.type_id), ['no_data']);
    assert.match((await names('no_data'))[0], /ext 既不是/);
    await fresh();
  });

  T('离线服务器给出可见的错误条目', async () => {
    const list = (await cat('离线$/')).list;
    assert.equal(list.length, 1);
    assert.equal(list[0].vod_id, 'no_data');
    assert.match(list[0].vod_name, /无法连接/);
    assert.deepEqual((await h.detail('no_data')).list, []);
    assert.deepEqual((await cat('no_data')).list, []);
  });

  T('列目录：过滤非媒体和隐藏项、自然排序、空目录、同名图片作封面', async () => {
    assert.deepEqual(await names('访客$/'), ['tvbox', '电影', '私密', '空']);
    assert.deepEqual(await names('访客$/电影/'), ['B 2.mkv', 'B 10.mkv', 'a1 x.mp4']);
    assert.deepEqual(await names('访客$/空/'), []);
    assert.deepEqual(await names('访客$/电影/', '2'), []);
    const list = (await cat('访客$/电影/')).list;
    assert.equal(list[0].vod_id, '访客$/电影/B 2.mkv');
    assert.equal(list[0].vod_remarks, '25-10-12\t3MB');
    assert.equal(list[0].vod_pic, 'http://s1:5244/d/%E7%94%B5%E5%BD%B1/B%202.jpg?sign=SIG%3D%3A0');
    assert.equal(list[1].vod_pic, '');
    const top = (await cat('访客$/')).list[0];
    assert.equal(top.vod_id, '访客$/tvbox/');
    assert.match(top.vod_pic, /^data:image/);
  });

  T('排序：筛选项、配置的默认排序、分页、隐藏规则', async () => {
    assert.deepEqual(await names('全部$/电影/', '1', { order: 'vod_name_desc' }), ['note.pdf', 'a1 x.mp4', 'B 10.mkv', 'B 2.mkv', 'B 2.jpg']);
    assert.equal((await names('全部$/电影/', '1', { order: 'vod_size_desc' }))[0], 'B 10.mkv');
    const p1 = await cat('分页$/电影/');
    assert.deepEqual([p1.list.length, p1.page, p1.pagecount, p1.total], [2, 1, 2, 4]);
    assert.equal(p1.list[0].vod_name, 'B 10.mkv');
    const p2 = await cat('分页$/电影/', '2');
    assert.deepEqual([p2.list.length, p2.page], [2, 2]);
    assert.deepEqual((await cat('分页$/电影/', '3')).list, []);
    const all = p1.list.concat(p2.list).map((x) => x.vod_name);
    assert.ok(!all.includes('note.pdf') && new Set(all).size === 4);
  });

  T('自然排序处理前导零，中英排序按拼音', async () => {
    TREE['/排序'] = ['ep 09.mkv', 'ep 010.mkv', 'ep 01.mkv', '第10集.mkv', '第2集.mkv', '阿甘.mkv', 'beta.mkv'].map((n) => file(n));
    assert.deepEqual(await names('访客$/排序/'), ['beta.mkv', 'ep 01.mkv', 'ep 09.mkv', 'ep 010.mkv', '第2集.mkv', '第10集.mkv', '阿甘.mkv']);
    assert.deepEqual(await names('访客$/排序/', '1', { order: 'vod_cn_asc' }), ['阿甘.mkv', 'beta.mkv', '第2集.mkv', '第10集.mkv', 'ep 01.mkv', 'ep 09.mkv', 'ep 010.mkv']);
    delete TREE['/排序'];
  });

  T('目录密码按最长前缀匹配，登录密码不会当作目录密码发送', async () => {
    await fresh();
    assert.deepEqual(await names('访客$/私密/'), ['x.mp4']);
    assert.match((await names('全部$/私密/'))[0], /password is incorrect/);
    await cat('登录$/');
    const lists = state.log.filter((x) => x.url === 'http://s2:5244/api/fs/list');
    assert.ok(lists.length > 0);
    lists.forEach((x) => assert.equal(x.opt.data.password, ''));
  });

  T('token 过期后自动重新登录', async () => {
    assert.deepEqual(await names('登录$/'), ['分季剧', '分段剧', '剧']);
    state.tokens.clear();
    assert.deepEqual(await names('登录$/剧/'), ['S01E01.mkv', 'S01E02.mkv', 'S01E03.mkv', 'link.strm']);
  });

  T('目录名里的 @@@ 和 #all# 不会被当成标记', async () => {
    TREE['/a@@@b'] = [file('x#all#y.mkv'), file('z.mkv')];
    assert.deepEqual(await names('访客$/a@@@b/'), ['xally.mkv', 'z.mkv']);
    const vod = await vodOf('访客$/a@@@b/x#all#y.mkv');
    assert.equal(parts(lines(vod)[0][0][1])[1], '/a@@@b/x#all#y.mkv');
    assert.match((await h.play('', lines(vod)[0][0][1])).url, /a%40%40%40b\/x%23all%23y\.mkv/);
    delete TREE['/a@@@b'];
  });

  T('详情：文件取上级目录，多字幕与弹幕按集匹配，特殊字符不破坏选集', async () => {
    await fresh();
    const vod = await vodOf('登录$/剧/S01E02.mkv');
    assert.equal(vod.vod_play_from, '登录');
    const [eps] = lines(vod);
    assert.deepEqual(eps.map((x) => x[0]), ['S01E01', 'S01E02', 'S01E03', 'link']);
    assert.deepEqual(parts(eps[0][1]), ['登录', '/剧/S01E01.mkv', 'S01E01.chs.ASS', 'S01E01.eng.srt', 'S01E01.xml']);
    assert.deepEqual(parts(eps[1][1]), ['登录', '/剧/S01E02.mkv', 'S01E02.srt']);
    assert.deepEqual(parts(eps[2][1]), ['登录', '/剧/S01E03.mkv']);
    const [q] = lines(await vodOf('访客$/电影/'));
    assert.deepEqual(q.map((x) => x.length), [2, 2, 2]);
    assert.deepEqual(q.map((x) => x[0]), ['B 2', 'B 10', 'a1 x']);
    assert.deepEqual(parts(q[2][1]), ['访客', '/电影/a#1 $x.mp4']);
    const top = await vodOf('访客$/');
    assert.equal(top.vod_name, '访客');
    assert.equal(top.vod_play_from, '电影$$$私密');
  });

  T('分段目录(1-20、21-40)合并成一条连续选集，选集名精简', async () => {
    const vod = await vodOf('登录$/分段剧/21-40/Show.S01E22.1080p.mkv');
    assert.equal(vod.vod_name, '分段剧');
    assert.equal(vod.vod_play_from, '分段剧$$$花絮');
    const [main, extra] = lines(vod);
    assert.deepEqual(main.map((x) => x[0]), ['01', '02', '21', '22']);
    assert.deepEqual(parts(main[2][1]), ['登录', '/分段剧/21-40/Show.S01E21.1080p.mkv']);
    assert.deepEqual(extra.map((x) => x[0]), ['making']);
    assert.equal((await vodOf('登录$/分段剧/')).vod_play_from, '分段剧$$$花絮');
  });

  T('分季目录各成一条线路，当前季排最前，读取 nfo 和海报', async () => {
    const vod = await vodOf('登录$/分季剧/Season 2/E01.mkv');
    assert.equal(vod.vod_play_from, 'Season 2$$$Season 1');
    assert.deepEqual(lines(vod).map((l) => l.map((x) => x[0])), [['E01'], ['E01', 'E02']]);
    assert.equal(vod.vod_name, '某剧 & 续');
    assert.equal(vod.vod_year, '2021');
    assert.equal(vod.vod_content, '一段简介');
    assert.equal(vod.type_name, '剧情 悬疑');
    assert.equal(vod.vod_actor, '张三,李四');
    assert.equal(vod.vod_remarks, '评分 8.5');
    assert.equal(vod.vod_pic, 'http://s2:5244/d/tvbox/%E5%88%86%E5%AD%A3%E5%89%A7/poster.jpg?sign=SIG%3D%3A0');
    assert.equal((await vodOf('登录$/分季剧/')).vod_play_from, 'Season 1$$$Season 2');
  });

  T('开启 folderThumb 后目录显示各自的海报', async () => {
    const list = (await cat('海报$/')).list;
    assert.deepEqual(list.map((x) => x.vod_name), ['分季剧', '分段剧', '剧']);
    assert.equal(list[0].vod_pic, 'http://s2:5244/d/tvbox/%E5%88%86%E5%AD%A3%E5%89%A7/poster.jpg?sign=SIG%3D%3A0');
    assert.match(list[1].vod_pic, /^data:image/);
  });

  T('播放：直链、多字幕、弹幕、strm、旧版 id', async () => {
    await fresh();
    const [eps] = lines(await vodOf('登录$/剧/'));
    const vod = await h.play('登录', eps[0][1]);
    assert.equal(vod.url, 'http://s2:5244/d/tvbox/%E5%89%A7/S01E01.mkv?sign=SIG=:0');
    assert.equal(vod.header, undefined);
    assert.deepEqual(vod.subs, [
      { url: 'http://s2:5244/d/tvbox/%E5%89%A7/S01E01.chs.ASS?sign=SIG%3D%3A0', name: 'chs.ass', lang: 'zh', format: 'text/x-ssa' },
      { url: 'http://s2:5244/d/tvbox/%E5%89%A7/S01E01.eng.srt?sign=SIG%3D%3A0', name: 'eng.srt', lang: 'en', format: 'application/x-subrip' },
    ]);
    assert.equal(vod.subt, vod.subs[0].url);
    assert.equal(vod.danmaku, 'http://s2:5244/d/tvbox/%E5%89%A7/S01E01.xml?sign=SIG%3D%3A0');
    assert.equal((await h.play('登录', eps[3][1])).url, 'http://cdn.example/real.mp4');
    const old = await h.play('登录', '/剧/S01E02.mkv@@@S01E02.srt');
    assert.match(old.url, /S01E02\.mkv/);
    assert.match(old.subt, /\/d\/tvbox\/.*S01E02\.srt\?sign=/);
    assert.equal(old.subs[0].name, '默认.srt');
    const older = await h.play('登录', encodeURIComponent('/剧/S01E03.mkv'));
    assert.match(older.url, /S01E03\.mkv/);
    const [q] = lines(await vodOf('访客$/电影/'));
    assert.equal((await h.play('访客', q[2][1])).url, 'http://s1:5244/d/%E7%94%B5%E5%BD%B1/a%231%20%24x.mp4?sign=SIG=:0');
    assert.equal((await h.play('不存在', '/x.mkv')).url, '');
  });

  T('播放方式：/p 中转链接和自定义请求头；转码清晰度', async () => {
    await fresh();
    const id = '~' + ['P模式', '/电影/B 2.mkv'].map(encodeURIComponent).join('@@@');
    const vod = await h.play('', id);
    assert.equal(vod.url, 'http://s1:5244/p/%E7%94%B5%E5%BD%B1/B%202.mkv?sign=SIG%3D%3A0');
    assert.deepEqual(vod.header, { 'User-Agent': 'X' });
    assert.ok(state.log.every((x) => !x.url.endsWith('/api/fs/get')));
    const t = await h.play('', '~' + ['转码', '/电影/B 2.mkv'].map(encodeURIComponent).join('@@@'));
    assert.deepEqual(t.url, ['原画', 'http://s1:5244/d/%E7%94%B5%E5%BD%B1/B%202.mkv?sign=SIG=:0', 'FHD', 'http://cdn.example/fhd.m3u8', 'HD', 'http://cdn.example/hd.m3u8']);
  });

  T('字幕匹配：简体优先不受片名影响，精确匹配优先于前缀', async () => {
    TREE['/字幕'] = ['Discovery.S01E01.mkv', 'Discovery.S01E01.eng.srt', 'Discovery.S01E01.chs.srt', '1.mkv', '2.mkv', '12.srt', '1.srt'].map((n) => file(n));
    const [eps] = lines(await vodOf('访客$/字幕/'));
    const byName = Object.fromEntries(eps.map(([, id]) => [parts(id)[1], parts(id).slice(2)]));
    assert.deepEqual(byName['/字幕/Discovery.S01E01.mkv'], ['Discovery.S01E01.chs.srt', 'Discovery.S01E01.eng.srt']);
    assert.deepEqual(byName['/字幕/1.mkv'], ['1.srt']);
    assert.deepEqual(byName['/字幕/2.mkv'], []);
    delete TREE['/字幕'];
  });

  T('搜索：无需先浏览、各驱动平分名额、限定在起始目录、结果可进入详情', async () => {
    await fresh();
    assert.deepEqual((await h.search('S01E01', false)).list.map((x) => x.vod_id), ['登录$/剧/S01E01.mkv#search#', '登录$/分段剧/1-20/Show.S01E01.1080p.mkv#search#']);
    assert.deepEqual((await h.search('B 2', false)).list.map((x) => x.vod_id), ['全部$/电影/B 2.mkv#search#', '全部$/电影/B 2.jpg#search#']);
    assert.deepEqual((await h.search('x.mp4', false)).list.map((x) => x.vod_id), ['全部$/电影/a#1 $x.mp4#search#']);
    const dirs = (await h.search('  剧 ', false)).list;
    assert.equal(dirs[0].vod_id, '登录$/剧/#search#');
    assert.equal(dirs[0].vod_tag, 'folder');
    assert.equal((await vodOf(dirs[0].vod_id)).vod_name, '剧[搜]');
    assert.equal((await vodOf('登录$/剧#search##all#')).vod_name, '剧[搜]');
    const pdf = (await h.search('note', false)).list;
    assert.deepEqual(pdf.map((x) => x.vod_id), ['全部$/电影/note.pdf#search#']);
    assert.equal((await vodOf(pdf[0].vod_id)).vod_name, '电影[搜]');
    assert.deepEqual((await h.search('', false)).list, []);
    assert.deepEqual((await h.search('S01E01', false, '2')).list, []);
    await fresh('http://cfg/openlist.json;3');
    const few = (await h.search('E0', false)).list;
    assert.ok(few.length <= 3 && few.every((x) => x.vod_id.startsWith('登录$')));
    await fresh();
  });

  T('首页推荐取配置了 home 的目录', async () => {
    const list = (await h.homeVod()).list;
    assert.equal(list.length, 4);
    assert.ok(list.every((x) => x.vod_id.startsWith('分页$/电影/')));
  });

  T('WebDAV：PROPFIND 列目录、排除自身、解析各种写法', async () => {
    await fresh();
    const list = (await cat('DAV$/影视/')).list;
    assert.deepEqual(list.map((x) => [x.vod_name, x.vod_tag]), [['子目录', 'folder'], ['第 1 集 & 1.mkv', 'file']]);
    assert.equal(list[0].vod_id, 'DAV$/影视/子目录/');
    assert.equal(list[1].vod_id, 'DAV$/影视/第 1 集 & #1.mkv');
    assert.equal(list[1].vod_remarks, '25-10-05\t2KB🏷️');
    assert.equal(list[0].vod_remarks, '25-01-02\t 文件夹');
    assert.deepEqual(await names('DAV$/影视/子目录/'), ['深处的第2集.mp4']);
    assert.match((await names('DAV$/不存在/'))[0], /目录不存在/);
    assert.match((await names('匿名DAV$/'))[0], /认证失败/);
  });

  T('WebDAV：反向代理改写了路径前缀时不会把目录自身当成子目录', async () => {
    assert.deepEqual(await names('DAV2$/'), ['影视']);
    assert.deepEqual(await names('DAV2$/影视/'), ['子目录', '第 1 集 & 1.mkv']);
    assert.deepEqual(await names('DAV2$/影视/子目录/'), ['深处的第2集.mp4']);
  });

  T('WebDAV：播放带 Basic 认证头，字幕地址正确，递归搜索', async () => {
    const [[[name, id]]] = lines(await vodOf('DAV$/影视/第 1 集 & #1.mkv'));
    assert.equal(name, '第 1 集 & 1');
    const vod = await h.play('DAV', id);
    assert.equal(vod.url, 'http://dav:5005/dav/' + ['影视', '第 1 集 & #1.mkv'].map(encodeURIComponent).join('/'));
    assert.deepEqual(vod.header, { Authorization: DAV_AUTH });
    assert.equal(vod.subs[0].url, 'http://dav:5005/dav/' + ['影视', '第 1 集 & #1.srt'].map(encodeURIComponent).join('/'));
    assert.deepEqual((await h.search('第', false)).list.map((x) => x.vod_id), ['DAV$/影视/第 1 集 & #1.mkv#search#', 'DAV$/影视/子目录/深处的第2集.mp4#search#']);
  });

  T('WebDAV：壳子不支持 PROPFIND 时给出明确提示', async () => {
    for (const [shell, reg] of [['reject', /不支持 PROPFIND/], ['get', /不是 WebDAV 响应\(200\)/]]) {
      await fresh();
      state.shell = shell;
      assert.match((await names('DAV$/影视/'))[0], reg);
    }
    await fresh();
  });
}
