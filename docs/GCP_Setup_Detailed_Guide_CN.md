# Google Cloud (GCP) 扑克服务器全能部署指南

这份文档详细记录了从零开始申请 Google Cloud 账号到最终上线扑克游戏服务的完整流程。

---

## 🟢 第一步：申请 Google Cloud 账号 (免费赠送 $300)

1.  **访问官网**：前往 [Google Cloud Console](https://console.cloud.google.com/)。
2.  **注册账号**：使用您的 Google 账号登录。如果您是新用户，通常可以申请 **90 天内 300 美元**的免费试用额度。
3.  **结算信息**：您需要绑定一张支持外币的双币信用卡（Visa/Mastercard）用于身份验证（Google 不会扣费，除非您超额使用并手动升级）。
4.  **创建项目**：在上方导航栏点击“选择项目” -> “新建项目”，起名为 `poker-game`。

---

## 🟡 第二步：创建虚拟服务器 (Compute Engine)

1.  **进入 VM 实例**：搜索 “Compute Engine” 并点击。
2.  **创建实例**：
    *   **名称**：`poker-server`（或者任何您喜欢的名字）。
    *   **区域**：建议选择 `us-central1` 或香港/台湾节点（由于地理位置，延迟可能更低）。
    *   **机器类型**：选 `e2-micro` 或 `e2-small` (免费层级通常支持 e2-micro)。
    *   **操作系统**：选择 **Ubuntu 22.04 LTS**。
3.  **防火墙设置**：勾选 “允许 HTTP 流量” 和 “允许 HTTPS 流量”。
4.  **创建**：等待几分钟，直到看到绿色的对勾和服务器的 **外部 IP**。

---

## 🟠 第三步：设置云端防火墙规则 (关键)

默认情况下，GCP 只开放 80 和 443 端口，我们需要手动开放我们的游戏端口（3000）。

1.  在控制台搜索 “VPC 网络” -> “防火墙”。
2.  点击 **“创建防火墙规则”**：
    *   **名称**：`allow-poker-3000`。
    *   **目标标记**：`http-server`（或者选择“网络中的所有实例”）。
    *   **来源 IP 范围**：`0.0.0.0/0`。
    *   **协议和端口**：勾选 `tcp`，输入 `3000`。
3.  点击 **“创建”**。

---

## 🔵 第四步：环境配置 (SSH 远程操作)

在您的 Mac 终端，或者直接点击控制台里的 “SSH” 按钮进入服务器，执行以下命令：

1.  **更新系统**：
    ```bash
    sudo apt update && sudo apt upgrade -y
    ```
2.  **安装 Node.js (推荐 Lts 版本)**：
    ```bash
    curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -
    sudo apt install -y nodejs
    ```
3.  **安装 PM2 (进程管理工具)**：
    ```bash
    sudo npm install -g pm2
    ```

---

## 🔴 第五步：上传与部署

### 方法 A：使用 `deploy.sh` (推荐)
在您的 Mac 本页目录中，我已经为您写好了 `deploy.sh` 脚本。您只需运行：
```bash
./deploy.sh
```
它会自动处理压缩、上传、安装依赖和重启 PM2。

### 方法 B：手动上传 (scp)
如果您想手动传某个文件，例如 `server.js`：
```bash
gcloud compute scp server.js [实例名]:~/ --zone=[区域]
```

---

## 🟣 第六步：HTTPS 证书 (可选但在语音功能中必须)

语音通话功能需要 HTTPS。
1.  **获取证书**：从 ZeroSSL 或 Let's Encrypt 获取 `cert.pem` 和 `key.pem`。
2.  **上传证书**：将它们上传到服务器根目录。
3.  **重启服务**：`pm2 restart poker-game`。
4.  服务端代码会自动识别证书并开启 443/HTTPS 模式。

---

*祝您的游戏大卖！如有任何配置问题，请随时查看本指南。*
