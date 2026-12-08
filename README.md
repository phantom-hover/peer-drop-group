<div align="center">

# PeerDrop Group

**无中心服务器的端到端加密 P2P 群聊与 20GB 级文件夹流式直传工具**  
**Serverless, End-to-End Encrypted P2P Group Chat & 20GB-Scale Folder Streaming Transfer**

[![License: MIT](https://img.shields.io/badge/License-MIT-07c160.svg)](./LICENSE)
[![Built with Vite](https://img.shields.io/badge/Vite-8.x-646cff.svg)](https://vite.dev/)
[![React 19](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev/)
[![WebRTC + Nostr](https://img.shields.io/badge/P2P-WebRTC%20%2B%20Nostr-07c160.svg)](https://github.com/dmotz/trystero)

[简体中文](#-简体中文) · [English](#-english)

</div>

---

## 🇨🇳 简体中文

### 项目简介

**PeerDrop Group** 是一款**纯前端、零后端服务器**的跨网 P2P 群组协作与超大文件直传桌面级 Web 应用。  
无需注册账号、无需部署任何后端存储或中转服务，只需打开网页输入相同的小组名与密码，即可依托公共 Nostr Relays 完成 WebRTC 握手，在浏览器之间建立端到端加密的直连通道，实现实时群聊、代码片段分享、以及 **20GB 级单文件 / 嵌套文件夹流式直传**。

### 核心特性

- **仿微信桌面端双栏 UI**：左侧深色导航栏（头像色块、昵称、ECDSA 公钥指纹状态灯、身份密钥与网络设置入口）、中间小组与在线成员栏（自动记录最近小组一键重连，无需重输密码）、右侧沉浸式群聊与传输工作区。
- **20GB+ 级低内存流式直传**：
  - 分享阶段**零内容预读**，仅扫描目录树元数据并保留本地 `File` 句柄。
  - 发送端按 **16KB 固定分片**按需读取（`File.slice`），结合底层 WebRTC `RTCDataChannel.bufferedAmount` **256KB 背压控制**与端到端滑动窗口，杜绝标签页 OOM。
  - 接收端优先调用 **File System Access API**（`showSaveFilePicker` / `showDirectoryPicker`）逐片流式直写硬盘；在 Firefox / Safari 等不支持的浏览器上自动启用 Blob 降级下载并给出大文件内存提示。
- **可折叠/展开树形目录共享**：支持拖拽或选择整个文件夹，聊天流中渲染为可逐级展开的树形目录卡片，支持单文件按需点击下载或整文件夹一键批量下载，实时展示进度条、传输速率（MB/s）、预计剩余时间（ETA）与取消按钮。
- **去中心化 ECDSA P-256 身份认证**：首次启动由浏览器原生 Web Crypto API 自动生成非对称密钥对，派生不可伪造的公钥指纹；所有成员声明与群聊消息均附带数字签名并自动验签，支持导出/导入 JSON 密钥包跨设备迁移身份。
- **无服务器历史留言漫游**：本地按房间缓存近期已验签消息，新成员入群或重连时自动与在线成员增量比对并按确定性顺序补齐缺失消息。
- **代码片段与网络定制**：内置代码片段发送器（带语言标识、行号与一键复制按钮）；支持在设置中配置自定义 **STUN / TURN 节点**（带内置 ICE 连通性测速）与自定义 **Nostr Relays**。
- **纯静态零运维部署**：已配置 Vite `base: './'` 与 GitHub Actions 自动发布流水线，推送到 `main` 分支即可一键上线 GitHub Pages。

### 零服务器 P2P 架构说明

```mermaid
sequenceDiagram
    participant A as 分享方 (Browser A)
    participant N as Public Nostr Relays (信令层)
    participant B as 接收方 (Browser B)

    Note over A,B: 本地计算 SHA-256(小组名 + 密码) 派生 roomId 与加密口令
    A->>N: joinRoom(roomId) 加密交换 WebRTC SDP / ICE
    B->>N: joinRoom(roomId) 加密交换 WebRTC SDP / ICE
    A<<->>B: 建立端到端加密 WebRTC 直连 + ECDSA 身份互验 + 增量历史同步

    A->>A: 扫描文件/文件夹目录树（零预读文件内容）
    A->>B: SHARE_TREE 广播轻量目录清单

    B->>B: 用户点击下载 -> 打开本地硬盘写入流 (File System Access API)
    B->>A: REQ_FILE (transferId, fileId, offset=0)

    loop 16KB 分片 + 256KB bufferedAmount 背压 + 滑动窗口流控
        A->>A: file.slice(offset, offset + 16KB)
        A->>B: 专用预协商 DataChannel 二进制帧 (FILE_CHUNK)
        B->>B: writable.write(chunk) 直接落盘
    end

    B->>B: writable.close() 完成校验并落盘
    B->>A: FILE_ACK (status: complete)
```

核心分层目录：

```text
src/
├── types/protocol.ts          # 身份、群聊消息、目录树与 P2P 信令协议契约
├── services/
│   ├── identity.ts            # Web Crypto (ECDSA P-256) 本地身份生成、签名验签与 JSON 导入导出
│   ├── p2pRoom.ts             # Trystero (Nostr) 房间派生、成员发现、验签群聊与增量历史同步
│   └── fileTransfer.ts        # 20GB 级文件/文件夹流式直传引擎（16KB 分片、256KB 背压、流式写盘）
├── components/                # 仿微信桌面端双栏 UI 组件与弹窗
├── utils/                     # 本地存储管理、WebRTC 实时延迟采样与消息格式化工具
└── App.tsx                    # 顶层状态装配
```

### 本地运行方式

#### 环境要求

- **Node.js >= 22**（`trystero 0.27.x` 要求）与 `npm`
- 现代浏览器（推荐 **Chrome / Edge** 以启用 20GB+ 磁盘流式直写；需通过 `http://localhost` 或 **HTTPS** 访问以确保 `crypto.subtle` 可用）

#### 启动步骤

```bash
# 1. 克隆仓库
git clone https://github.com/<your-username>/peer-drop-group.git
cd peer-drop-group

# 2. 安装依赖
npm install

# 3. 启动本地开发服务器
npm run dev

# 4. 代码检查与生产构建
npm run lint
npm run build

# 5. 本地预览生产构建产物
npm run preview
```

> **双端本地联调技巧**：打开两个浏览器窗口（或普通窗口 + 无痕窗口）访问本地地址，输入相同的小组名与密码，即可在几秒内自动发现彼此并测试群聊、代码发送、历史漫游与大文件夹直传。

### GitHub Pages 一键部署步骤

本项目已内置 `vite.config.ts`（`base: './'`）和 [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml)，零配置即可部署到任意 GitHub Pages 子路径（如 `https://<username>.github.io/peer-drop-group/`）：

1. **Fork 或推送**本仓库到你的 GitHub 账号。
2. 进入仓库的 **Settings → Pages**。
3. 在 **Build and deployment → Source** 中选择 **GitHub Actions**。
4. 向 `main` 分支推送代码（或在 **Actions → Deploy PeerDrop Group to GitHub Pages** 点击 **Run workflow** 手动触发）。
5. 等待工作流自动完成 `npm ci → npm run lint → npm run build → deploy-pages`，即可通过生成的 HTTPS 链接直接访问使用。

### 隐私与安全说明

- **房间与口令隔离**：小组名与密码仅在浏览器本地通过带盐值的 `SHA-256` 派生为 `roomId` 与信令加密密钥，公共 Nostr Relays 不会接收到明文小组名，也无法解密 WebRTC 信令握手载荷。
- **端到端加密传输**：群聊文本、代码片段、目录清单及文件二进制分片全部通过 WebRTC DTLS/SCTP 端到端加密通道在成员浏览器之间直接传输，**不经过任何中心服务器落盘存储**。
- **防伪造数字签名**：每位成员在本地生成 ECDSA P-256 非对称密钥对，所有身份声明与群聊消息均由发送者私钥签名、接收者公钥验签，防止历史同步过程中的身份冒充与消息篡改。
- **本地存储边界说明**：
  - 你的 ECDSA 私钥、近期聊天历史缓存与「最近小组」快捷重连记录仅保存在当前浏览器的 `localStorage` 中，**切勿在公共/他人设备上勾选保存最近小组或留存未导出的私钥**。
  - 若你在复杂 NAT 网络下配置了第三方 **TURN 中继节点**，加密后的 WebRTC 流量会经该中继转发（依然保持 DTLS 端到端加密，中继无法读取明文）。
  - Nostr 信令阶段需与公共 Relay 建立 WebSocket 连接，WebRTC 点对点直连会向同组成员暴露 ICE 网络地址（IP/端口），属标准 WebRTC 工作机制。

### 浏览器兼容性

| 浏览器 | P2P 群聊与验签 | 单文件直传 | 文件夹批量直传 | 20GB+ 超大文件支持 |
| --- | :---: | :---: | :---: | :---: |
| **Chrome / Edge (Desktop)** | ✅ 完整支持 | ✅ 硬盘流式直写 | ✅ 目录流式直写 | ✅ 零内存堆积 |
| **Firefox / Safari** | ✅ 完整支持 | ✅ Blob 降级下载 | ✅ 逐文件下载队列 | ⚠️ 受浏览器内存上限限制（>512MB 自动提示） |

---

## 🇺🇸 English

### Overview

**PeerDrop Group** is a **100% frontend, zero-backend** cross-network P2P group chat and massive file/folder direct transfer desktop-class web app.  
No sign-up, no central server, and no cloud storage required. Open the web page, enter the same Group Name and Password with your teammates, and PeerDrop Group uses public Nostr relays strictly for encrypted WebRTC signaling to establish direct end-to-end encrypted peer connections for real-time messaging, code snippet sharing, and **20GB-scale streaming file & folder transfers**.

### Key Features

- **WeChat-Desktop-Inspired Dual-Column UI**:
  - **Left Navigation Rail**: Displays your avatar color block, nickname, live ECDSA fingerprint indicator, and modal shortcuts for Groups, Identity Key Management (JSON Import/Export), and Network & Storage Settings.
  - **Middle Sidebar (Groups & Members)**: Quick "Create / Join Group" entry, persistent **Recent Groups** list for one-click reconnection without retyping passwords, and live online member list with ECDSA verification badges & per-peer RTT/path indicators.
  - **Right Chat Workspace**: Top bar with group name, online member count, and real-time P2P latency/relay telemetry; message stream supporting left/right bubbles, rich code snippets (language badge, line numbers, one-click copy), single-file cards, and **collapsible tree-view shared folder cards**; bottom composer with drag-and-drop sharing, toolbar actions (File, Folder, Code Snippet), and `Enter` to send / `Shift+Enter` for newline.
- **20GB+ Low-Memory Streaming Transfer Engine**:
  - **Zero pre-reading**: Scanning files or nested folders only collects lightweight metadata and stores local `File` handles.
  - **16KB on-demand slicing + 256KB backpressure**: Uses `File.slice` on demand with WebRTC `RTCDataChannel.bufferedAmount` backpressure and sliding-window ACK flow control to keep memory flat.
  - **Direct-to-disk streaming**: Uses the **File System Access API** (`showSaveFilePicker` / `showDirectoryPicker`) in Chromium browsers to stream chunks directly to disk, with automatic Blob fallback for Firefox/Safari.
- **Self-Sovereign ECDSA P-256 Identity**: Automatically generates a local Web Crypto key pair on first launch, signs every peer announcement and chat message, and supports versioned JSON backup/restore across devices.
- **Serverless History Sync**: Caches verified messages per room in `localStorage` and incrementally syncs missing messages with online peers upon joining or reconnecting.
- **Custom STUN / TURN & Nostr Relays**: Optional custom ICE (STUN/TURN) server management with built-in WebRTC candidate connectivity testing, plus custom Nostr relay configuration.
- **Static GitHub Pages Ready**: Pre-configured with Vite `base: './'` and a GitHub Actions deployment workflow.

### Serverless P2P Architecture

```mermaid
flowchart LR
    subgraph Local["Browser Client (Zero Backend)"]
        UI["WeChat-Style Dual-Column UI<br/>src/components/*"]
        ID["ECDSA P-256 Identity<br/>src/services/identity.ts"]
        ROOM["P2P Room & History Sync<br/>src/services/p2pRoom.ts"]
        XFER["20GB Streaming Transfer Engine<br/>src/services/fileTransfer.ts"]
        UI --> ID
        UI --> ROOM
        UI --> XFER
        ROOM --> ID
        XFER --> ROOM
    end

    ROOM <-->|"Encrypted SDP / ICE Signaling<br/>SHA-256 Derived Room Hash"| NOSTR["Public Nostr Relays"]
    ROOM <-->|"WebRTC DTLS/SCTP<br/>Signed Chat & Control Signals"| PEER["Remote Peer Browsers"]
    XFER <-->|"Dedicated Negotiated DataChannel<br/>16KB Chunks · 256KB Backpressure"| PEER
```

### Local Development

#### Prerequisites

- **Node.js >= 22** and `npm`
- Modern browser (**Chrome / Edge** recommended for 20GB+ direct disk streaming; must run in a secure context — `http://localhost` or **HTTPS** — for `crypto.subtle`)

#### Commands

```bash
# 1. Clone the repository
git clone https://github.com/<your-username>/peer-drop-group.git
cd peer-drop-group

# 2. Install dependencies
npm install

# 3. Start development server
npm run dev

# 4. Lint & build for production
npm run lint
npm run build

# 5. Preview production build locally
npm run preview
```

### One-Click Deployment to GitHub Pages

This project includes `base: './'` in [`vite.config.ts`](./vite.config.ts) and an automated GitHub Actions workflow at [`.github/workflows/deploy.yml`](./.github/workflows/deploy.yml):

1. **Fork or push** this repository to GitHub.
2. Open your repository **Settings → Pages**.
3. Under **Build and deployment → Source**, choose **GitHub Actions**.
4. Push to `main` (or trigger **Deploy PeerDrop Group to GitHub Pages** manually from the **Actions** tab).
5. Your app will build and publish automatically to `https://<your-username>.github.io/<repo-name>/` with full HTTPS support.

### Privacy & Security

- **Derived Room Isolation**: Group names and passwords are hashed locally via salted `SHA-256` into an opaque `roomId` and signaling encryption key. Plaintext group names are never broadcast to public Nostr relays.
- **End-to-End Encrypted Transport**: All chat messages, code snippets, folder manifests, and file chunks travel directly between peers over WebRTC DTLS/SCTP encryption without touching any central storage server.
- **Cryptographic Authenticity**: Peer identities and every chat message are signed with ECDSA P-256 (`SHA-256`) and verified on receipt and during history sync to prevent spoofing or tampering.
- **Local Storage & Network Notes**:
  - Your ECDSA private key, cached room histories, and saved "Recent Groups" shortcuts stay strictly inside your browser's `localStorage`. Avoid saving recent groups or leaving unexported keys on shared/public machines.
  - Peer-to-peer WebRTC connections exchange ICE candidates (network IP/port) with members in the same password-protected room; optional TURN relays only forward DTLS-encrypted packets and cannot read plaintext content.

### License

Released under the [MIT License](./LICENSE).
