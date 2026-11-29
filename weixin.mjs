import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import qr from 'qrcode-terminal';
import { createMemoSaver, DEFAULT_MEMOS_URL, handleMemo } from './memos.mjs';
import { loginWeixin, weixinClient } from './weixin-api.mjs';

const stateDir = '/var/lib/weixin-memos';
const controller = new AbortController();
const { signal } = controller;
process.once('SIGINT', () => controller.abort());
process.once('SIGTERM', () => controller.abort());

async function readState(name) {
  try {
    return JSON.parse(await readFile(join(stateDir, name), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function writeState(name, value) {
  const temporary = join(stateDir, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    await rename(temporary, join(stateDir, name));
  } finally {
    await rm(temporary, { force: true });
  }
}

async function setup() {
  const previous = await readState('session.json');
  if (previous && process.env.WEIXIN_REBIND !== '1') {
    console.log('已有微信绑定，可直接启动微信转发服务。');
    return;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('首次绑定需要交互终端，请通过 SSH 登录后再运行。');
  }

  let hide = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (hide) done();
      else process.stdout.write(chunk, encoding, done);
    },
  });
  const terminal = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  terminal.on('SIGINT', () => controller.abort());
  try {
    process.stdout.write(previous ? 'Memos 个人访问令牌（回车沿用已有令牌）：' : 'Memos 个人访问令牌：');
    hide = true;
    let memosToken;
    try {
      memosToken = (await terminal.question('', { signal })).trim() || previous?.memosToken;
    } finally {
      hide = false;
      process.stdout.write('\n');
    }
    if (!/^memos_pat_[A-Za-z0-9_-]+$/.test(memosToken ?? '')) {
      throw new Error('请填写以 memos_pat_ 开头的个人访问令牌。');
    }
    const response = await fetch(`${DEFAULT_MEMOS_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${memosToken}` },
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Memos 令牌验证失败（HTTP ${response.status}）。`);

    const session = await loginWeixin({
      signal,
      showQr: (url) => {
        console.log('请用自己的手机微信扫描下面的二维码。');
        qr.generate(url, { small: true });
      },
      askCode: async () => {
        const code = (await terminal.question('输入微信显示的验证码：', { signal })).trim();
        if (!/^\d+$/.test(code)) throw new Error('微信验证码应为数字。');
        return code;
      },
    });
    await writeState('session.json', { ...session, memosToken, sessionId: randomUUID() });
    console.log('微信已绑定，可以启动转发服务。');
  } finally {
    terminal.close();
  }
}

function messageId(message) {
  const id = message.message_id;
  if ((typeof id === 'string' && id) || (Number.isSafeInteger(id) && id > 0)) return String(id);
  if (message.client_id) return `client-${message.client_id}`;
  if (Number.isSafeInteger(message.seq) && Number.isSafeInteger(message.create_time_ms)) {
    return `seq-${message.seq}-${message.create_time_ms}`;
  }
}

export async function handleWeixinMessage(message, session, save, reply) {
  if (message.message_type !== 1 || message.from_user_id !== session.owner ||
      message.group_id || message.delete_time_ms > 0 || message.message_state === 1) return;
  const items = Array.isArray(message.item_list) ? message.item_list : [];
  const content = items.filter((item) => item?.type === 1)
    .map((item) => item.text_item?.text ?? '').join('\n').trim();
  await handleMemo({
    senderId: message.from_user_id,
    messageId: messageId(message),
    content,
    hasAttachments: items.some((item) => item?.type !== 1),
  }, save, async (text) => {
    if (!message.context_token) return;
    try {
      await reply(message, text);
    } catch {
      if (!signal.aborted) console.error('微信回执发送失败。');
    }
  });
}

async function run() {
  const session = await readState('session.json');
  if (!session?.owner || !session.token || !session.memosToken || !session.botId) {
    throw new Error('微信尚未绑定，请先运行微信扫码命令。');
  }
  const file = await readState('cursor.json');
  let cursor = file?.sessionId === session.sessionId ? file.cursor : '';
  const client = weixinClient(session, signal);
  const save = createMemoSaver({ token: session.memosToken, accountId: session.botId, channel: 'wx' });
  let ready = false;
  let timeout = 40_000;
  while (!signal.aborted) {
    const batch = await client.updates(cursor, timeout).catch(async (error) => {
      if (signal.aborted) return;
      if (error.ret === -14 || [401, 403].includes(error.status)) {
        console.error('微信会话已失效或暂停，请检查微信绑定。');
        await delay(3_600_000, undefined, { signal });
      } else if (error.name !== 'TimeoutError') {
        console.error('接收微信消息失败，稍后重试。');
        await delay(5_000, undefined, { signal });
      }
    });
    if (!batch) continue;
    if (!ready) {
      console.log('微信已连接，正在接收绑定账号的私聊。');
      ready = true;
    }
    if (Number.isFinite(batch.longpolling_timeout_ms)) {
      timeout = Math.max(5_000, Math.min(65_000, batch.longpolling_timeout_ms + 5_000));
    }
    for (const message of Array.isArray(batch.msgs) ? batch.msgs : []) {
      if (signal.aborted) return;
      if (message) await handleWeixinMessage(message, session, save, client.reply);
    }
    if (signal.aborted) return;
    if (typeof batch.get_updates_buf === 'string' && batch.get_updates_buf && batch.get_updates_buf !== cursor) {
      cursor = batch.get_updates_buf;
      await writeState('cursor.json', { sessionId: session.sessionId, cursor });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === 'setup') await setup();
    else await run();
  } catch (error) {
    if (!signal.aborted) {
      console.error(error.status ? '微信登录请求失败，请检查网络或稍后重试。' : error.message);
      process.exitCode = 1;
    }
  }
}
