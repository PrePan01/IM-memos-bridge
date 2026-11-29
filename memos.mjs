import { createHash } from 'node:crypto';

export const DEFAULT_MEMOS_URL = 'http://127.0.0.1:5230';

export function createMemoSaver({ token, channel, accountId, memosUrl = DEFAULT_MEMOS_URL }) {
  const headers = { Authorization: `Bearer ${token}` };
  const api = `${memosUrl}/api/memos`;

  return async function save(senderId, messageId, content) {
    const key = JSON.stringify([accountId, senderId, messageId]);
    const id = channel + '-' + createHash('sha256').update(key).digest('hex').slice(0, 32);
    const timeout = () => AbortSignal.timeout(8_000);
    let status = '网络错误';
    try {
      const result = await fetch(`${api}?memoId=${id}`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, visibility: 'PRIVATE' }),
        signal: timeout(),
        redirect: 'error',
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
    const existing = await fetch(`${api}/${id}`, { headers, signal: timeout(), redirect: 'error' });
    if (existing.ok) {
      const memo = await existing.json();
      if (memo.visibility === 'PRIVATE' && memo.content === content) return;
    } else {
      await existing.body?.cancel();
    }
    throw new Error('Memos 写入未确认');
  };
}

export async function handleMemo({ senderId, messageId, content, hasAttachments }, save, reply) {
  if (hasAttachments) {
    await reply('目前只接收纯文字，这条消息未保存。');
    return;
  }
  if (!content || !messageId) return;
  try {
    await save(senderId, messageId, content);
  } catch {
    await reply('暂时无法确认保存，请先到 Memos 检查。');
    return;
  }
  await reply('保存成功');
}
