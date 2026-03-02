# Poker Multiplayer Server - GCP Deployment Manual

This document provides detailed, step-by-step instructions for deploying and maintaining your Poker Multiplayer Server on Google Cloud Platform (GCP) Compute Engine.

---

## 1. Prerequisites

Before deploying, ensure your local environment (Mac) is prepared:
- **Google Cloud SDK**: Installed via `brew install --cask google-cloud-sdk`.
- **Authentication**: Run `gcloud auth login` and `gcloud config set project [YOUR_PROJECT_ID]`.
- **Instance Info**: You need your GCE instance name (e.g., `instance-20260228-073511`) and zone (e.g., `us-central1-c`).

---

## 2. Automated One-Click Deployment

We have provided a `deploy.sh` script in the project root. This is the recommended way to push updates.

### How it works:
1. It uses `gcloud compute scp` to transfer only essential files (`server.js`, `engine.js`, `db.js`, HTML files, `package.json`, and `package-lock.json`).
2. It **preserves** your server-side database (`poker.db`) and `node_modules`.
3. It automatically runs `npm install` on the server to sync dependencies.
4. It restarts the PM2 process (`poker-game`) to apply changes.

### To use it:
```bash
chmod +x deploy.sh
./deploy.sh
```

---

## 3. Manual Deployment Steps

If you need to perform actions manually via SSH:

### Step 3.1: Connect to Server
```bash
gcloud compute ssh [INSTANCE_NAME] --zone=[ZONE]
```

### Step 3.2: Manage the Application (PM2)
We use **PM2** to keep the server running in the background and auto-restart on crashes.
- **Check Status**: `pm2 list`
- **View Logs**: `pm2 logs poker-game`
- **Restart**: `pm2 restart poker-game`
- **Stop**: `pm2 stop poker-game`

### Step 3.3: Manual File Transfer
If you only want to transfer a specific file (e.g., `server.js`):
```bash
gcloud compute scp server.js [INSTANCE_NAME]:~/ --zone=[ZONE]
```

---

## 4. HTTPS & Voice Chat Configuration

Real-time voice chat requires a secure context (HTTPS).

### Step 4.1: SSL Certificates
The server is configured to automatically enable HTTPS if it finds `cert.pem` and `key.pem` in the project root.
1. Obtain your SSL certificate (e.g., from ZeroSSL or Let's Encrypt).
2. Rename your certificate file to `cert.pem` and your private key to `key.pem`.
3. Upload them to the server:
   ```bash
   gcloud compute scp cert.pem key.pem [INSTANCE_NAME]:~/ --zone=[ZONE]
   ```
4. Restart the server: `pm2 restart poker-game`.

### Step 4.2: Firewall Rules
Ensure the following ports are open in your GCP Console (VPC Network > Firewall):
- **TCP: 3000** (Default HTTP/HTTPS poker port)
- **TCP: 443** (If you redirect standard HTTPS)
- **UDP: 40000-60000** (Optional: recommended if using advanced WebRTC signaling in the future)

---

## 5. Persistence & Troubleshooting

- **Database**: The game data (users, chips) is stored in `poker.db`. The `deploy.sh` script **does not** overwrite this file to prevent data loss.
- **Ghost Players**: If you see "Left" players stuck on the board, they will be cleared automatically at the start of the next hand.
- **Environment Variables**: Use the `.env` file on the server to manage secrets like `JWT_SECRET`. You can edit it via `nano .env` after SSHing.

---

*Last Updated: March 1, 2026*
