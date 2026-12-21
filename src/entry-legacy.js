/* ------------------------------------------------------------------ *
 * 入口：旧式壳子（FongMi 5.8.3 及以前、OK影视、takagen99、TVBoxOS 等）
 * 壳子提供同步的全局 req，要求导出一组返回 JSON 字符串的函数
 * ------------------------------------------------------------------ */

/** 同步驱动器：把生成器 yield 出来的请求交给 req 执行 */
function runSync(gen) {
  let step = gen.next();
  while (!step.done) {
    const cmd = step.value;
    let result;
    if (cmd.all) {
      result = cmd.all.map(runSync);
    } else {
      try {
        result = req(cmd.url, cmd.opt);
      } catch (e) {
        result = { error: String(e && e.message) };
      }
    }
    step = gen.next(result);
  }
  return step.value;
}

export default {
  init: function (ext) {
    runSync(apiInit(ext));
  },
  home: function (filter) {
    return JSON.stringify(apiHome());
  },
  homeVod: function () {
    return JSON.stringify(runSync(apiHomeVod()));
  },
  category: function (tid, pg, filter, extend) {
    return JSON.stringify(runSync(apiCategory(tid, pg, filter, extend)));
  },
  detail: function (id) {
    return JSON.stringify(runSync(apiDetail(Array.isArray(id) ? id[0] : id)));
  },
  play: function (flag, id, flags) {
    return JSON.stringify(runSync(apiPlay(flag, id)));
  },
  search: function (wd, quick, pg) {
    return JSON.stringify(runSync(apiSearch(wd, quick, pg)));
  }
}
