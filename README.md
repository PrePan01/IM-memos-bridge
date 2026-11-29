# IM-memos-bridge

给自己的 QQ 机器人或微信 ClawBot 发一条文字，它会在 Memos 新建一条私密笔记，并回复「保存成功」。例如，发 `周五记得订车票 #待办`，就能在 Memos 里找到笔记和标签。

机器人只接收绑定账号发来的私聊，目前支持纯文字。服务在服务器上常驻，无需另开公网端口。

## 准备

- **Ubuntu 服务器**，已安装 Docker 和 Docker Compose **2.30 或以上**。部署和更新都在服务器的 SSH 终端通过 Docker 完成。[Docker 安装教程](https://docs.docker.com/engine/install/ubuntu/)
- **同一台服务器上的 Memos**，已完成账号设置，可通过本机的 `http://127.0.0.1:5230` 访问。项目已在 Memos **26.11.3** 上验证。[Memos 部署教程](https://usememos.com/docs/deploy/docker-compose)
- **QQ 机器人的 AppID 和 AppSecret**。用手机 QQ 扫码创建机器人，后台会显示这两项。[QQ 机器人快速创建](https://q.qq.com/qqbot/openclaw/index.html)
- **Memos 个人访问令牌**。在要接收笔记的 Memos 账号的个人设置中创建令牌，复制以 `memos_pat_` 开头的值。[Memos 令牌说明](https://usememos.com/docs/integrations/api-access)

## 首次部署 QQ

把项目文件放到服务器的 **`/opt/qq-memos/`**，包括隐藏文件 `.dockerignore`。登录服务器，进入该目录后执行：

```bash
sudo docker compose run --rm --build setup && sudo docker compose up -d --build
```

1. 按终端提示输入 **AppID**、**AppSecret** 和 **Memos 令牌**。AppSecret 和令牌输入时会隐藏。
2. 用自己的 QQ 私聊机器人，把终端给出的绑定消息发过去。Docker 会记住这个 QQ 账号并启动常驻服务。
3. 给机器人发一句测试文字。收到「保存成功」后，到 Memos 核对笔记。

初始化完成后，Docker 会移除临时的配置容器。凭证保存在服务器的 `bridge.env` 中。请把这个文件留在服务器上。

## 首次部署微信

个人微信需要能使用 **微信 ClawBot**。把项目文件上传到同一个部署目录，在服务器终端执行：

```bash
sudo docker compose run --rm --build weixin-setup && sudo docker compose up -d --build weixin-memos
```

按提示填写 Memos 个人访问令牌，用自己的手机微信扫终端上的二维码。如果微信要求输入验证码，把手机显示的数字填回终端。绑定完成后，私聊 ClawBot 发一条测试文字，收到「保存成功」就可以到 Memos 核对笔记。[腾讯微信接入说明](https://cloud.tencent.com/document/product/1831/137450) · [腾讯 iLink 协议](https://github.com/Tencent/openclaw-weixin/blob/main/docs/protocol_zh_CN.md)

微信和 QQ 可以分别启用。微信只处理扫码账号发给 ClawBot 的纯文字，笔记默认私密。微信会话和 Memos 令牌保存在服务器的 Docker 数据卷中。

## 日常更新

把新版文件上传到 **`/opt/qq-memos/`**，覆盖对应的同名文件，保留服务器上的 `bridge.env`。进入该目录执行：

```bash
sudo docker compose up -d --build
```

上面的命令更新 QQ。只更新微信时，在命令末尾加 `weixin-memos`。如果两个都在用，可以一起更新：

```bash
sudo docker compose --profile weixin up -d --build
```

更新后给机器人或 ClawBot 发一句测试文字确认。

## 常见问题

在部署目录查看更多日志：

```bash
sudo docker compose logs --tail=30 qq-memos
```

- **首次绑定超时**：确认把终端给出的完整绑定消息发到了自己的机器人私聊。若 QQ 后台要求 IP 白名单，填服务器的公网出口 IP，然后重跑首次部署命令。
- **Memos 令牌验证失败或日志显示 `401`**：检查令牌是否复制完整或已过期。已经部署的服务可直接修改服务器上的 `bridge.env`，再运行更新命令。
- **微信连接失效**：用 `sudo docker compose run --rm -e WEIXIN_REBIND=1 weixin-setup` 重新扫码，再用 `sudo docker compose up -d --force-recreate weixin-memos` 启动。
- **机器人说无法确认保存**：先到 Memos 查一下，再决定是否重发。
