// 把 src/ 下的源码拼成两个可直接被 TVBox 加载的单文件
//   node build.mjs          生成
//   node build.mjs --check  只检查成品是否与源码一致（CI 用）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const read = (name) => fs.readFileSync(path.join(root, 'src', name), 'utf8').trimEnd() + '\n';

const banner = (target) => `/**
 * @name        Tvbox js spider for OpenList / WebDAV
 * @description ${target}
 * @modify      by 2025 lisaac <https://github.com/lisaac/openlist-tvbox>
 * @origin      by hjdhnx <https://github.com/hjdhnx/dr_py>
 *
 * 本文件由 build.mjs 从 src/ 生成，请不要直接修改。配置方法见 README.md
 */
`;

export const targets = {
  'openlist_spider.js': () => [
    banner('旧式壳子使用：FongMi 5.8.3 及以前、OK影视、takagen99、TVBoxOS 等'),
    read('data.js'), read('lib.js'), read('core.js'), read('entry-legacy.js'),
  ].join('\n'),
  'openlist_spider_fm.js': () => [
    banner('FongMi 影视 5.8.4 及以后使用'),
    "import { Spider, net } from 'catvod';\n",
    read('data.js'), read('lib.js'), read('core.js'), read('entry-fongmi.js'),
  ].join('\n'),
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  let stale = false;
  for (const [name, make] of Object.entries(targets)) {
    const file = path.join(root, name);
    const text = make();
    if (check) {
      if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== text) {
        console.error(`${name} 与 src/ 不一致，请运行 node build.mjs`);
        stale = true;
      }
    } else {
      fs.writeFileSync(file, text);
      console.log(`${name}  ${(text.length / 1024).toFixed(1)} KB`);
    }
  }
  if (stale) process.exit(1);
}
