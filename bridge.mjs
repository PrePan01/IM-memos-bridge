import { createMemoSaver, handleMemo } from './memos.mjs';

export function registerBridge(bot, { appId, owner, bindCode, token, memosUrl }) {
  if (!appId || !token || (!owner && !/^[a-f0-9]{32}$/.test(bindCode ?? ''))) {
    throw new Error('请配置应用 ID、Memos Token，以及绑定码或 QQ OpenID');
  }
  const save = createMemoSaver({ token, memosUrl, channel: 'qq', accountId: appId });

  async function reply(target, text) {
    try {
      await bot.sendText(target, text);
    } catch {
      console.error('QQ 回执发送失败');
    }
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
    await handleMemo({
      senderId: msg.senderId,
      messageId: msg.messageId,
      content,
      hasAttachments: Boolean(msg.attachments?.length),
    }, save, (text) => reply(msg.replyTarget, text));
  });
}
