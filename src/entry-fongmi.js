/* ------------------------------------------------------------------ *
 * 入口：FongMi 影视 5.8.4 及以后
 * 壳子要求默认导出一个继承 Spider 的类，网络请求是异步的 net.req，
 * 各方法返回对象而不是字符串
 * ------------------------------------------------------------------ */

/** 异步驱动器：把生成器 yield 出来的请求交给 net.req 执行，批量任务最多 4 个并发 */
async function runAsync(gen) {
  let step = gen.next();
  while (!step.done) {
    const cmd = step.value;
    let result;
    if (cmd.all) {
      result = new Array(cmd.all.length);
      let next = 0;
      const worker = async () => {
        while (next < cmd.all.length) {
          const i = next++;
          result[i] = await runAsync(cmd.all[i]);
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    } else {
      try {
        result = await net.req(cmd.url, cmd.opt);
      } catch (e) {
        result = { error: String(e && e.message) };
      }
    }
    step = gen.next(result);
  }
  return step.value;
}

export default class extends Spider {
  async init(extend) {
    await runAsync(apiInit(extend));
  }

  async homeContent(filter) {
    return apiHome();
  }

  async homeVideoContent() {
    return runAsync(apiHomeVod());
  }

  async categoryContent(tid, pg, filter, extend) {
    return runAsync(apiCategory(tid, pg, filter, extend));
  }

  async detailContent(ids) {
    return runAsync(apiDetail(Array.isArray(ids) ? ids[0] : ids));
  }

  async searchContent(key, quick, pg) {
    return runAsync(apiSearch(key, quick, pg));
  }

  async playerContent(flag, id, vipFlags) {
    return runAsync(apiPlay(flag, id));
  }
}
