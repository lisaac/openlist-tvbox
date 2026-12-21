# OpenList-TVBox

> 一个 **TVBox** 兼容爬虫脚本（Spider），用于在 **TVBox** 中直接浏览、搜索和播放 **OpenList**、**WebDAV** 上的多媒体资源，无需依赖外部 JAR。

## 功能特性

* ✅ 支持 **OpenList / AList v3** 接口，支持**多个源**，单个源不可用不影响其它源
* ✅ 支持**账户密码登录**（token 过期自动重新登录）和**目录密码**
* ✅ 支持**关键词搜索**（OpenList 需提前建立索引），多个源平分搜索结果
* ✅ 目录浏览：按名称/拼音/日期/大小排序，可设默认排序、隐藏规则、分页
* ✅ **封面**：同名图片、目录海报（`poster.jpg` 等）、OpenList 缩略图
* ✅ **选集**：整个文件夹作为选集；分季目录显示为多条线路，分段目录（`1-20`、`21-40`）合并成一条；选集名自动精简
* ✅ **字幕与弹幕**：自动匹配同目录的多个字幕（简体优先）和同名 `.xml` 弹幕
* ✅ 读取 `tvshow.nfo` / `movie.nfo` 显示片名、年份、简介、演员
* ✅ 视频、音频、**STRM 文件**播放，可选直链 / 302 / 服务器中转，可取阿里云盘转码清晰度
* ✅ 直接连接 **WebDAV**（仅新版 FongMi 影视，见下文）
* ✅ 通过 OpenList 挂载，可播放 **SMB(Samba) / FTP / SFTP** 等共享里的文件

## 该用哪个文件

仓库里有两个成品脚本，功能相同，区别只在于对接的壳子：

| 文件 | 适用 |
| --- | --- |
| `openlist_spider.js` | FongMi 影视 5.8.3 及以前、OK影视、takagen99、TVBoxOS 等 |
| `openlist_spider_fm.js` | FongMi 影视 5.8.4 及以后（爬虫必须写成 class，旧文件在这些版本上无法加载） |

两者都由 `src/` 生成，请不要直接修改。兼容范围是根据各壳子的源码判断的，并没有在每个版本上逐一实测；如果加载失败，请先换另一个文件试试。

## 快速开始

1. 把 **tvbox.json** 和 **openlist.json** 放到 TVBox 能访问到的地方（OpenList 里的某个目录，或 nginx 等静态服务器）。
2. 修改 openlist.json，填写你的服务器信息：
   ```json
   [
     {
       "name": "openlist",
       "server": "http://10.1.1.12:5244/",
       "startPage": "/",
       "realStartPage": "/tvbox",
       "search": true,
       "username": "tvbox",
       "password": "mypass"
     }
   ]
   ```
3. 修改 tvbox.json：`api` 按上表选择脚本文件，`ext` 改成 openlist.json 的**完整 http 地址**。放在 OpenList 里时，在网页上打开 openlist.json 后复制直链即可，通常形如 `http://xxxx:5244/d/tvbox/openlist.json?sign=xxxx=:0`：
   ```json
   {
     "sites": [
       {
         "key": "Openlist",
         "name": "OpenList｜合集",
         "type": 3,
         "api": "https://ghfast.top/https://raw.githubusercontent.com/lisaac/openlist-tvbox/refs/heads/main/openlist_spider.js",
         "searchable": 1,
         "filterable": 1,
         "changeable": 0,
         "style": {
           "type": "list"
         },
         "ext": "http://xxxx:5244/d/tvbox/openlist.json?sign=xxxx=:0"
       }
     ]
   }
   ```
   `filterable` 需要为 1 才能看到排序选项。`ext` 也可以写成 `地址;数字`，数字是搜索结果的上限（默认 200）。

> ⚠️ openlist.json 里的密码是明文，能读到这个文件的人就能拿到账号。请为 TVBox 单独建一个**只读**用户，不要填管理员账号。

## 配置项

openlist.json 的内容是一个数组，或 `{ "drives": [...] }`。每一项：

### 通用

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `name` | 必填 | 显示名称，不能重复 |
| `server` | 必填 | 服务器地址 |
| `type` | `openlist` | 共享类型：`openlist` 或 `webdav` |
| `startPage` | `/` | 起始目录，相对于当前用户看到的根目录 |
| `username` / `password` | 无 | 账号，不填则匿名访问 |
| `headers` | 无 | 访问服务器时附加的请求头 |
| `showAll` | `false` | 是否显示全部文件，默认只显示音视频和文件夹 |
| `hide` | 无 | 要隐藏的文件/目录名，正则表达式数组，不区分大小写，如 `["sample", "^花絮$"]`。`.` 开头的文件、`@eaDir`、`#recycle` 等系统目录始终隐藏 |
| `order` | `vod_name_asc` | 默认排序：`vod_name_asc/desc`（名称）、`vod_cn_asc/desc`（拼音）、`vod_time_asc/desc`（日期）、`vod_size_asc/desc`（大小）、`none`（服务器顺序） |
| `pageSize` | `0` | 每页条数，0 为不分页。目录里文件特别多时可以设成 200 左右 |
| `folderThumb` | `false` | 是否为每个子目录查找海报。每个子目录多一次请求，每页最多查 30 个 |
| `group` | `true` | 是否把分季/分段的子目录组织成线路（见下文） |
| `shortName` | `true` | 是否精简选集名 |
| `nfo` | `true` | 是否读取 nfo 元数据 |
| `home` | 无 | 首页推荐：`true` 表示取起始目录，也可以填一个路径；显示其中最近更新的 20 项 |
| `playHeaders` | 无 | 播放时附带的请求头，如 `{ "User-Agent": "..." }`，部分网盘直链需要 |
| `search` | `false` | 是否参与搜索。都不设置时只搜索第一个 OpenList 源 |

### 仅 OpenList

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `realStartPage` | `/` | 当前用户在 OpenList 里设置的「基本目录」。基本目录不是 `/` 时必须填，否则搜索结果、封面和字幕地址会出错 |
| `pathPassword` | 无 | 根目录的目录密码（OpenList「元信息」里设置的密码） |
| `params` | 无 | 按目录设置密码，如 `{ "/私密": { "password": "123" } }`，路径越长越优先 |
| `searchScope` | `0` | 搜索范围：`0` 全部、`1` 仅文件夹、`2` 仅文件 |
| `playMode` | `raw` | `raw` 向 OpenList 要网盘直链；`d` 用 `/d` 链接（302 跳转）；`p` 用 `/p` 链接（流量经 OpenList 中转） |
| `transcode` | `false` | 额外获取阿里云盘的转码清晰度，播放时可切换。只对阿里云盘存储有效，且需要壳子支持多地址 |

### 仅 WebDAV

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `searchDepth` | `3` | 开启 `search` 后递归搜索的目录层数 |
| `searchDirs` | `40` | 一次搜索最多列多少个目录 |

## 封面

按以下顺序取第一个可用的：

1. 与视频同名的图片：`电影.mkv` 对应 `电影.jpg`、`电影-poster.jpg`、`电影-thumb.jpg`
2. OpenList 返回的缩略图（网盘类存储通常有）
3. 所在目录的 `poster` / `folder` / `cover` / `thumb` 图片

目录默认显示统一图标；开启 `folderThumb` 后显示目录里的海报图。

## 选集、分季与分段

点开任意一个视频，详情页会把它所在文件夹的全部视频列为选集。开启 `group`（默认）时还会处理这些情况：

* **分季**：同级目录是 `Season 1`、`S02`、`第二季`、`SP`、`花絮`，或 `1080p`、`4K` 这类不同版本时，每个目录显示成一条播放线路，当前所在的排在最前。
* **分段**：同级目录的名字只有数字不同（`1-20` 和 `21-40`、`第1-10集` 和 `第11-20集`、`Part 1` 和 `Part 2`）时，合并成一条连续的选集，看完一段自动接下一段。
* 长按一个文件夹进入详情时，同样按上面的规则处理它的子目录。

判断只看目录名，不看内容；如果你的目录恰好被错误地合并了，给该源设置 `"group": false`。

选集名会去掉各集共有的前后缀：`Show.S01E01.1080p.mkv`、`Show.S01E02.1080p.mkv` 显示为 `01`、`02`。

## 字幕、弹幕与 NFO

* 字幕需和视频在同一目录，支持 `srt / ass / ssa / vtt / ttml`。文件名以视频名开头（如 `S01E01.chs.ass`）最可靠，否则按名称相似度匹配。同一集有多个字幕时全部交给播放器，顺序为简体、繁体、其它。
* 与视频同名的 `.xml` 文件会作为弹幕加载（需要壳子支持）。
* 目录里有 `tvshow.nfo` 或 `movie.nfo` 时，详情页显示其中的片名、年份、简介、类型、导演、演员和评分。

## 直接连接 WebDAV

```json
{
  "name": "NAS",
  "type": "webdav",
  "server": "http://10.1.1.20:5005/dav",
  "startPage": "/video",
  "username": "tvbox",
  "password": "mypass"
}
```

* `server` 填 WebDAV 的根地址，可以带路径。认证方式为 Basic，不支持 Digest。
* WebDAV 没有索引。设置 `"search": true` 后会从起始目录逐层列目录来搜索，速度慢，只适合目录不多的共享。
* **对壳子有要求**：列目录用的是 `PROPFIND` 方法，只有 FongMi 影视在 2026-12-20 之后的版本才允许脚本发送（5.9.4 还不行），并且要使用 `openlist_spider_fm.js`。其它壳子上分类里会显示"当前壳子不支持 PROPFIND"或"不是 WebDAV 响应"，请改用下面的 OpenList 挂载方式。
* 带密码的 WebDAV 上，封面和字幕能否加载取决于壳子是否在这些请求里带上认证头。

## 通过 OpenList 播放 Samba / WebDAV 等共享

脚本运行环境不能建立 SMB 连接，多数壳子也发不了 `PROPFIND`，这时可以把共享交给 OpenList：

1. 在 OpenList 后台「存储 → 添加」，驱动选择 **SMB** 或 **WebDAV**，填写共享地址和账号，挂载到某个路径，例如 `/nas`。
2. 确认 TVBox 使用的用户能看到这个路径。
3. openlist.json 无需改动；想让它单独显示成一个分类，可以再加一项并把 `startPage` 设为 `/nas`。

这类存储没有网盘直链，播放流量经 OpenList 中转，建议 OpenList 和共享在同一局域网。

## 常见问题

* **站点加载失败 / 首页是空的**：先确认用对了脚本文件（见"该用哪个文件"）。
* **首页只有一个"配置错误"分类**：点进去可以看到原因，通常是 `ext` 地址不对或 openlist.json 不是合法 JSON。
* **分类里只有一条"出错了"**：条目名称就是服务器返回的错误信息，如无法连接、登录失败、目录密码错误。
* **看不到排序选项**：站点配置里 `filterable` 要设为 1。
* **搜索没有结果**：先在 OpenList 后台「索引」里建立索引；用户有基本目录时检查 `realStartPage`。
* **看日志**：`logcat | grep quickjs`

## 开发

```
src/data.js           内置图标、拼音首字母表
src/lib.js            编辑距离算法
src/core.js           全部业务逻辑，新旧壳子共用
src/entry-legacy.js   旧式壳子入口（同步 req，导出对象）
src/entry-fongmi.js   新版 FongMi 入口（异步 net.req，导出 class）
build.mjs             把以上文件拼成两个成品脚本
test/                 用 node 模拟两种壳子和 OpenList / WebDAV 服务器
```

修改 `src/` 后：

```bash
node build.mjs
```

```bash
node --test
```

`core.js` 里所有会发请求的函数都是生成器，由入口里的驱动器同步或异步地执行，所以同一份逻辑可以同时服务两种壳子。要接入新的共享方式，实现 `list / fileUrl / header / resolve`（可选 `search`）并调用 `registerProvider('类型名', 工厂函数)`，配置中用 `"type": "类型名"` 选择。

## 感谢

基于hjdhnx [https://github.com/hjdhnx/dr_py](https://github.com/hjdhnx/dr_py) 修改
