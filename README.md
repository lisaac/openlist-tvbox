# OpenList-TVBox

> 一个 **TVBox** 兼容爬虫脚本（Spider），用于在 **TVBox** 中直接浏览、搜索和播放 **OpenList**、**WebDAV** 上的多媒体资源，无需依赖外部 JAR。

## 功能特性

* ✅ 支持 **OpenList / AList v3** 接口
* ✅ 支持**多驱动配置**（可同时接入多个 OpenList 源），单个源不可用不影响其它源
* ✅ 支持**关键词搜索**，需要在 OpenList 上提前建立索引；可同时搜索多个源
* ✅ 支持**账户密码登录**（token 过期自动重新登录）和**目录密码**
* ✅ 支持目录浏览、按名称/时间/大小排序
* ✅ 支持视频、音频、**STRM 文件**直链播放，自动匹配同目录字幕
* ✅ 支持直接连接 **WebDAV** 共享（需要较新的 FongMi 影视，见下文）
* ✅ 通过 OpenList 挂载，可播放 **SMB(Samba) / FTP / SFTP** 等共享里的文件

## 快速开始

1. 把 **tvbox.json** 和 **openlist.json** 放到 TVBox 能访问到的地方（OpenList 里的某个目录，或 nginx 等静态服务器）。
2. 修改 openlist.json，填写你的 OpenList 服务器信息：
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
3. 修改 tvbox.json，把 `ext` 改成 openlist.json 的**完整 http 地址**。放在 OpenList 里时，在网页上打开 openlist.json 后复制直链即可，通常形如 `http://xxxx:5244/d/tvbox/openlist.json?sign=xxxx=:0`：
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
   `ext` 也可以写成 `地址;数字`，数字是搜索结果的上限（默认 200）。

> ⚠️ openlist.json 里的密码是明文，能读到这个文件的人就能拿到账号。请为 TVBox 单独建一个**只读**用户，不要填管理员账号。

## openlist.json 配置项

文件内容是一个数组，或 `{ "drives": [...] }`。每一项：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `name` | 是 | 显示名称，不能重复 |
| `server` | 是 | 服务器地址 |
| `type` | 否 | 共享类型：`openlist`（默认）或 `webdav` |
| `startPage` | 否 | 起始目录，相对于当前用户看到的根目录，默认 `/` |
| `realStartPage` | 否 | 当前用户在 OpenList 里设置的「基本目录」。基本目录不是 `/` 时必须填，否则搜索结果和字幕地址会出错 |
| `username` / `password` | 否 | 登录账号，不填则以访客身份访问 |
| `pathPassword` | 否 | 根目录的目录密码（OpenList「元信息」里设置的密码） |
| `params` | 否 | 按目录设置密码，如 `{ "/私密": { "password": "123" } }`，路径越长越优先 |
| `search` | 否 | 是否参与搜索。都不设置时只搜索第一个源 |
| `searchScope` | 否 | 搜索范围：`0` 全部（默认）、`1` 仅文件夹、`2` 仅文件 |
| `showAll` | 否 | 是否显示全部文件，默认只显示音视频和文件夹 |
| `playRaw` | 否 | 默认向 OpenList 请求网盘直链播放；设为 `false` 时固定使用 `/d` 链接 |
| `headers` | 否 | 附加请求头 |

`type` 为 `webdav` 时只用到 `name`、`server`、`startPage`、`username` / `password`、`showAll`、`headers`。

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

* `server` 填 WebDAV 的根地址，可以带路径。
* 认证方式为 Basic，不支持 Digest。
* WebDAV 没有索引，不参与搜索。
* **对壳子有要求**：列目录用的是 `PROPFIND` 方法。FongMi 影视在 5.9.4 之后的版本才允许 JS 发送该方法；5.9.4 及更早版本、以及 OK影视、takagen99、TVBoxOS 等分支目前都不支持，分类里会显示"当前壳子不支持 PROPFIND"或"不是 WebDAV 响应"。这种情况请改用下面的 OpenList 挂载方式。

## 通过 OpenList 播放 Samba / WebDAV 等共享

TVBox 的 JS 运行环境不能建立 SMB 连接，旧壳子也发不了 `PROPFIND`，这时可以把共享交给 OpenList：

1. 在 OpenList 后台「存储 → 添加」，驱动选择 **SMB** 或 **WebDAV**，填写共享地址和账号，挂载到某个路径，例如 `/nas`。
2. 确认 TVBox 使用的用户能看到这个路径。
3. openlist.json 无需改动；想让它单独显示成一个分类，可以再加一项并把 `startPage` 设为 `/nas`。

这类存储没有网盘直链，播放流量经 OpenList 中转，建议 OpenList 和共享在同一局域网。

## 常见问题

* **分类里只有一条"出错了"**：条目名称就是服务器返回的错误信息，如无法连接、登录失败、目录密码错误。
* **搜索没有结果**：先在 OpenList 后台「索引」里建立索引；用户有基本目录时检查 `realStartPage`。
* **字幕没有加载**：字幕需和视频在同一目录。文件名以视频名开头（如 `S01E01.chs.ass`）最可靠，否则按名称相似度匹配。
* **看日志**：`logcat | grep quickjs`

## 开发

脚本是单文件，运行在壳子的 QuickJS 里。`test/` 下用 node 模拟了壳子的 `req` 和一个 OpenList 服务器：

```bash
node --test
```

要接入新的共享方式，在脚本里实现 `list / resolve / link / search` 四个函数并调用 `registerProvider('类型名', 工厂函数)`，配置中用 `"type": "类型名"` 选择。

## 感谢

基于hjdhnx [https://github.com/hjdhnx/dr_py](https://github.com/hjdhnx/dr_py) 修改
