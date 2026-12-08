# PeerDrop Group 架构与技术规范

本文档为 `peer-drop-group` 后续所有开发的统一技术规范与模块契约。所有新增代码必须遵守本文档约定的目录划分、协议定义、数据流与工程约束。

---

## 1. 项目定位

- **核心定位**：纯前端、零后端服务器的跨网 P2P 群组大文件（20GB 级）与文件夹直传 + 群聊留言板工具。
- **部署目标**：纯静态产物构建，直接支持部署到 **GitHub Pages**（HTTPS 安全上下文，`vite.config.ts` 已配置 `base: './'`）。
- **设计原则**：
  - **无中心服务器**：依托公共 Nostr Relay 进行无服务器 WebRTC 信令交换，建立端到端加密的 WebRTC DataChannel 直连；文件内容与聊天数据不经过任何中心存储。
  - **20GB 级低内存直传**：严格禁止将大文件一次性读入内存；采用目录树元数据先导、16KB 按需分片读取、256KB 发送缓冲区背压控制与流式落盘写入，保证收发双方内存占用恒定可控。
  - **身份自主可控**：基于浏览器原生 Web Crypto API（ECDSA）在本地生成非对称密钥身份，支持密钥导出/导入以跨设备迁移身份。
  - **桌面级体验**：仿微信桌面端双栏布局，轻量简洁，统一使用 Tailwind CSS 与 `lucide-react` 图标。

---

## 2. 技术栈与运行时约束

| 类别 | 选型与版本 | 说明 |
| --- | --- | --- |
| 构建工具 | Vite (`^8.4.0`) | 启用 `base: './'` 适配 GitHub Pages 子路径部署 |
| 前端框架 | React (`^19.3.1`) + TypeScript (`~7.0.2`) | 严格类型检查（`verbatimModuleSyntax`、`erasableSyntaxOnly`） |
| 样式方案 | Tailwind CSS v4 (`@tailwindcss/vite`) | 在 `src/index.css` 中通过 `@import "tailwindcss";` 启用 |
| 图标库 | `lucide-react` (`^1.89.0`) | 统一 UI 线性图标风格 |
| P2P 信令 | `trystero` (`^0.27.0`) | 默认封装并导出 `@trystero-p2p/nostr` 策略 |

### Trystero `0.27.x` API 约束提醒

- 直接从 `'trystero'` 导入 Nostr 策略 API（如 `joinRoom`、`defaultRelayUrls`、`getRelaySockets`），**不使用旧版 `'trystero/nostr'` 子路径**。
- `room.makeAction<T>(namespace)` 返回对象 `{ send, onMessage, onReceiveProgress, onReceive }`（非旧版元组形式）。
- `room.getPeers()` 返回 `Record<string, PeerInfo>`，可通过 `peerInfo.connection` 获取底层 `RTCPeerConnection`，用于大文件直连通道与 `dataChannel.bufferedAmount` 精确背压控制。

### 浏览器运行环境要求

- 需运行在 **HTTPS**（如 GitHub Pages）或 `http://localhost` 安全上下文，以确保 `crypto.subtle`（Web Crypto API）与 `window.showSaveFilePicker()` 可用。
- 推荐 Chromium 内核浏览器（Chrome / Edge）以获得 20GB 级磁盘流式直写能力；非 Chromium 浏览器（Firefox / Safari）自动启用 Blob 降级下载。

---

## 3. 目录划分与模块职责

```text
src/
├── types/
│   └── protocol.ts          # 身份、消息、目录树与 P2P 信令协议类型定义
├── services/
│   ├── identity.ts          # Web Crypto (ECDSA) 本地身份密钥管理与持久化
│   ├── p2pRoom.ts           # trystero (nostr) 群组房间、成员发现、群聊与历史同步
│   └── fileTransfer.ts      # 20GB 级大文件与文件夹直传引擎（分片、背压、流式写盘）
├── components/              # 仿微信桌面端双栏 UI 组件
├── App.tsx                  # 应用顶层容器与状态装配
├── main.tsx                 # React 挂载入口
└── index.css                # Tailwind CSS v4 入口样式
```

---

### 3.1 `src/types/protocol.ts`

全局协议与数据模型单一事实来源（Single Source of Truth），不包含任何运行时副作用逻辑，仅导出 TypeScript `type` / `interface` 与协议常量：

1. **本地密钥身份类型**：
   - `LocalIdentity`：包含 `id`（公钥 SHA-256 派生指纹）、`nickname`、`publicKeyJwk`、`privateKeyJwk`、`createdAt`。
   - `PeerIdentity`：对外广播的公开身份信息（`id`、`peerId`、`nickname`、`publicKeyJwk`、`online`、`joinedAt`），严禁包含私钥字段。
   - `ExportedIdentityBundle`：用于导入/导出的版本化 JSON 结构（如 `version: 1`、`identity`）。

2. **群组消息体类型**：
   - `ChatMessage`：包含 `id`（UUID）、`roomId`、`senderId`（公钥指纹）、`senderName`、`kind`（`'text' | 'share' | 'system'`）、`content`、`shareTreeId?`、`timestamp`、`signature`（ECDSA 签名，用于验签防伪造）。
   - `HistorySyncPayload`：历史消息同步请求/响应体（基于已知消息 ID 集合或时间戳增量补齐）。

3. **共享文件夹目录树节点类型**：
   - `SharedTreeNode`：递归树节点，区分 `type: 'file' | 'directory'`；包含 `id`（`fileId` / 节点唯一标识）、`name`、`relativePath`、`size`（文件字节数，目录为其子节点总大小）、`lastModified?`、`mimeType?`、`children?: SharedTreeNode[]`。
   - `ShareTreeManifest`：一次共享发布的清单元数据（`shareId`、`ownerId`、`ownerPeerId`、`rootName`、`totalFiles`、`totalBytes`、`createdAt`、`root: SharedTreeNode`）。

4. **P2P 信令指令类型**（统一使用可辨识联合类型，字段 `type` 为指令标识）：
   - `CHAT_MSG`：群聊文本消息、系统通知与历史消息同步信令。
   - `SHARE_TREE`：向群组广播共享的单文件或文件夹目录树清单（仅传输元数据，不含文件内容）。
   - `REQ_FILE`：下载方向分享方发起文件/分片拉取请求（含 `transferId`、`shareId`、`fileId`、`offset`、`chunkSize`、`action?: 'start' | 'cancel'`）。
   - `FILE_CHUNK`：分享方发送的 16KB 文件数据分片（含 `transferId`、`fileId`、`seq`、`offset`、`byteLength`、`eof` 及二进制帧负载 `ArrayBuffer` / `Uint8Array`）。
   - `FILE_ACK`：接收方返回的流控与状态确认（含 `transferId`、`fileId`、`ackedSeq` / `ackedOffset`、`status: 'ok' | 'complete' | 'error' | 'cancelled'`、`reason?`）。

---

### 3.2 `src/services/identity.ts`

负责本地去中心化身份的生成、签名验签、导入导出与 `localStorage` 持久化：

- **密钥算法**：使用 `crypto.subtle.generateKey` 生成 **ECDSA P-256**（`{ name: 'ECDSA', namedCurve: 'P-256' }`，`extractable: true`）密钥对，签名哈希使用 `SHA-256`。
- **身份指纹**：对标准化后的公钥 JWK 计算 `SHA-256` 摘要，截取十六进制/Base32 短串作为不可伪造的 `userId`。
- **本地持久化**：以 JSON 形式持久化到 `localStorage`（约定统一键名前缀，如 `peer-drop:identity:v1`）；首次启动若无记录则自动生成新身份并缓存。
- **导入与导出**：
  - `exportIdentity()`：导出包含昵称、公钥 JWK 与私钥 JWK 的 JSON 字符串（支持下载为备份文件或复制文本）。
  - `importIdentity(rawJson)`：校验结构合法性并通过 `crypto.subtle.importKey` 验证密钥对可用性及公私钥匹配后，覆盖写入 `localStorage`。
- **签名与验签**：提供 `signPayload(data)` 与 `verifyPayload(publicKeyJwk, data, signature)`，供群聊消息与身份声明防篡改使用。

---

### 3.3 `src/services/p2pRoom.ts`

封装 `trystero`（Nostr 策略）的房间生命周期与群组通信能力：

- **房间 ID 安全派生**：
  - 输入：`groupName`（小组名）与 `password`（小组密码）。
  - 规范化输入后，使用 `crypto.subtle.digest('SHA-256', ...)` 计算带命名空间盐值的哈希摘要（如 `SHA-256("peer-drop-group:v1:" + groupName.trim() + ":" + password)`），转换为十六进制字符串作为 `roomId`。
  - 同时向 `joinRoom` 传入派生加密口令，确保公共 Nostr Relay 上既不暴露明文小组名，也隔离非持密节点。
- **成员发现与在线状态**：
  - 监听 `onPeerJoin` / `onPeerLeave` 维护在线成员映射表。
  - 新节点连通后互换 `PeerIdentity` 声明，建立 `peerId <-> userId` 映射。
- **群聊广播与去中心化历史同步**：
  - 封装 `CHAT_MSG` 动作通道，发送前用本地 ECDSA 私钥签名，接收后校验签名并按 `message.id` 去重写入内存及本地历史缓存（`localStorage` 按 `roomId` 分桶保留近期记录）。
  - **历史记录同步**：当新成员加入或重连时，与当前在线成员交换本地最新消息游标/ID 集合，拉取缺失消息并按 `(timestamp, id)` 确定性排序合并，实现无服务器环境下的留言板历史漫游。
- **目录树广播与直连通道支撑**：
  - 封装 `SHARE_TREE`、`REQ_FILE`、`FILE_ACK` 等控制信令的收发订阅。
  - 暴露获取目标节点 `RTCPeerConnection` 的只读访问器，供 `fileTransfer.ts` 创建/复用底层 `RTCDataChannel` 执行高吞吐大文件传输。

---

### 3.4 `src/services/fileTransfer.ts`

20GB 级大文件与文件夹直传的核心引擎，严格遵循以下技术规范：

1. **文件夹目录树解析（零内容读取）**：
   - 支持两种选择方式：`<input type="file" webkitdirectory multiple />`（解析 `file.webkitRelativePath`）与拖拽事件（递归遍历 `DataTransferItem.webkitGetAsEntry()`）。
   - 解析过程**仅读取文件元数据**（名称、相对路径、大小、`lastModified`），生成 `ShareTreeManifest` 并在本地内存维护 `Map<fileId, File>` 句柄索引；**严禁在扫描或共享阶段调用 `arrayBuffer()` / `text()` / `FileReader`**。

2. **16KB 固定分片按需读取**：
   - 常量约定：`CHUNK_SIZE = 16 * 1024`（16KB，安全低于各浏览器 WebRTC SCTP 最大消息尺寸限制，避免隐式分片与断链）。
   - 仅当收到对端 `REQ_FILE` 后，按当前 `offset` 通过 `file.slice(offset, offset + CHUNK_SIZE).arrayBuffer()` 顺序逐片读取，支持任意 20GB 级文件（JS `Number.MAX_SAFE_INTEGER` 可安全表示至 9PB）。

3. **`dataChannel.bufferedAmount` 背压控制（阈值 256KB）**：
   - 常量约定：`BUFFERED_HIGH_WATER_MARK = 256 * 1024`（256KB），`BUFFERED_LOW_WATER_MARK = 64 * 1024`（64KB）。
   - 发送每个 `FILE_CHUNK` 前检查底层 `dataChannel.bufferedAmount`：
     - 若 `bufferedAmount >= 256KB`，立即暂停读取下一分片，设置 `dataChannel.bufferedAmountLowThreshold = 64KB`，并 `await` `bufferedamountlow` 事件（附带 `close` / `error` / `AbortSignal` 中断监听）后再恢复发送。
   - 通过背压机制严格限制内存中的待发队列上限，避免高速读盘导致浏览器标签页 OOM。

4. **硬盘流式写入与 Blob 降级策略**：
   - **优先路径（File System Access API）**：接收方点击下载文件时（在用户手势上下文中）调用 `window.showSaveFilePicker({ suggestedName })` 获取 `FileSystemFileHandle`，调用 `handle.createWritable()` 打开写入流；每收到一个 `FILE_CHUNK` 按序 `await writable.write(chunk)` 直接写入本地硬盘，收齐并校验后调用 `await writable.close()` 并回传 `FILE_ACK (complete)`。整过程内存零堆积，可稳定支撑 20GB 级单文件。
   - **文件夹批量下载**：优先检测 `window.showDirectoryPicker()`，在授权目录下按 `relativePath` 逐级 `getDirectoryHandle(..., { create: true })` 并流式写入各子文件；不支持目录选择器时提供逐文件保存队列。
   - **降级路径（Blob 缓存下载）**：当浏览器不支持 `showSaveFilePicker`（如 Firefox、Safari 或受限 WebView）时，自动降级为内存 `Uint8Array[]` 缓冲，完成后组装 `new Blob(chunks)` 并通过 `URL.createObjectURL` 触发浏览器下载（完成后及时 `revokeObjectURL` 释放内存），同时对超大文件（如 `> 512MB`）在 UI 层给出降级内存风险提示。

5. **传输状态管理与控制**：
   - 维护活跃的上传/下载任务表，向 UI 暴露只读订阅（传输状态、已传字节、总字节、实时速率 B/s、预计剩余时间 ETA）。
   - 支持单任务取消（发送 `FILE_ACK` / `REQ_FILE` 取消指令，释放 `WritableStream` / `AbortController`）与节点断线异常清理。

---

### 3.5 `src/components/`

采用**仿微信桌面端双栏 UI 布局**，组件保持展示与交互职责纯粹，不直接操作 WebRTC、Web Crypto 或底层文件流 API：

- **左栏（固定宽度导航与群组/状态侧栏）**：
  - 顶部：本地身份摘要卡片（头像首字母、昵称、短密钥指纹、身份设置/密钥导入导出弹窗入口）。
  - 中部：小组连接面板（输入小组名 + 密码加入/切换群组，展示历史加入小组列表与当前连接状态）。
  - 底部：当前群组在线成员列表与实时传输任务队列快捷入口。
- **右栏（主对话与文件直传工作区）**：
  - 顶栏：当前小组名称、在线人数、Nostr 信令/P2P 连接状态指示灯与共享目录概览开关。
  - 主内容区：仿微信风格消息时间线（左右气泡展示群聊消息；收到 `SHARE_TREE` 时渲染为可展开/折叠的**共享文件/文件夹卡片**，支持在目录树中按单文件或整文件夹点击「直传下载」，内嵌实时进度条、速度显示与取消按钮）。
  - 底栏：工具条（选择文件、选择文件夹共享、支持全区域拖拽文件夹进入共享）+ 多行消息输入框与发送按钮。

---

## 4. 核心 P2P 交互时序

```mermaid
sequenceDiagram
    participant A as 分享方 (Peer A)
    participant N as Nostr Public Relays
    participant B as 接收方 (Peer B)

    Note over A,B: 使用 SHA-256(小组名 + 密码) 派生 roomId
    A->>N: joinRoom(roomId) 交换 WebRTC 信令
    B->>N: joinRoom(roomId) 交换 WebRTC 信令
    A<<->>B: WebRTC 直连建立 + ECDSA 身份确认 + 历史消息同步

    A->>A: 解析文件夹目录树（仅元数据，不读文件内容）
    A->>B: SHARE_TREE (目录树清单)

    B->>B: 用户点击下载 -> window.showSaveFilePicker() 打开写入流
    B->>A: REQ_FILE (transferId, fileId, offset=0)

    loop 逐片流式传输 (16KB / 片)
        A->>A: file.slice(offset, offset + 16KB)
        A->>A: 检查 dataChannel.bufferedAmount < 256KB（超阈值等待 bufferedamountlow）
        A->>B: FILE_CHUNK (seq, offset, binary)
        B->>B: writable.write(chunk) 直接落盘（或 Blob 降级）
    end

    B->>B: writable.close() 完成落盘
    B->>A: FILE_ACK (status: complete)
```

---

## 5. 开发与构建规范

1. **分层边界**：
   - `src/types/protocol.ts` 不依赖任何业务模块或 React。
   - `src/services/*` 为纯 TypeScript 服务层，不依赖 React 组件；通过回调或轻量事件订阅向 UI 同步状态。
   - `src/components/*` 仅通过 `src/services/*` 与 `src/types/protocol.ts` 协作。
2. **代码质量与类型检查**：
   - 启用 `npm run build`（即 `tsc -b && vite build`）作为每次里程碑提交前的必过门禁。
   - 所有跨模块类型导入必须遵循 `import type { ... }`（适配 `verbatimModuleSyntax: true`）。
3. **GitHub Pages 发布**：
   - 保持 `vite.config.ts` 中 `base: './'` 与静态资源相对路径引用。
   - 执行 `npm run build` 后，直接发布 `dist/` 目录即可在任意 GitHub Pages 仓库子路径正常运行。
