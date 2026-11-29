import { createHash } from 'node:crypto';

export function registerBridge(bot, { appId, owner, bindCode, token, memosUrl }) {
  if (!appId || !token || (!owner && !/^[a-f0-9]{32}$/.test(bindCode ?? ''))) {
    throw new Error('请配置应用 ID、Memos Token，以及绑定码或 QQ OpenID');
  }
  const headers = { Authorization: `Bearer ${token}` };
  const api = `${memosUrl}/api/memos`;

  async function reply(target, text) {
    try {
      await bot.sendText(target, text);
    } catch {
      console.error('QQ 回执发送失败');
    }
  }

  async function save(msg, content) {
    const key = JSON.stringify([appId, msg.senderId, msg.messageId]);
    const id = 'qq-' + createHash('sha256').update(key).digest('hex').slice(0, 32);
    const timeout = () => AbortSignal.timeout(8_000);
    let status = '网络错误';
    try {
      const result = await fetch(`${api}?memoId=${id}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, visibility: 'PRIVATE' }),
        signal: timeout(),
      });
      status = result.status;
      if (result.ok) {
        await result.body?.cancel();
        return;
      }
      await result.body?.cancel();
    } catch {
      // 请求超时后，服务端仍可能已经写入。
    }
    console.error('Memos 写入未确认，检查已有记录。状态：', status);
    const existing = await fetch(`${api}/${id}`, { headers, signal: timeout() });
    if (existing.ok) {
      const memo = await existing.json();
      if (memo.visibility === 'PRIVATE' && memo.content === content) return;
    } else {
      await existing.body?.cancel();
    }
    throw new Error('Memos 写入未确认');
  }

  bot.on('message', async (_ctx, msg) => {
    if (msg.kind !== 'c2c' || !msg.senderId || !msg.replyTarget) return;
    const content = (msg.content ?? '').trim();
    if (!owner) {
      if (content === `绑定 ${bindCode}`) {
        await reply(msg.replyTarget, `你的 OpenID：${msg.senderId}`);
      }
      return;
    }
    if (msg.senderId !== owner || /^绑定 [a-f0-9]{32}$/.test(content)) return;
    if (msg.attachments?.length) {
      await reply(msg.replyTarget, '目前只接收纯文字，这条消息未保存。');
      return;
    }
    if (!content || !msg.messageId) return;
    try {
      await save(msg, content);
    } catch {
      await reply(msg.replyTarget, '暂时无法确认保存，请先到 Memos 检查。');
      return;
    }
    await reply(msg.replyTarget, '保存成功');
  });
}
