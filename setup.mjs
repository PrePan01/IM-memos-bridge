import { QQBot } from '@tencent-connect/qqbot-nodejs';
import { randomBytes } from 'node:crypto';
import { link, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';

const setupDir = '/setup-data';
const configPath = join(setupDir, 'bridge.env');
const memosUrl = 'http://127.0.0.1:5230';
const controller = new AbortController();

process.once('SIGINT', () => controller.abort());
process.once('SIGTERM', () => controller.abort());

async function readConfig() {
  try {
    const content = await readFile(configPath, 'utf8');
    const values = new Map();
    for (const line of content.split(/\r?\n/)) {
      const match = /^([A-Z_][A-Z0-9_]*)=(.*)$/.exec(line);
      if (match) values.set(match[1], match[2]);
    }
    return { content, values };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { content: undefined, values: new Map() };
  }
}

async function saveConfig(original, values) {
  const directory = await mkdtemp(join(setupDir, '.qq-memos-setup-'));
  const file = join(directory, 'bridge.env');
  try {
    const content = Object.entries(values).map(([key, value]) => `${key}=${value}\n`).join('');
    await writeFile(file, content, { mode: 0o600 });
    const latest = await readConfig();
    if (latest.content !== original) {
      throw new Error('配置在绑定期间发生变化，请重新运行安装命令。');
    }
    if (original === undefined) {
      await link(file, configPath);
    } else {
      await rename(file, configPath);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function askCredentials(previous) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('首次部署需要交互终端，请通过 SSH 登录后再运行。');
  }

  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (hidden) done();
      else process.stdout.write(chunk, encoding, done);
    },
  });
  const terminal = createInterface({
    input: process.stdin, output, terminal: true, historySize: 0,
  });
  terminal.on('SIGINT', () => controller.abort());

  async function ask(key, label, pattern, secret = false) {
    const existing = previous.get(key) ?? '';
    const suffix = existing ? '（按回车沿用已有值）' : '';
    const prompt = `${label}${suffix}：`;
    if (secret) process.stdout.write(prompt);
    hidden = secret;
    try {
      const input = await terminal.question(secret ? '' : prompt, { signal: controller.signal });
      const value = input.trim() || existing;
      if (!pattern.test(value)) throw new Error(`${label}格式有误，请重新运行安装命令。`);
      return value;
    } finally {
      hidden = false;
      if (secret) process.stdout.write('\n');
    }
  }

  try {
    const appId = await ask('QQ_APP_ID', 'QQ 机器人 AppID', /^\d+$/);
    const appSecret = await ask('QQ_APP_SECRET', 'QQ 机器人 AppSecret', /^[\x21-\x7e]+$/, true);
    const token = await ask('MEMOS_TOKEN', 'Memos 个人访问令牌', /^memos_pat_[A-Za-z0-9_-]+$/, true);
    return { appId, appSecret, token };
  } finally {
    terminal.close();
  }
}

async function checkMemos(token) {
  let response;
  try {
    response = await fetch(`${memosUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    throw new Error(`无法连接本机 Memos，请确认它已在 ${memosUrl} 启动。`);
  }
  await response.body?.cancel();
  if ([401, 403].includes(response.status)) {
    throw new Error('Memos 拒绝了令牌。请检查令牌和 Memos 账号是否可用。');
  }
  if (!response.ok) throw new Error(`Memos 返回 HTTP ${response.status}。`);
}

async function bindQQ(appId, appSecret) {
  const code = randomBytes(16).toString('hex');
  const bot = new QQBot({ appId, appSecret });
  const binding = new Promise((resolve) => {
    bot.on('ready', () => {
      console.log(`请用自己的 QQ 私聊机器人，发送这行：绑定 ${code}`);
    });
    bot.on('message', (_ctx, message) => {
      const sender = message.senderId ?? '';
      if (message.kind === 'c2c' && !message.attachments?.length &&
          /^[\x21-\x7e]+$/.test(sender) && message.content?.trim() === `绑定 ${code}`) {
        resolve(sender);
      }
    });
  });
  const running = bot.start(controller.signal);
  let timer;

  try {
    return await Promise.race([
      binding,
      running.then(
        () => { throw new Error('QQ 连接已关闭。'); },
        () => { throw new Error('QQ 连接失败，请检查 AppID、AppSecret 和 QQ 后台权限。'); },
      ),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('绑定超时，请检查 QQ 后重试。')), 180_000);
      }),
    ]);
  } catch (error) {
    if (controller.signal.aborted) throw new Error('已取消绑定。');
    throw error;
  } finally {
    clearTimeout(timer);
    controller.abort();
    await running.catch(() => {});
  }
}

async function main() {
  const { content, values } = await readConfig();
  if (values.get('QQ_OWNER_OPENID') && values.get('QQ_APP_ID') &&
      values.get('QQ_APP_SECRET') && values.get('MEMOS_TOKEN')) {
    console.log('已有 QQ 绑定，继续启动服务。');
    return;
  }

  const { appId, appSecret, token } = await askCredentials(values);
  await checkMemos(token);
  const owner = await bindQQ(appId, appSecret);
  await saveConfig(content, {
    QQ_APP_ID: appId,
    QQ_APP_SECRET: appSecret,
    MEMOS_TOKEN: token,
    QQ_OWNER_OPENID: owner,
    QQ_BIND_CODE: '',
  });
  console.log('QQ 已绑定。凭证已保存，接下来会启动常驻服务。');
}

try {
  await main();
} catch (error) {
  console.error(error.code ? '安装失败，请检查项目目录权限后重试。' : error.message);
  process.exitCode = 1;
}
