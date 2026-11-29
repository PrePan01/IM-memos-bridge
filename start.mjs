import { QQBot } from '@tencent-connect/qqbot-nodejs';
import { registerBridge } from './bridge.mjs';

const {
  QQ_APP_ID: appId,
  QQ_APP_SECRET: appSecret,
  QQ_OWNER_OPENID: owner,
  QQ_BIND_CODE: bindCode,
  MEMOS_TOKEN: token,
} = process.env;
if (!appSecret) throw new Error('请配置 QQ_APP_SECRET');

const bot = new QQBot({ appId, appSecret });
registerBridge(bot, { appId, owner, bindCode, token, memosUrl: 'http://127.0.0.1:5230' });
bot.on('ready', () => {
  console.log(owner ? 'QQ 已连接，正在接收已绑定账号的私聊。' : 'QQ 已连接，等待绑定。');
});
bot.on('error', (err) => console.error('QQ 连接错误', err.code ?? 'unknown'));

const shutdown = new AbortController();
process.on('SIGINT', () => shutdown.abort());
process.on('SIGTERM', () => shutdown.abort());

try {
  await bot.start(shutdown.signal);
} catch (err) {
  console.error('QQ 启动或连接失败', err.code ?? 'unknown', err.closeCode ?? '');
  process.exitCode = 1;
}
