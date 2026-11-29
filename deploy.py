#!/usr/bin/env python3
"""Deploy the QQ bridge, or update the bridge while keeping its local credentials."""

import fcntl
import getpass
import http.client
import json
import os
import re
import secrets
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CONFIG = ROOT / "bridge.env"
SERVICE = "qq-memos"
MEMOS = "http://127.0.0.1:5230"
BINDING_READY = "QQ 已连接，等待绑定。"
RUNNING_READY = "QQ 已连接，正在接收已绑定账号的私聊。"


def docker(*args, capture=False):
    return subprocess.run(
        ["docker", *args], cwd=ROOT, check=True, text=True, capture_output=capture
    ).stdout


def compose(*args, capture=False):
    return docker("compose", *args, capture=capture)


def read_config():
    if not CONFIG.exists():
        return {}
    return dict(
        line.split("=", 1)
        for line in CONFIG.read_text(encoding="utf-8").splitlines()
        if "=" in line and not line.lstrip().startswith("#")
    )


def save_config(values):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=ROOT, delete=False) as file:
        path = Path(file.name)
        try:
            for key, value in values.items():
                file.write(f"{key}={value}\n")
            file.close()
            path.replace(CONFIG)
        finally:
            path.unlink(missing_ok=True)


def ask(label, previous="", hidden=False):
    suffix = "（回车保留已有值）" if previous else ""
    prompt = f"{label}{suffix}："
    value = (getpass.getpass(prompt) if hidden else input(prompt)).strip() or previous
    if not value or not (value.isascii() and value.isprintable()) or any(ch.isspace() for ch in value):
        raise SystemExit(f"{label} 应填写一行不含空格的值。")
    return value


def read_memos(path, token=None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    connection = http.client.HTTPConnection("127.0.0.1", 5230, timeout=5)
    try:
        connection.request("GET", path, headers=headers)
        with connection.getresponse() as response:
            if token and response.status in (401, 403):
                raise SystemExit("Memos 令牌验证失败。请检查是否填错、过期或已撤销。")
            if response.status != 200:
                raise SystemExit(f"Memos 返回 HTTP {response.status}，请检查本机服务。")
            if not token:
                return json.load(response)
    except (OSError, http.client.HTTPException, ValueError):
        raise SystemExit(f"无法访问本机 Memos，请确认它已在 {MEMOS} 启动。") from None
    finally:
        connection.close()


def build():
    print("正在构建 QQ 转发服务…", flush=True)
    compose("config", "--quiet")
    compose("build", SERVICE)


def start(ready, recreate=False):
    args = ("--force-recreate",) if recreate else ()
    compose("up", "-d", "--no-build", *args, SERVICE)
    for _ in range(20):
        container = compose("ps", "-q", SERVICE, capture=True).strip()
        if container:
            logs = docker("logs", "--tail", "30", container, capture=True)
            if ready in logs:
                state = docker("inspect", "--format", "{{.State.Status}}", container, capture=True)
                if state.strip() == "running":
                    return
        time.sleep(2)
    raise SystemExit(
        "暂未确认 QQ 连接。请在此目录运行 sudo docker compose logs --tail=30 查看原因。"
    )


def deploy():
    version = compose("version", "--short", capture=True)
    version_match = re.search(r"(\d+)\.(\d+)", version)
    if not version_match or tuple(map(int, version_match.groups())) < (2, 30):
        raise SystemExit("请安装 Docker Compose 2.30 或以上版本。")

    profile = read_memos("/api/instance/profile")
    if profile.get("needsSetup"):
        raise SystemExit("请先在 Memos 网页完成初始设置并创建账号。")

    config = read_config()
    if config.get("QQ_OWNER_OPENID"):
        if not (config.get("QQ_APP_ID") and config.get("QQ_APP_SECRET")):
            raise SystemExit("请检查 bridge.env 中的 QQ AppID 和 AppSecret。")
        token = config.get("MEMOS_TOKEN", "")
        if not token.startswith("memos_pat_"):
            raise SystemExit("请检查 bridge.env 中的 Memos 个人访问令牌。")
        read_memos("/api/auth/me", token)
        build()
        start(RUNNING_READY)
        print("更新完成，QQ 已连接。现有绑定和凭证继续使用。")
        return

    if not (sys.stdin.isatty() and sys.stderr.isatty()):
        raise SystemExit("首次部署需要交互式 SSH 终端，请登录服务器后重新运行。")

    print("首次部署。请准备 QQ 机器人凭证和 Memos 个人访问令牌。")
    app_id = ask("QQ 机器人 AppID", config.get("QQ_APP_ID", ""))
    if not app_id.isdecimal():
        raise SystemExit("QQ AppID 应为数字。")
    app_secret = ask("QQ 机器人 AppSecret", config.get("QQ_APP_SECRET", ""), hidden=True)
    token = ask("Memos 个人访问令牌", config.get("MEMOS_TOKEN", ""), hidden=True)
    if not token.startswith("memos_pat_"):
        raise SystemExit("请填写以 memos_pat_ 开头的个人访问令牌。")
    read_memos("/api/auth/me", token)

    code = secrets.token_hex(16)
    config.update(QQ_APP_ID=app_id, QQ_APP_SECRET=app_secret, MEMOS_TOKEN=token,
                  QQ_OWNER_OPENID="", QQ_BIND_CODE=code)
    save_config(config)
    build()
    start(BINDING_READY)
    print(f"请用自己的 QQ 私聊机器人，发送这行：绑定 {code}")
    owner = ask("把机器人回复中的 OpenID 粘贴到这里", hidden=True)

    config.update(QQ_OWNER_OPENID=owner, QQ_BIND_CODE="")
    save_config(config)
    try:
        start(RUNNING_READY, recreate=True)
    except (SystemExit, subprocess.CalledProcessError, KeyboardInterrupt):
        config.update(QQ_OWNER_OPENID="", QQ_BIND_CODE="")
        save_config(config)
        raise
    print("部署完成。请给机器人发一句测试文字，确认收到「保存成功」。")


def main():
    if os.geteuid() != 0:
        raise SystemExit("请用 sudo python3 deploy.py 运行此脚本。")
    fd = os.open(ROOT, os.O_RDONLY | os.O_DIRECTORY)
    try:
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise SystemExit("这个目录里已有一次部署正在运行，请等它完成。") from None
        deploy()
    except FileNotFoundError:
        raise SystemExit("找不到 Docker 或部署文件，请先检查 Docker 安装和项目目录。") from None
    except subprocess.CalledProcessError as error:
        message = (error.stderr or "").strip()
        if message:
            print(message, file=sys.stderr)
        raise SystemExit("部署命令失败，请查看上面的错误后重新运行。") from None
    except KeyboardInterrupt:
        raise SystemExit("\n部署已中断，可以重新运行同一条命令。") from None
    finally:
        os.close(fd)


if __name__ == "__main__":
    main()
