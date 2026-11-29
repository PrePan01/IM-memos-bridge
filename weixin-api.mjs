import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const defaultBase = 'https://ilinkai.weixin.qq.com';
const channelVersion = '2.4.10';

function officialOrigin(value = defaultBase) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !url.hostname.endsWith('.weixin.qq.com')) {
    throw new Error('微信返回了未知的服务地址。');
  }
  return url.origin;
}

export class WeixinError extends Error {
  constructor(status, ret) {
    super('微信接口请求失败。');
    this.status = status;
    this.ret = ret;
  }
}

async function request(base, endpoint, { body, token, signal, timeout = 15_000 } = {}) {
  const headers = {
    'iLink-App-Id': 'bot',
    'iLink-App-ClientVersion': String((2 << 16) | (4 << 8) | 10),
  };
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers.AuthorizationType = 'ilink_bot_token';
    headers['X-WECHAT-UIN'] = Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64');
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    body = { ...body, base_info: { channel_version: channelVersion, bot_agent: 'MemosBridge/1.0.0' } };
  }
  const response = await fetch(new URL(endpoint, officialOrigin(base)), {
    method: body ? 'POST' : 'GET',
    headers,
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new WeixinError(response.status);
  }
  const data = await response.json();
  if (data.ret || data.errcode) {
    throw new WeixinError(response.status, [data.ret, data.errcode].includes(-14) ? -14 : data.errcode || data.ret);
  }
  return data;
}

export async function loginWeixin({ showQr, askCode, signal }) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const qr = await request(defaultBase, '/ilink/bot/get_bot_qrcode?bot_type=3', {
      body: { local_token_list: [] }, signal,
    });
    const display = new URL(qr.qrcode_img_content);
    if (display.protocol !== 'https:' || !qr.qrcode) throw new Error('微信未返回可用的登录二维码。');
    showQr(display.href);

    let base = defaultBase;
    let verifyCode = '';
    const deadline = Date.now() + 3 * 60_000;
    while (Date.now() < deadline) {
      const params = new URLSearchParams({ qrcode: qr.qrcode });
      if (verifyCode) params.set('verify_code', verifyCode);
      const result = await request(base, `/ilink/bot/get_qrcode_status?${params}`, { signal, timeout: 35_000 })
        .catch((error) => {
          if (signal.aborted || (error instanceof WeixinError && error.status < 500)) throw error;
          return { status: 'wait' };
        });
      const status = String(result.status ?? '');
      if (status === 'confirmed') {
        const { bot_token: token, ilink_bot_id: botId, ilink_user_id: owner, baseurl } = result;
        if (typeof token !== 'string' || !token || typeof botId !== 'string' || !botId ||
            typeof owner !== 'string' || !owner) throw new Error('微信未返回完整的账号绑定信息。');
        return { token, botId, owner, base: officialOrigin(baseurl || base) };
      }
      if (status === 'expired' || status === 'verify_code_blocked') break;
      if (status === 'binded_redirect') throw new Error('微信未签发新凭证。请在微信插件里检查已有绑定。');
      if (status.includes('need_verifycode')) verifyCode = await askCode();
      if (status === 'scaned') verifyCode = '';
      if (status === 'scaned_but_redirect' && result.redirect_host) {
        base = officialOrigin(`https://${result.redirect_host}`);
      }
      await delay(1_000, undefined, { signal });
    }
  }
  throw new Error('微信绑定超时，请重新开始。');
}

export function weixinClient(session, signal) {
  const call = (endpoint, body, timeout) => request(session.base, `/ilink/bot/${endpoint}`, {
    body, token: session.token, signal, timeout,
  });
  return {
    updates: (cursor, timeout) => call('getupdates', { get_updates_buf: cursor }, timeout),
    reply: (message, text) => call('sendmessage', {
      msg: {
        from_user_id: '',
        to_user_id: message.from_user_id,
        client_id: randomUUID(),
        message_type: 2,
        message_state: 2,
        context_token: message.context_token,
        item_list: [{ type: 1, text_item: { text } }],
      },
    }),
  };
}
