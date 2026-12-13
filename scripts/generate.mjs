// 定时生成静态数据 data.json（GitHub Actions 每2小时整点运行）
// 成功才原子替换 data.json；失败非零退出，旧 data.json 保留不覆盖。
import { writeFileSync, renameSync } from 'node:fs';
import { buildSchedule, nextEvenHourMs } from './schedule-core.mjs';

const now = Date.now();
try {
  const { launches, stats } = await buildSchedule();
  if (!Array.isArray(launches) || launches.length < 25) {
    throw new Error(`生成条数不足: ${launches && launches.length}`);
  }
  const data = {
    launches,
    updatedAt: new Date(now).toISOString(),
    nextUpdateMs: nextEvenHourMs(now),
    source: 'live',
  };
  writeFileSync(new URL('../data.json.tmp', import.meta.url), JSON.stringify(data));
  renameSync(new URL('../data.json.tmp', import.meta.url), new URL('../data.json', import.meta.url));
  console.log(`generated ${launches.length} launches`, stats);
} catch (err) {
  console.error('generate failed, keep old data.json:', err);
  process.exit(1);
}
