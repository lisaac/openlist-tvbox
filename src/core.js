/* ------------------------------------------------------------------ *
 * 核心逻辑。新旧壳子共用这一份：
 *   - 所有会发请求的函数都是生成器(function*)，需要发请求时 yield 一个描述，
 *     由入口文件里的驱动器去真正执行（旧壳子同步执行，新版 FongMi 异步执行）
 *   - 生成器之间用 yield* 调用；回调函数里不能 yield，需要循环时用 for
 *   - api* 函数返回普通对象，由入口决定是否序列化成字符串
 * ------------------------------------------------------------------ */

const VERSION = '20261221';
const UA = 'Mozilla/5.0'; //默认请求ua
const REQUEST_TIMEOUT = 10000;
const DEFAULT_SEARCH_LIMIT = 200;
const CACHE_TTL = 30 * 1000;
const NO_DATA = 'no_data';

const MEDIA_EXT = /\.(dff|dsf|mp3|aac|wav|wma|cda|flac|m4a|mid|mka|mp2|mpa|mpc|ape|ofr|ogg|opus|ra|wv|tta|ac3|dts|tak|webm|wmv|mpeg|mov|ram|swf|mp4|m4v|avi|rm|rmvb|flv|f4v|mpg|mkv|m3u8|ts|m2ts|mts|vob|iso|3gp|asf|strm)$/i;
const IMAGE_EXT = /\.(jpg|jpeg|png|webp|bmp|gif)$/i;
// 只保留播放器能外挂加载的文本字幕
const SUB_MIME = { srt: 'application/x-subrip', ass: 'text/x-ssa', ssa: 'text/x-ssa', vtt: 'text/vtt', ttml: 'application/ttml+xml' };
const SUBT_EXT = /\.(srt|ass|ssa|vtt|ttml)$/i;
const DEFAULT_HIDE = [/^\./, /^@eaDir$/i, /^#recycle$/i, /^\$RECYCLE\.BIN$/i, /^System Volume Information$/i, /^lost\+found$/i, /^Thumbs\.db$/i];
const ORDERS = ['vod_name_asc', 'vod_name_desc', 'vod_cn_asc', 'vod_cn_desc', 'vod_time_asc', 'vod_time_desc', 'vod_size_asc', 'vod_size_desc', 'none'];

var limit_search_show = DEFAULT_SEARCH_LIMIT; // 搜索结果上限
var searchDrivers = []; // 参与搜索的驱动名
var initError = ''; // 配置加载失败的原因
const __providers = {};
const __drives = {};

/* ------------------------------------------------------------------ *
 * 通用工具
 * ------------------------------------------------------------------ */

function isMedia(name) {
  return MEDIA_EXT.test(name || '');
}

function isSubt(name) {
  return SUBT_EXT.test(name || '');
}

function extOf(name) {
  const i = String(name).lastIndexOf('.');
  return i > 0 ? String(name).substring(i + 1).toLowerCase() : '';
}

/** 去掉扩展名 */
function stem(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.substring(0, i) : name;
}

/** 去掉末尾的 / */
function trimSlash(str) {
  return String(str || '').replace(/\/+$/, '');
}

/** 规范化为以 / 开头、不以 / 结尾的路径，根目录为 "/" */
function normPath(path) {
  return '/' + String(path || '').split('/').filter(it => it).join('/');
}

function joinPath(a, b) {
  return normPath(String(a || '') + '/' + String(b || ''));
}

function parentPath(path) {
  const p = normPath(path);
  return normPath(p.substring(0, p.lastIndexOf('/')));
}

function baseName(path) {
  const p = normPath(path);
  return p.substring(p.lastIndexOf('/') + 1);
}

/** 逐段转义，保证 # ? % 空格等字符不会破坏链接 */
function encodePath(path) {
  return normPath(path).split('/').map(encodeURIComponent).join('/');
}

function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch (e) {
    return text;
  }
}

function escapeReg(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 展示名里不能出现 TVBox 选集分隔符 */
function safeName(name) {
  return String(name).replace(/[$#]/g, '');
}

/** 取链接的 协议://主机 部分 */
function getHome(url) {
  const m = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]+)/i.exec(url || '');
  return m ? m[1] : '';
}

/** 把接口返回的时间统一成 "YYYY-MM-DD HH:mm:ss" */
function formatTime(value) {
  if (!value || typeof value !== 'string') return '';
  const parts = value.split('T');
  if (parts.length < 2) return value;
  return parts[0] + ' ' + parts[1].substring(0, 8);
}

function get_size(sz) {
  if (!(sz > 0)) {
    return "";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (sz >= 1024 && i < units.length - 1) {
    sz /= 1024;
    i++;
  }
  // 整数不显示小数位
  return sz.toFixed(2).replace(/\.00$/, '') + units[i];
}

// 相似度 0~100
function levenshteinDistance(str1, str2) {
  const len = Math.max(str1.length, str2.length);
  if (len === 0) return 100;
  return 100 - 100 * distance(str1, str2) / len;
}

/* ---------------- 排序 ---------------- */

/** 自然排序：数字段按数值比较，其余按字符比较（区分大小写），数字排在文字前 */
function naturalCompare(a, b) {
  const ax = String(a).match(/\d+|\D+/g) || [];
  const bx = String(b).match(/\d+|\D+/g) || [];
  let tie = 0;
  for (let i = 0; i < Math.min(ax.length, bx.length); i++) {
    const x = ax[i];
    const y = bx[i];
    const xd = /^\d/.test(x);
    const yd = /^\d/.test(y);
    if (xd && yd) {
      const xs = x.replace(/^0+(?=\d)/, '');
      const ys = y.replace(/^0+(?=\d)/, '');
      if (xs.length !== ys.length) return xs.length - ys.length;
      if (xs !== ys) return xs < ys ? -1 : 1;
      if (!tie) tie = x.length - y.length; // 数值相同，前导零少的在前
    } else if (xd !== yd) {
      return xd ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return (ax.length - bx.length) || tie;
}

/** 把汉字换成拼音首字母，用于中英混排 */
function pinyinKey(name) {
  let out = '';
  for (let i = 0; i < name.length; i++) {
    out += checkCh(name.charAt(i)).charAt(0).toLowerCase();
  }
  return out;
}

function sortVods(list, order) {
  if (!order || order === 'none') return list;
  const i = order.lastIndexOf('_');
  const key = order.substring(0, i);
  const sign = order.substring(i + 1) === 'desc' ? -1 : 1;
  if (key === 'vod_time' || key === 'vod_size') {
    // 时间是 "YYYY-MM-DD HH:mm:ss"，直接按字符串比较，不依赖引擎的日期解析
    const value = key === 'vod_size' ? (it => Number(it.vod_size) || 0) : (it => String(it.vod_time || ''));
    return list.sort((a, b) => {
      a = value(a);
      b = value(b);
      return sign * (a < b ? -1 : (a > b ? 1 : 0));
    });
  }
  if (key === 'vod_cn') {
    const keys = {};
    list.forEach(it => {
      keys[it.vod_name] = pinyinKey(it.vod_name);
    });
    return list.sort((a, b) => sign * (naturalCompare(keys[a.vod_name], keys[b.vod_name]) || naturalCompare(a.vod_name, b.vod_name)));
  }
  return list.sort((a, b) => sign * naturalCompare(a.vod_name, b.vod_name));
}

/* ---------------- 请求 ---------------- */

/**
 * 发一个 http 请求。yield 出去的 { url, opt } 由入口的驱动器交给壳子的 req 执行。
 * - JSON 请求只传 data(对象)，由壳子序列化；原始请求体用 body，两者不能同时给
 * - 任何失败都返回 json() 为 null 的对象，不抛异常
 */
function* http(url, options) {
  options = options || {};
  const opt = Object.assign({}, options);
  const headers = {};
  Object.keys(options.headers || {}).forEach(k => {
    const v = options.headers[k];
    if (v !== undefined && v !== null && v !== '') {
      headers[k] = String(v);
    }
  });
  const keys = Object.keys(headers).map(it => it.toLowerCase());
  if (opt.method === 'POST' && opt.data && !keys.includes('content-type')) {
    headers['Content-Type'] = 'application/json';
  }
  const referer = getHome(url);
  if (!keys.includes('referer') && /^[\x20-\x7e]+$/.test(referer)) { // 请求头里不能有非 ASCII 字符
    headers['Referer'] = referer;
  }
  if (!keys.includes('user-agent')) {
    headers['User-Agent'] = UA;
  }
  opt.headers = headers;
  opt.timeout = options.timeout || REQUEST_TIMEOUT;
  const res = (yield { url: url, opt: opt }) || {};
  const content = typeof res.content === 'string' ? res.content : '';
  if (res.error) {
    console.log(`请求失败 ${getHome(url)}: ${res.error}`);
  }
  return {
    code: Number(res.code) || 0,
    error: res.error ? String(res.error) : '',
    headers: res.headers || {},
    content: content,
    text() {
      return content;
    },
    json() {
      if (!content) return null;
      try {
        return JSON.parse(content);
      } catch (e) {
        return null;
      }
    }
  };
}

function* guard(gen) {
  try {
    return { value: yield* gen };
  } catch (e) {
    return { error: e };
  }
}

/** 同时跑多个生成器（新壳子并发，旧壳子依次），返回 [{ value } | { error }] */
function* settle(gens) {
  if (gens.length === 0) return [];
  return yield { all: gens.map(guard) };
}

/* ------------------------------------------------------------------ *
 * Provider：每种共享方式实现同一组接口
 *
 *   *list(path)             -> [{ name, isDir, size, time, thumb }]   失败时抛 Error
 *   fileUrl(path, item)     -> string       固定地址(图片、字幕、nfo)，item 是 list 返回的条目
 *   header                  -> object       访问 fileUrl 需要带的请求头
 *   *resolve(path)          -> { url, header, alts }                   播放地址，alts 为 [[名称, 地址]]
 *   *search(wd, limit, dir) -> [{ name, path, isDir }]                 可选，path 相对驱动根目录
 *
 * 新增一种共享方式：实现上述接口后 registerProvider('类型名', 工厂函数)，
 * 配置里用 "type": "类型名" 选择。
 * ------------------------------------------------------------------ */

function registerProvider(type, factory) {
  __providers[type] = factory;
}

/** 给 list 加一层短时缓存：浏览、详情、取字幕会连续列同一个目录 */
function cachedList(fetch) {
  const cache = {}; // path -> { at, items }
  return function* (path) {
    path = normPath(path);
    const hit = cache[path];
    if (hit && Date.now() - hit.at < CACHE_TTL) return hit.items;
    const items = yield* fetch(path);
    const keys = Object.keys(cache);
    if (keys.length >= 100) {
      keys.forEach(k => delete cache[k]);
    }
    cache[path] = { at: Date.now(), items: items };
    return items;
  };
}

/* ---------------- OpenList / AList v3 ---------------- */

/**
 * 配置项：
 *   server          服务器地址
 *   realStartPage   当前用户的「基本目录」，用于拼接 /d 直链、还原搜索结果路径
 *   username/password  登录账号，不填为访客
 *   pathPassword    根目录的目录密码
 *   params          按目录设置额外参数，如 { "/私密": { "password": "123" } }
 *   headers         附加请求头
 *   playMode        raw(默认，向服务器要直链) / d(/d 链接，302) / p(/p 链接，服务器中转)
 *   transcode       true 时额外请求阿里云盘的转码清晰度
 */
function createOpenlistDrive(item) {
  const server = trimSlash(item.server);
  const basePath = normPath(item.realStartPage || '/');
  const canLogin = !!(item.username && item.password);
  const params = Object.assign({}, item.params);
  // 兼容旧配置：没有用户名时，password 表示根目录的目录密码
  const rootPassword = item.pathPassword || (!canLogin ? item.password : '');
  if (rootPassword) {
    params['/'] = Object.assign({}, params['/'], { password: rootPassword });
  }
  // 最长前缀优先
  const paramKeys = Object.keys(params).map(k => [normPath(k), params[k]]).sort((a, b) => b[0].length - a[0].length);
  const playMode = item.playMode || (item.playRaw === false ? 'd' : 'raw');
  let token = '';

  function getParams(path) {
    const hit = paramKeys.find(([k]) => k === '/' || path === k || path.startsWith(k + '/'));
    return Object.assign({ password: '' }, hit ? hit[1] : null, { path: path });
  }

  function* login() {
    token = '';
    const res = (yield* http(server + '/api/auth/login', {
      method: 'POST',
      data: { username: item.username, password: item.password }
    })).json();
    if (!res) throw new Error(`无法连接 ${server}`);
    if (res.code !== 200 || !res.data || !res.data.token) {
      throw new Error(`登录失败: ${res.message || res.code}`);
    }
    token = res.data.token;
  }

  function* call(api, data, retried) {
    if (canLogin && !token) yield* login();
    const headers = Object.assign({}, item.headers);
    if (token) headers.Authorization = token;
    const res = (yield* http(server + api, { method: 'POST', data: data, headers: headers })).json();
    if (!res) throw new Error(`无法连接 ${server}`);
    if (res.code === 401 && canLogin && !retried) { // token 过期，重新登录一次
      token = '';
      return yield* call(api, data, true);
    }
    if (res.code !== 200) throw new Error(res.message || `错误码 ${res.code}`);
    return res.data;
  }

  const list = cachedList(function* (path) {
    const data = yield* call('/api/fs/list', Object.assign(getParams(path), { page: 1, per_page: 0, refresh: false }));
    // 空目录时 content 为 null
    return ((data && data.content) || []).map(it => ({
      name: it.name,
      isDir: !!it.is_dir,
      size: it.size || 0,
      time: formatTime(it.modified),
      thumb: it.thumb || '',
      sign: it.sign || ''
    }));
  });

  // /d 后面是服务器上的真实路径，需要补上用户的基本目录
  function fileUrl(path, it, prefix) {
    const sign = it && it.sign;
    return server + (prefix || '/d') + encodePath(joinPath(basePath, path)) + (sign ? '?sign=' + encodeURIComponent(sign) : '');
  }

  function* signOf(path) {
    try {
      const name = baseName(path);
      const it = (yield* list(parentPath(path))).find(x => x.name === name);
      return it ? it.sign : '';
    } catch (e) {
      return '';
    }
  }

  function* resolve(path) {
    path = normPath(path);
    let url = '';
    let sign;
    if (playMode === 'raw') {
      try {
        const data = yield* call('/api/fs/get', getParams(path));
        if (data) {
          url = data.raw_url || '';
          sign = data.sign || '';
        }
      } catch (e) {
        console.log(`fs/get 失败，改用 /d 链接: ${e.message}`);
      }
    }
    if (!url) {
      if (sign === undefined) sign = yield* signOf(path);
      url = fileUrl(path, { sign: sign }, playMode === 'p' ? '/p' : '/d');
    }
    const alts = [];
    if (item.transcode) {
      try {
        const data = yield* call('/api/fs/other', Object.assign(getParams(path), { method: 'video_preview' }));
        const info = data && data.video_preview_play_info;
        ((info && info.live_transcoding_task_list) || []).forEach(t => {
          if (t && t.url && t.status === 'finished') alts.unshift([String(t.template_id), t.url]);
        });
      } catch (e) {
        console.log(`获取转码清晰度失败: ${e.message}`);
      }
    }
    return { url: url, header: {}, alts: alts };
  }

  function* search(wd, limit, dir) {
    const data = yield* call('/api/fs/search', {
      parent: normPath(dir),
      keywords: wd,
      scope: Number(item.searchScope) || 0, // 0 全部 1 仅文件夹 2 仅文件
      page: 1,
      per_page: Math.min(Math.max(limit * 4, 50), 500), // 多取一些，后面还要过滤掉非媒体文件
      password: getParams('/').password
    });
    return ((data && data.content) || []).map(it => {
      // 索引里是真实路径，去掉与用户基本目录重叠的前缀
      let parent = normPath(it.parent);
      if (basePath !== '/' && (parent === basePath || parent.startsWith(basePath + '/'))) {
        parent = normPath(parent.substring(basePath.length));
      }
      return { name: it.name, path: joinPath(parent, it.name), isDir: !!it.is_dir };
    });
  }

  return { list, fileUrl, header: {}, resolve, search };
}

registerProvider('openlist', createOpenlistDrive);
registerProvider('alist', createOpenlistDrive);

/* ---------------- WebDAV ---------------- */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** UTF-8 字符串转 base64（QuickJS 里不保证有 btoa） */
function base64(str) {
  const bytes = [];
  encodeURIComponent(str).replace(/%([0-9A-F]{2})|[\s\S]/g, (m, hex) => {
    bytes.push(hex ? parseInt(hex, 16) : m.charCodeAt(0));
    return '';
  });
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64[n & 63] : '=';
  }
  return out;
}

function decodeXml(text) {
  return String(text || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (m, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (m, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

/** 取 XML 标签内容，忽略命名空间前缀(D: d: lp1: 等)；all 为 true 时返回全部匹配 */
function xmlTag(xml, tag, all) {
  const re = new RegExp('<(?:[\\w-]+:)?' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?' + tag + '>', 'gi');
  const out = [];
  let m;
  while ((m = re.exec(xml))) {
    out.push(decodeXml(m[1]).trim());
    if (!all) break;
  }
  return all ? out : (out[0] || '');
}

const MONTHS = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };

/** "Sun, 12 Oct 2025 08:09:10 GMT" -> "2025-10-12 08:09:10" */
function formatHttpDate(value) {
  const m = /(\d{1,2})\s+([A-Za-z]{3})[a-z]*\s+(\d{4})\s+(\d{2}:\d{2}:\d{2})/.exec(value || '');
  if (!m || !MONTHS[m[2].toLowerCase()]) return formatTime(value);
  return `${m[3]}-${MONTHS[m[2].toLowerCase()]}-${('0' + m[1]).slice(-2)} ${m[4]}`;
}

/** href 可能是完整地址也可能只有路径；逐段解码，个别段解码失败不影响其它段 */
function hrefPath(href) {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(href)) {
    href = href.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '').split(/[?#]/)[0];
  }
  return '/' + href.split('/').filter(it => it).map(safeDecode).join('/');
}

/** 解析 PROPFIND 的 207 响应，selfPath 是被列目录自身的路径(已解码)，需要从结果里排除 */
function parseMultistatus(xml, selfPath) {
  const blocks = xml.match(/<(?:[\w-]+:)?response[\s>][\s\S]*?<\/(?:[\w-]+:)?response>/gi) || [];
  const entries = [];
  blocks.forEach(block => {
    const href = xmlTag(block, 'href');
    if (!href) return;
    const path = hrefPath(href);
    entries.push({
      path: path,
      name: path.substring(path.lastIndexOf('/') + 1),
      isDir: /<(?:[\w-]+:)?collection[\s/>]/i.test(block),
      size: Number(xmlTag(block, 'getcontentlength')) || 0,
      time: formatHttpDate(xmlTag(block, 'getlastmodified')),
      thumb: ''
    });
  });
  // 响应里总包含目录自身。服务器经过反向代理时路径前缀可能和配置的不一样，
  // 这时把“是其它所有条目上级”的那个目录当作自身
  let self = entries.findIndex(e => e.path === selfPath);
  if (self < 0) {
    self = entries.findIndex(e => e.isDir && entries.every(o => o === e || o.path.startsWith(e.path === '/' ? '/' : e.path + '/')));
  }
  return entries.filter((e, i) => i !== self && e.name);
}

/**
 * 列目录使用 PROPFIND，需要壳子支持该方法。
 * 配置项：
 *   server             WebDAV 根地址，可带路径，如 http://nas:5005/dav
 *   username/password  Basic 认证账号，不填为匿名
 *   headers            附加请求头
 */
function createWebdavDrive(item) {
  const server = trimSlash(item.server);
  const rootPath = hrefPath(server);
  const auth = Object.assign({}, item.headers);
  if (item.username) {
    auth.Authorization = 'Basic ' + base64(item.username + ':' + (item.password || ''));
  }
  const BODY = '<?xml version="1.0" encoding="utf-8"?><D:propfind xmlns:D="DAV:"><D:prop><D:resourcetype/><D:getcontentlength/><D:getlastmodified/></D:prop></D:propfind>';

  function fileUrl(path) {
    return server + (normPath(path) === '/' ? '' : encodePath(path));
  }

  const list = cachedList(function* (path) {
    const res = yield* http(fileUrl(path) + '/', {
      method: 'PROPFIND',
      headers: Object.assign({ 'Depth': '1', 'Content-Type': 'application/xml; charset=utf-8' }, auth),
      body: BODY
    });
    if (!/multistatus/i.test(res.content)) {
      if (/unsupported method/i.test(res.error)) throw new Error('当前壳子不支持 PROPFIND，请升级或改用 OpenList 挂载');
      if (res.code === 401 || res.code === 403) throw new Error(`WebDAV 认证失败(${res.code})`);
      if (res.code === 404) throw new Error('目录不存在');
      if (!res.code && !res.content) throw new Error(`无法连接 ${getHome(server)}`);
      throw new Error(`不是 WebDAV 响应(${res.code || '无状态码'})，可能是壳子不支持 PROPFIND 或地址不对`);
    }
    return parseMultistatus(res.content, joinPath(rootPath, path));
  });

  function* resolve(path) {
    return { url: fileUrl(path), header: Object.assign({}, auth), alts: [] };
  }

  // WebDAV 没有索引；配置了 search 时由通用层递归列目录来搜
  return { list, fileUrl, header: auth, resolve };
}

registerProvider('webdav', createWebdavDrive);

/* ------------------------------------------------------------------ *
 * 驱动通用层
 * ------------------------------------------------------------------ */

function getDrive(name) {
  const drive = __drives[name];
  if (!drive) throw new Error(`未找到驱动 ${name}`);
  return drive;
}

function compileHide(list) {
  const out = DEFAULT_HIDE.slice();
  (Array.isArray(list) ? list : []).forEach(text => {
    try {
      out.push(new RegExp(text, 'i'));
    } catch (e) {
      out.push(new RegExp(escapeReg(text), 'i'));
    }
  });
  return out;
}

/** 列目录并去掉被隐藏的条目 */
function* listDir(drive, path) {
  const items = yield* drive.list(path);
  return items.filter(it => !drive.hide.some(re => re.test(it.name)));
}

function isPlayable(drive, item) {
  return !item.isDir && (drive.showAll || isMedia(item.name));
}

/** 图片地址。需要认证头时按 FongMi 的约定附在地址后面 */
function imageUrl(drive, path, item) {
  const url = drive.fileUrl(path, item);
  return Object.keys(drive.header).length > 0 ? url + '@Headers=' + JSON.stringify(drive.header) : url;
}

/** 目录里的海报图：poster / folder / cover / thumb */
function findPoster(items) {
  const names = ['poster', 'folder', 'cover', 'thumb'];
  let best = null;
  let rank = names.length;
  items.forEach(it => {
    if (it.isDir || !IMAGE_EXT.test(it.name)) return;
    const i = names.indexOf(stem(it.name).toLowerCase());
    if (i >= 0 && i < rank) {
      rank = i;
      best = it;
    }
  });
  return best;
}

/** 没有索引的驱动：从起始目录逐层列目录，按文件名匹配 */
function* walkSearch(drive, wd, limit, start) {
  const words = wd.toLowerCase().split(' ').filter(it => it);
  const found = [];
  let level = [normPath(start)];
  let budget = drive.searchDirs;
  for (let depth = 0; depth <= drive.searchDepth && level.length > 0 && budget > 0 && found.length < limit; depth++) {
    const dirs = level.slice(0, budget);
    budget -= dirs.length;
    const results = yield* settle(dirs.map(dir => listDir(drive, dir)));
    level = [];
    results.forEach((res, i) => {
      (res.value || []).forEach(it => {
        const path = joinPath(dirs[i], it.name);
        const name = it.name.toLowerCase();
        if (words.every(w => name.includes(w))) found.push({ name: it.name, path: path, isDir: it.isDir });
        if (it.isDir) level.push(path);
      });
    });
  }
  return found;
}

/* ------------------------------------------------------------------ *
 * 爬虫接口
 * ------------------------------------------------------------------ */

function* loadConfig(ext) {
  if (ext && typeof ext == 'object') {
    return ext;
  }
  if (typeof ext != 'string' || !ext.trim()) {
    throw new Error('ext 为空');
  }
  ext = ext.trim();
  if (/^https?:\/\//i.test(ext)) {
    // ext 可写成 "配置地址;搜索结果上限"
    const parts = ext.split(';');
    limit_search_show = Number(parts[1]) || DEFAULT_SEARCH_LIMIT;
    const data = (yield* http(parts[0])).json();
    if (!data) throw new Error('配置文件获取失败或不是合法 JSON: ' + getHome(parts[0]));
    return data;
  }
  try {
    return JSON.parse(ext);
  } catch (e) {
    throw new Error('ext 既不是 http 地址也不是合法 JSON，请填写配置文件的完整地址');
  }
}

function* apiInit(ext) {
  console.log("当前版本号:" + VERSION);
  Object.keys(__drives).forEach(k => delete __drives[k]);
  searchDrivers = [];
  initError = '';
  limit_search_show = DEFAULT_SEARCH_LIMIT;
  try {
    const data = yield* loadConfig(ext);
    const items = Array.isArray(data) ? data : (data && Array.isArray(data.drives) ? data.drives : []);
    items.forEach(item => {
      try {
        if (!item || !item.name || !item.server) {
          throw new Error('缺少 name 或 server');
        }
        const type = item.type || 'openlist';
        const factory = __providers[type];
        if (!factory) {
          throw new Error(`不支持的类型 ${type}`);
        }
        const name = safeName(item.name).replace(/@@@/g, '');
        const drive = Object.assign(factory(item), {
          name: name,
          type: type,
          startPage: normPath(item.startPage || '/'),
          showAll: item.showAll === true, //默认只显示 音视频和文件夹
          searchable: !!item.search,
          order: ORDERS.includes(item.order) ? item.order : 'vod_name_asc',
          hide: compileHide(item.hide),
          pageSize: Number(item.pageSize) > 0 ? Math.floor(Number(item.pageSize)) : 0,
          folderThumb: item.folderThumb === true,
          nfo: item.nfo !== false,
          group: item.group !== false,
          shortName: item.shortName !== false,
          home: item.home === true ? normPath(item.startPage || '/') : (typeof item.home === 'string' ? normPath(item.home) : ''),
          playHeaders: Object.assign({}, item.playHeaders),
          searchDepth: Number(item.searchDepth) >= 0 ? Number(item.searchDepth) : 3,
          searchDirs: Number(item.searchDirs) > 0 ? Number(item.searchDirs) : 40,
          indexed: true
        });
        if (typeof drive.search !== 'function') {
          drive.indexed = false;
          drive.search = function (wd, limit, dir) {
            return walkSearch(drive, wd, limit, dir);
          };
        }
        __drives[name] = drive;
      } catch (e) {
        console.log(`驱动 ${item && item.name} 配置无效: ${e.message}`);
      }
    });
    const names = Object.keys(__drives);
    if (names.length === 0) throw new Error('配置里没有可用的驱动');
    // 都没标 search 时取第一个有索引的驱动；递归搜索较慢，必须显式开启
    searchDrivers = names.filter(k => __drives[k].searchable);
    if (searchDrivers.length === 0) {
      searchDrivers = names.filter(k => __drives[k].indexed).slice(0, 1);
    }
    console.log('init执行完毕, 驱动:' + names.join(','));
  } catch (e) {
    initError = e.message;
    console.log(`init 失败: ${e.message}`);
  }
}

/** 解析 "驱动名$路径"，返回驱动、规范化路径以及原始路径是否以 / 结尾 */
function parseId(tid) {
  let id = String(tid);
  const legacy = /#all#/.test(id.substring(id.length - 14)); // 旧版 id 的后缀
  id = id.replace(/(#all#|#search#)+$/, '');
  // 旧版分类 id 的末尾可能带 "@@@字幕文件名"
  const at = id.lastIndexOf('@@@');
  if (at > 0 && isSubt(id.substring(at + 3))) id = id.substring(0, at);
  const index = id.indexOf('$');
  if (index < 0) throw new Error(`无效的 id: ${id}`);
  const raw = id.substring(index + 1);
  return { drive: getDrive(id.substring(0, index)), path: normPath(raw), isDir: raw.endsWith('/'), legacy: legacy };
}

function makeId(drive, path, isDir) {
  path = normPath(path);
  return `${drive.name}$${path}${isDir && path !== '/' ? '/' : ''}`;
}

function errorVod(message) {
  return {
    vod_id: NO_DATA,
    vod_name: message,
    vod_pic: Pic404,
    vod_tag: 'file',
    vod_remarks: '出错了'
  };
}

function pageResult(list, page, pagecount, total) {
  return {
    'page': page || 1,
    'pagecount': pagecount || 1,
    'limit': list.length,
    'total': total === undefined ? list.length : total,
    'list': list,
  };
}

function apiHome() {
  const names = Object.keys(__drives);
  if (names.length === 0) {
    return { 'class': [{ type_id: NO_DATA, type_name: '配置错误', type_flag: '1' }], 'filters': {} };
  }
  const classes = names.map(key => ({
    type_id: makeId(__drives[key], __drives[key].startPage, true),
    type_name: key,
    type_flag: '1',
  }));
  const filters = [{
    'key': 'order', 'name': '排序', 'value': [{ 'n': '名称⬆️', 'v': 'vod_name_asc' }, { 'n': '名称⬇️', 'v': 'vod_name_desc' },
    { 'n': '中英⬆️', 'v': 'vod_cn_asc' }, { 'n': '中英⬇️', 'v': 'vod_cn_desc' },
    { 'n': '日期⬆️', 'v': 'vod_time_asc' }, { 'n': '日期⬇️', 'v': 'vod_time_desc' },
    { 'n': '大小⬆️', 'v': 'vod_size_asc' }, { 'n': '大小⬇️', 'v': 'vod_size_desc' }, { 'n': '无', 'v': 'none' }]
  }];
  const filter_dict = {};
  classes.forEach(it => {
    filter_dict[it.type_id] = filters;
  });
  return { 'class': classes, 'filters': filter_dict };
}

/* ---------------- 字幕匹配 ---------------- */

const ZH_HANS = /(^|[._\-\s\[(])(chs|sc|gb|zh|zho|chi|cn|zh[-_]?(cn|hans)|简体?|简中|中文|中字)($|[._\-\s\])&])/i;
const ZH_HANT = /(^|[._\-\s\[(])(cht|tc|big5|zh[-_]?(tw|hk|hant)|繁体?|繁中)($|[._\-\s\])&])/i;

/**
 * 给每个视频找字幕，返回 { 视频文件名: [字幕文件名, ...] }，最合适的排在最前
 * 1. 字幕名与视频名相同，或以“视频名 + 分隔符”开头，视为同一集
 * 2. 剩下的字幕按编辑距离归到最相似的那个视频；目录里有多个视频时相似度需大于 60，
 *    只有一个视频时不设门槛（电影目录里字幕常常与视频名不同）
 * 同一视频的多个字幕按 简体 > 繁体 > 其它 排序
 */
function matchSubs(mediaNames, subNames) {
  const found = {}; // media -> [{ sub, score }]
  if (mediaNames.length === 0 || subNames.length === 0) return {};
  const medias = mediaNames.map(name => ({ name: name, stem: stem(name).toLowerCase() }));
  const assign = (media, sub, score, tail) => {
    if (ZH_HANS.test(tail)) score += 5;
    else if (ZH_HANT.test(tail)) score += 3;
    (found[media] = found[media] || []).push({ sub: sub, score: score });
  };
  const rest = [];
  subNames.forEach(sub => {
    const s = stem(sub).toLowerCase();
    let hit = null;
    medias.forEach(m => {
      if (s === m.stem || (s.startsWith(m.stem) && /[._\-\s\[(]/.test(s.charAt(m.stem.length)))) {
        if (!hit || m.stem.length > hit.stem.length) hit = m;
      }
    });
    if (hit) {
      assign(hit.name, sub, s === hit.stem ? 300 : 250, s.substring(hit.stem.length));
    } else {
      rest.push(sub);
    }
  });
  if (medias.length === 1) {
    rest.forEach(sub => assign(medias[0].name, sub, levenshteinDistance(stem(sub).toLowerCase(), medias[0].stem), stem(sub)));
  } else if (medias.length * rest.length <= 20000) {
    rest.forEach(sub => {
      const s = stem(sub).toLowerCase();
      let best = null;
      let bestScore = 60;
      medias.forEach(m => {
        const l = levenshteinDistance(s, m.stem);
        if (l > bestScore) {
          bestScore = l;
          best = m;
        }
      });
      if (best) assign(best.name, sub, bestScore, stem(sub));
    });
  }
  const result = {};
  Object.keys(found).forEach(media => {
    result[media] = found[media].sort((a, b) => b.score - a.score).slice(0, 8).map(it => it.sub);
  });
  return result;
}

/** 字幕在播放器里显示的名称：去掉与视频名相同的部分 */
function subLabel(sub, media) {
  const s = stem(sub);
  const m = stem(media);
  const tail = s.toLowerCase().startsWith(m.toLowerCase()) ? s.substring(m.length).replace(/^[._\-\s\[(]+|[\])]+$/g, '') : s;
  return (tail || '默认') + '.' + extOf(sub);
}

function subLang(sub) {
  const s = stem(sub);
  if (ZH_HANS.test(s) || ZH_HANT.test(s)) return 'zh';
  if (/(^|[._\-\s\[(])(en|eng|english|英文?)($|[._\-\s\])&])/i.test(s)) return 'en';
  return '';
}

/* ---------------- 列表 ---------------- */

/** 把目录条目转成 TVBox 的 vod 列表(未排序) */
function* buildVods(drive, path, items) {
  const shown = items.filter(item => item.isDir || isPlayable(drive, item));
  const files = items.filter(it => !it.isDir);
  const images = {}; // 小写文件名(去扩展名) -> 条目
  files.forEach(it => {
    if (IMAGE_EXT.test(it.name)) images[stem(it.name).toLowerCase()] = it;
  });
  const poster = findPoster(files);
  const subs = matchSubs(shown.filter(it => !it.isDir).map(it => it.name), files.filter(it => isSubt(it.name)).map(it => it.name));
  const dirPics = {};
  if (drive.folderThumb) { // 进每个子目录找海报，多一轮请求
    const dirs = shown.filter(it => it.isDir).slice(0, 30);
    const results = yield* settle(dirs.map(d => listDir(drive, joinPath(path, d.name))));
    results.forEach((res, i) => {
      const p = res.value && findPoster(res.value);
      if (p) dirPics[dirs[i].name] = imageUrl(drive, joinPath(joinPath(path, dirs[i].name), p.name), p);
    });
  }
  const picOf = item => {
    if (item.isDir) return dirPics[item.name] || PicOpenlist;
    if (IMAGE_EXT.test(item.name)) return imageUrl(drive, joinPath(path, item.name), item);
    const s = stem(item.name).toLowerCase();
    const hit = images[s] || images[s + '-poster'] || images[s + '-thumb'] || images[s + '.poster'] || images[s + '-fanart'];
    if (hit) return imageUrl(drive, joinPath(path, hit.name), hit);
    if (item.thumb) return item.thumb;
    return poster ? imageUrl(drive, joinPath(path, poster.name), poster) : '';
  };
  return shown.map(item => {
    let remark = item.time.split(' ')[0].substring(2) + '\t' + get_size(item.size);
    if (item.isDir) remark += ' 文件夹';
    if (subs[item.name]) remark += '🏷️';
    return {
      'vod_id': makeId(drive, joinPath(path, item.name), item.isDir),
      'vod_name': safeName(item.name),
      'vod_pic': picOf(item),
      'vod_time': item.time,
      'vod_size': item.size,
      'vod_tag': item.isDir ? 'folder' : 'file',
      'vod_remarks': remark
    };
  });
}

function* apiCategory(tid, pg, filter, extend) {
  pg = Math.max(1, Number(pg) || 1);
  if (tid === NO_DATA) {
    return pageResult(initError && pg === 1 ? [errorVod(initError)] : []);
  }
  const fl = (filter && extend && typeof extend === 'object') ? extend : {};
  let drive, list;
  try {
    const parsed = parseId(tid);
    drive = parsed.drive;
    if (!drive.pageSize && pg > 1) return pageResult([]);
    list = yield* buildVods(drive, parsed.path, yield* listDir(drive, parsed.path));
  } catch (e) {
    console.log(`category 失败: ${e.message}`);
    return pageResult(pg === 1 ? [errorVod(e.message)] : []);
  }
  list = sortVods(list, ORDERS.includes(fl.order) ? fl.order : drive.order);
  if (!drive.pageSize) return pageResult(list);
  const total = list.length;
  const pagecount = Math.max(1, Math.ceil(total / drive.pageSize));
  return pageResult(list.slice((pg - 1) * drive.pageSize, pg * drive.pageSize), pg, pagecount, total);
}

/** 首页推荐：配置了 home 的驱动，取该目录下最近更新的内容 */
function* apiHomeVod() {
  const drives = Object.keys(__drives).map(k => __drives[k]).filter(d => d.home);
  let list = [];
  const results = yield* settle(drives.map(d => listDir(d, d.home)));
  for (let i = 0; i < drives.length; i++) {
    if (!results[i].value) continue;
    try {
      const vods = yield* buildVods(drives[i], drives[i].home, results[i].value);
      list = list.concat(sortVods(vods, 'vod_time_desc').slice(0, 20));
    } catch (e) {
      console.log(`首页推荐 ${drives[i].name} 失败: ${e.message}`);
    }
  }
  return { list: list };
}

/* ---------------- 详情 ---------------- */

const SEASON_RE = /^(season|series|s)[\s._-]*\d+|第\s*[\d一二三四五六七八九十百]+\s*[季部]|^(specials?|sp|ova|oad|extras?)$|特别篇|番外|花絮/i;
const QUALITY_RE = /\d{3,4}[pi]($|[^a-z0-9])|(^|[^a-z0-9])[248]k($|[^a-z0-9])|[xh]\.?26[45]|hevc|blu-?ray|web-?dl|remux|(^|[^a-z0-9])(hdr|sdr|dv)($|[^a-z0-9])/i;

/**
 * 子目录的归类：
 *   line   各自成为一条播放线路：分季(Season 1、第二季、SP)、不同清晰度(1080p、4K)
 *   batch  同一部剧被拆成的若干段(1-20、21-40、Part 1、Disc 2)：
 *          名字里的数字换成 # 后相同的目录属于同一组，合并成一条连续的选集
 *   other  其它
 */
function folderKind(name) {
  if (SEASON_RE.test(name) || QUALITY_RE.test(name)) return { kind: 'line', key: 'line' };
  if (/\d/.test(name)) return { kind: 'batch', key: name.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim() };
  return { kind: 'other', key: '' };
}

/** 目录里可播放的文件，连同各自的字幕、弹幕文件名 */
function dirEntries(drive, dir, items) {
  const files = sortVods(items.filter(it => isPlayable(drive, it)).map(it => ({ vod_name: it.name })), drive.order === 'none' ? 'none' : 'vod_name_asc');
  const others = items.filter(it => !it.isDir);
  const subs = matchSubs(files.map(it => it.vod_name), others.filter(it => isSubt(it.name)).map(it => it.name));
  const danmaku = {};
  others.forEach(it => {
    if (/\.xml$/i.test(it.name)) danmaku[stem(it.name).toLowerCase()] = it.name;
  });
  return files.map(f => {
    const name = f.vod_name;
    const extras = (subs[name] || []).slice();
    const dm = danmaku[stem(name).toLowerCase()];
    if (dm && dm !== name) extras.push(dm);
    return { name: name, path: joinPath(dir, name), extras: extras };
  });
}

/**
 * 选集名精简：去掉各集共同的前缀和后缀，只留下不同的部分。
 * 不会把一串数字从中间切开；精简后出现空名或重名时保持原样。
 */
function shortNames(names) {
  const stems = names.map(stem);
  if (stems.length < 2) return stems;
  const first = stems[0];
  let pre = first.length;
  let suf = first.length;
  stems.forEach(s => {
    let i = 0;
    while (i < pre && i < s.length && s[i] === first[i]) i++;
    pre = i;
    let j = 0;
    while (j < suf && j < s.length && s[s.length - 1 - j] === first[first.length - 1 - j]) j++;
    suf = j;
  });
  while (pre > 0 && /\d/.test(first[pre - 1])) pre--;
  while (suf > 0 && /\d/.test(first[first.length - suf])) suf--;
  const minLen = Math.min.apply(null, stems.map(s => s.length));
  if (pre + suf < 3 || pre + suf >= minLen) {
    if (pre + suf < 3) return stems;
    suf = Math.max(0, minLen - pre - 1);
  }
  const trim = /^[\s._\-\[\]()【】]+|[\s._\-\[\]()【】]+$/g;
  const out = stems.map(s => s.substring(pre, s.length - suf).replace(trim, ''));
  const seen = {};
  for (let i = 0; i < out.length; i++) {
    if (!out[i] || seen[out[i]]) return stems;
    seen[out[i]] = true;
  }
  return out;
}

/**
 * 以 dir 为起点组织播放线路，返回 { root, items, lines: [{ name, entries, dirs }] }
 * - dir 自己是“分季/分段”目录且有同类的同级目录时，改以上级目录为根，把它们都收进来
 * - 根目录下的子目录按 folderKind 归类：分段目录合并成一条线路，分季目录各一条
 */
function* buildLines(drive, dir) {
  let root = dir;
  let items = yield* listDir(drive, dir);
  if (!drive.group) {
    return { root: root, items: items, lines: [{ name: '', entries: dirEntries(drive, dir, items), dirs: [dir] }] };
  }
  if (dir !== '/' && dir !== drive.startPage && items.some(it => isPlayable(drive, it))) {
    const mine = folderKind(baseName(dir));
    if (mine.kind !== 'other') {
      try {
        const up = yield* listDir(drive, parentPath(dir));
        const peers = up.filter(it => it.isDir && folderKind(it.name).key === mine.key);
        if (peers.length >= 2) {
          root = parentPath(dir);
          items = up;
        }
      } catch (e) {
        console.log(`读取上级目录失败: ${e.message}`);
      }
    }
  }
  const lines = [];
  const own = dirEntries(drive, root, items);
  if (own.length > 0) lines.push({ name: baseName(root) || drive.name, entries: own, dirs: [root] });

  const subdirs = sortVods(items.filter(it => it.isDir).map(it => ({ vod_name: it.name })), 'vod_name_asc').map(it => it.vod_name);
  const groups = {}; // batch key -> [目录名]
  const lineDirs = [];
  const others = [];
  subdirs.forEach(name => {
    const k = folderKind(name);
    if (k.kind === 'line') lineDirs.push(name);
    else if (k.kind === 'batch') (groups[k.key] = groups[k.key] || []).push(name);
    else others.push(name);
  });
  const batches = [];
  Object.keys(groups).forEach(key => {
    if (groups[key].length >= 2) batches.push(groups[key]);
    else others.push(groups[key][0]);
  });
  // 子目录太多说明这是个片库目录而不是一部剧，只处理明确的分季/分段目录
  const singles = lineDirs.concat(others.length <= 8 ? others : []);
  const wanted = [];
  batches.forEach(g => g.forEach(name => wanted.push(name)));
  singles.forEach(name => wanted.push(name));
  const picked = wanted.slice(0, 40);
  const results = yield* settle(picked.map(name => listDir(drive, joinPath(root, name))));
  const entriesOf = {};
  picked.forEach((name, i) => {
    if (results[i].value) entriesOf[name] = dirEntries(drive, joinPath(root, name), results[i].value);
  });
  batches.forEach(g => {
    let entries = [];
    const dirs = [];
    g.forEach(name => {
      if (entriesOf[name] && entriesOf[name].length > 0) {
        entries = entries.concat(entriesOf[name]);
        dirs.push(joinPath(root, name));
      }
    });
    if (entries.length === 0) return;
    const name = own.length === 0 && batches.length === 1 ? (baseName(root) || drive.name) : g[0] + '~' + g[g.length - 1];
    lines.push({ name: name, entries: entries, dirs: dirs });
  });
  singles.forEach(name => {
    if (entriesOf[name] && entriesOf[name].length > 0) {
      lines.push({ name: name, entries: entriesOf[name], dirs: [joinPath(root, name)] });
    }
  });
  if (lines.length === 0) lines.push({ name: '', entries: [], dirs: [root] });
  // 用户点进来的那个目录所在的线路排在最前
  const at = lines.findIndex(l => l.dirs.includes(dir));
  if (at > 0) lines.unshift(lines.splice(at, 1)[0]);
  return { root: root, items: items, lines: lines };
}

function parseNfo(xml) {
  const info = {};
  const title = xmlTag(xml, 'title');
  if (title) info.vod_name = title;
  const year = xmlTag(xml, 'year') || xmlTag(xml, 'premiered').substring(0, 4);
  if (/^\d{4}$/.test(year)) info.vod_year = year;
  const plot = xmlTag(xml, 'plot') || xmlTag(xml, 'outline');
  if (plot) info.vod_content = plot;
  const genre = xmlTag(xml, 'genre', true).filter(it => it);
  if (genre.length) info.type_name = genre.slice(0, 5).join(' ');
  const director = xmlTag(xml, 'director', true).filter(it => it && it.indexOf('<') < 0);
  if (director.length) info.vod_director = director.slice(0, 5).join(',');
  const actors = xmlTag(xml, 'actor', true).map(a => xmlTag(a, 'name')).filter(it => it);
  if (actors.length) info.vod_actor = actors.slice(0, 10).join(',');
  const rating = xmlTag(xml, 'userrating') || xmlTag(xml, 'value') || xmlTag(xml, 'rating');
  if (/^\d+(\.\d+)?$/.test(rating) && Number(rating) > 0) info.vod_remarks = '评分 ' + Number(rating).toFixed(1);
  return info;
}

/** 读取目录里的 tvshow.nfo / movie.nfo（或唯一的一个 nfo） */
function* readNfo(drive, dir, items) {
  const nfos = items.filter(it => !it.isDir && /\.nfo$/i.test(it.name));
  const hit = nfos.find(it => /^tvshow\.nfo$/i.test(it.name)) || nfos.find(it => /^movie\.nfo$/i.test(it.name)) || (nfos.length === 1 ? nfos[0] : null);
  if (!hit || hit.size > 1024 * 1024) return {};
  const res = yield* http(drive.fileUrl(joinPath(dir, hit.name), hit), { headers: drive.header });
  return res.content ? parseNfo(res.content) : {};
}

/**
 * 详情：把所在文件夹里的全部视频作为选集，支持自动下一集和历史记录
 * - 文件夹 id(以 / 结尾)：列出该文件夹
 * - 文件 id：列出它的上级文件夹
 */
function* apiDetail(tid) {
  tid = String(tid);
  if (tid === NO_DATA) {
    return { 'list': [] };
  }
  try {
    const isSearch = /#search#/.test(tid.substring(tid.length - 14));
    let { drive, path, isDir, legacy } = parseId(tid);
    // 兼容旧版搜索结果：文件夹 id 没有以 / 结尾
    if (!isDir && isSearch && legacy && !isMedia(path)) {
      isDir = true;
    }
    const dir = isDir ? path : parentPath(path);
    const { root, items, lines } = yield* buildLines(drive, dir);
    // 选集 id 整体转义，避免文件名里的 $ # 破坏 "名称$id#名称$id" 格式
    const urls = lines.map(line => {
      const names = drive.shortName ? shortNames(line.entries.map(e => e.name)) : line.entries.map(e => e.name);
      return line.entries.map((e, i) => {
        const id = '~' + [drive.name, e.path].concat(e.extras).map(encodeURIComponent).join('@@@');
        return `${safeName(names[i]) || safeName(e.name)}$${id}`;
      }).join('#');
    });
    const used = {};
    const froms = lines.map(line => {
      let name = lines.length === 1 ? drive.name : (safeName(line.name) || drive.name);
      while (used[name]) name += '·';
      used[name] = true;
      return name;
    });
    let vod_name = root === '/' ? drive.name : baseName(root);
    if (isSearch) {
      vod_name += '[搜]';
    }
    const poster = findPoster(items);
    const vod = {
      vod_id: tid,
      vod_name: vod_name,
      type_name: "文件夹",
      vod_pic: poster ? imageUrl(drive, joinPath(root, poster.name), poster) : PicOpenlist,
      vod_content: makeId(drive, root, true),
      vod_tag: 'folder',
      vod_play_from: froms.join('$$$'),
      vod_play_url: urls.join('$$$'),
      vod_remarks: drive.name,
    };
    if (drive.nfo) {
      try {
        Object.assign(vod, yield* readNfo(drive, root, items));
      } catch (e) {
        console.log(`读取 nfo 失败: ${e.message}`);
      }
    }
    return { 'list': [vod] };
  } catch (e) {
    console.log(`detail 失败: ${e.message}`);
    return { 'list': [Object.assign(errorVod(e.message), { type_name: '文件夹', vod_content: tid })] };
  }
}

/* ---------------- 播放 ---------------- */

function* apiPlay(flag, id) {
  try {
    id = String(id);
    let drive, path, extras;
    if (id[0] === '~') { // "~驱动@@@路径@@@字幕或弹幕文件名..."，每段都经过 encodeURIComponent
      const parts = id.substring(1).split('@@@').map(safeDecode);
      drive = getDrive(parts[0]);
      path = parts[1];
      extras = parts.slice(2);
    } else { // 旧版历史记录：线路名就是驱动名，id 是 "路径@@@字幕文件名"
      drive = getDrive(flag);
      let parts = id.split('@@@');
      if (!parts[0].startsWith('/')) parts = parts.map(safeDecode);
      path = parts[0];
      extras = parts.slice(1);
    }
    const target = yield* drive.resolve(path);
    let url = target.url;
    let header = Object.assign({}, target.header, drive.playHeaders);
    let alts = target.alts || [];
    if (/\.strm$/i.test(path)) { // strm 文件的内容才是真正的播放地址
      const line = (yield* http(url, { headers: target.header })).text().split(/\r?\n/).map(it => it.trim()).filter(it => it)[0];
      if (line) {
        url = line;
        header = Object.assign({}, drive.playHeaders);
        alts = [];
      }
    }
    const vod = { 'parse': 0, 'playUrl': '', 'url': url };
    if (alts.length > 0) { // 多清晰度：[名称, 地址, 名称, 地址...]
      vod.url = ['原画', url];
      alts.forEach(a => vod.url.push(a[0], a[1]));
    }
    if (Object.keys(header).length > 0) {
      vod.header = header;
    }
    if (extras.length > 0) {
      const dir = parentPath(path);
      const byName = {};
      try {
        (yield* drive.list(dir)).forEach(it => {
          byName[it.name] = it;
        });
      } catch (e) {
        console.log(`读取字幕目录失败: ${e.message}`);
      }
      const subs = [];
      extras.forEach(name => {
        const link = drive.fileUrl(joinPath(dir, name), byName[name]);
        if (isSubt(name)) {
          subs.push({ url: link, name: subLabel(name, baseName(path)), lang: subLang(name), format: SUB_MIME[extOf(name)] });
        } else if (/\.xml$/i.test(name)) {
          vod.danmaku = link;
        }
      });
      if (subs.length > 0) {
        vod.subs = subs; // FongMi
        vod.subt = subs[0].url; // 其它分支只认单个字幕
      }
    }
    return vod;
  } catch (e) {
    console.log(`play 失败: ${e.message}`);
    return { 'parse': 0, 'playUrl': '', 'url': '' };
  }
}

/* ---------------- 搜索 ---------------- */

function* searchOne(drive, wd, limit) {
  const found = yield* drive.search(wd, limit, drive.startPage);
  const vods = [];
  found.forEach(item => {
    if (vods.length >= limit) return;
    if (drive.hide.some(re => re.test(item.name))) return;
    if (!item.isDir && !drive.showAll && !isMedia(item.name)) return;
    vods.push({
      vod_name: safeName(item.name),
      vod_id: makeId(drive, item.path, item.isDir) + '#search#',
      vod_tag: item.isDir ? 'folder' : 'file',
      vod_pic: PicOpenlist,
      vod_remarks: drive.name
    });
  });
  return vods;
}

function* apiSearch(wd, quick, pg) {
  wd = String(wd || '').split(/\s+/).filter(it => it).join(' ');
  if (!wd || searchDrivers.length === 0 || Number(pg) > 1) {
    return { 'list': [] };
  }
  // 每个驱动分到相同的名额，避免排在前面的驱动占满结果
  const share = Math.max(1, Math.ceil(limit_search_show / searchDrivers.length));
  const results = yield* settle(searchDrivers.map(name => searchOne(getDrive(name), wd, share)));
  let vods = [];
  results.forEach((res, i) => {
    if (res.error) console.log(`搜索 ${searchDrivers[i]} 失败: ${res.error.message}`);
    else vods = vods.concat(res.value);
  });
  return { 'list': vods.slice(0, limit_search_show) };
}
