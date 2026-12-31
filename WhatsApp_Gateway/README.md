# WhatsApp Gateway

Node.js ও Baileys দিয়ে WhatsApp সংযোগ, API, লগইন, কিউ ও শিডিউল চলে। প্যানেল Laravel Blade ও Tailwind CSS দিয়ে তৈরি। ডেটা স্থানীয় SQLite ফাইলে থাকে।

## Ubuntu Server 24.04 LTS-এ ইনস্টল

এটি নতুন সার্ভারে খালি ডেটাবেস দিয়ে শুরু করার নির্দেশিকা। প্রতিটি কমান্ড আলাদাভাবে চালান। ইনস্টলার স্ক্রিপ্ট, Docker, PHP সার্ভার বা আলাদা MySQL সার্ভার লাগবে না। প্যানেলের তৈরি HTML, CSS, JS ও ফন্ট প্যাকেজে আছে।

### একটিই কনফিগারেশন ফাইল

Node.js ও Laravel দুটোই `WhatsApp_Gateway/.env` পড়ে। এটি `engine/` ও `web/` ফোল্ডারের পাশে থাকবে। `.env.example` শুধু নতুন ইনস্টলের নমুনা। পুরোনো ইনস্টলে নিজের `.env` ও `APP_KEY` রেখে দিন। সেটিংস বদলালে Node.js রিস্টার্ট করুন। ডেটা ও সেশনের আপেক্ষিক পথ আগের মতো `engine/` থেকে গণনা হয়।

### ১. প্যাকেজ আপলোড

নিজের কম্পিউটারে `WhatsApp_Gateway` ফোল্ডারে Terminal খুলুন। প্যাকেজে সরাসরি `.env.example`, `README.md` ও `engine/` রাখুন। নিজের `.env`, `node_modules/`, `data/`, `logs/` ও `auth_info/` বাদ দিন। নিচের সব কমান্ডে `admin` ও `SERVER_IP` আপনার Ubuntu SSH ইউজার ও সার্ভারের ঠিকানা দিয়ে বদলে নিন। SSH ইউজারের sudo অনুমতি লাগবে।

```powershell
scp ./whatsapp-gateway-ubuntu.zip admin@SERVER_IP:~/
ssh admin@SERVER_IP
```

### ২. Node.js ও প্রয়োজনীয় প্যাকেজ

Ubuntu টার্মিনালে চালান।

```bash
sudo apt update
sudo apt install -y ca-certificates curl unzip xz-utils nano
uname -m
node -v
npm -v
```

Node.js 22.13 বা তার পরের 22.x এবং npm থাকলে সরাসরি ধাপ ৩-এ যান। এখানে Node.js 22.20.0 দিয়ে অ্যাপ পরীক্ষা করা হয়েছে। স্ট্যান্ডার্ড Node.js ইনস্টলেশনে বিল্ট-ইন SQLite থাকতে হবে।

Node.js না থাকলে [Node.js-এর অফিসিয়াল 22.x ডাউনলোড তালিকা](https://nodejs.org/dist/latest-v22.x/) থেকে Linux binary নিন। নিচের কমান্ডগুলো `x86_64` সার্ভারের জন্য। `aarch64` হলে শুধু প্রথম কমান্ডে `x64` বদলে `arm64` লিখুন। একই টার্মিনালে চালান।

```bash
ARCH=x64
mkdir -p ~/gateway-node
cd ~/gateway-node
curl -fSLO https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt
FILE=$(awk -v suffix="linux-$ARCH.tar.xz" 'index($2, suffix) {print $2; exit}' SHASUMS256.txt)
echo "$FILE"
curl -fSLO "https://nodejs.org/dist/latest-v22.x/$FILE"
grep -F "  $FILE" SHASUMS256.txt | sha256sum -c -
```

ফাইলের নাম ও `OK` ফলাফল দেখে তবেই আনপ্যাক করুন। এই ধাপটি নতুন ইনস্টলের জন্য।

```bash
sudo mkdir -p /opt/node22
sudo tar -xJf "$FILE" -C /opt/node22 --strip-components=1
sudo ln -s /opt/node22/bin/node /usr/local/bin/node
sudo ln -s /opt/node22/bin/npm /usr/local/bin/npm
hash -r
node -v
npm -v
command -v node
node -p "typeof require('node:sqlite').DatabaseSync"
```

শেষ কমান্ডের ফল `function` হওয়া উচিত। `command -v node` এর ফলটি ধাপ ৪-এ লাগবে।

### ৩. অ্যাপের ফাইল ও কনফিগারেশন

Ubuntu-তে অ্যাপের জন্য আলাদা সিস্টেম ইউজার তৈরি করুন। এই ধাপ একবারই চালাবেন।

```bash
cd ~
sudo adduser --system --group --home /opt/whatsapp-gateway whatsapp-gateway
sudo unzip -n ~/whatsapp-gateway-ubuntu.zip -d /opt/whatsapp-gateway
sudo chown -R whatsapp-gateway:whatsapp-gateway /opt/whatsapp-gateway
sudo chmod 750 /opt/whatsapp-gateway
cd /tmp
sudo -u whatsapp-gateway -H npm --prefix /opt/whatsapp-gateway/engine ci --omit=dev
sudo -u whatsapp-gateway cp -n /opt/whatsapp-gateway/.env.example /opt/whatsapp-gateway/.env
sudo chmod 600 /opt/whatsapp-gateway/.env
sudo -u whatsapp-gateway -H nano /opt/whatsapp-gateway/.env
```

প্রথমবার SSH টানেল দিয়ে সেটআপের জন্য নিচের মানগুলো রাখুন। আগে থেকে APP_KEY থাকলে সেটি বদলাবেন না। nano-তে Ctrl+O, Enter, Ctrl+X দিয়ে সেভ করে বের হন।

```dotenv
APP_NAME="WhatsApp Gateway"
APP_ENV=production
APP_KEY=
APP_DEBUG=false
APP_URL=http://127.0.0.1:3957
HOST=127.0.0.1
PORT=3957
AUTO_UPDATE=false
```

শুধু প্যানেল ব্যবহার করলে API_KEY যোগ করার প্রয়োজন নেই। সার্ভারের 3957 পোর্ট ইন্টারনেটে খুলবেন না। এই গাইডে প্যানেল SSH টানেল দিয়ে ব্যবহার করা হবে।

### ৪. সার্ভিস চালু করা

SSH বন্ধ হলেও অ্যাপ চালু রাখতে Ubuntu-র systemd ব্যবহার করুন। নিচের ফাইলটি সার্ভিসের কনফিগারেশন।

```bash
sudo nano /etc/systemd/system/whatsapp-gateway.service
```

নিচের অংশটি পেস্ট করুন। `command -v node` যদি `/usr/bin/node` দেখায়, ExecStart-এ সেই পথটি লিখুন। ব্যবহারকারী-নির্দিষ্ট nvm পাথের বদলে সবার জন্য ইনস্টল করা Node.js ব্যবহার করুন।

```ini
[Unit]
Description=WhatsApp Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=whatsapp-gateway
Group=whatsapp-gateway
WorkingDirectory=/opt/whatsapp-gateway/engine
ExecStart=/usr/local/bin/node src/index.js
Environment=NODE_ENV=production
Restart=on-failure
RestartSec=5
UMask=0077
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

সেভ করে চালান।

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now whatsapp-gateway
sudo systemctl status whatsapp-gateway --no-pager
curl -fsS http://127.0.0.1:3957/api/health
```

`"ok":true` মানে গেটওয়ে চলছে। WhatsApp লিংক করার আগে `disconnected` দেখানো স্বাভাবিক। একই ডেটাবেসে একসঙ্গে দ্বিতীয়বার Node চালাবেন না।

### ৫. প্রথম লগইন ও WhatsApp সংযোগ

নিজের কম্পিউটারে নতুন Terminal খুলে [SSH local forwarding](https://man.openbsd.org/ssh.1#L) চালু করুন।

```powershell
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:13957:127.0.0.1:3957 admin@SERVER_IP
```

এই টার্মিনাল খোলা রাখুন। কম্পিউটারের ব্রাউজারে [WhatsApp Gateway খুলুন](http://127.0.0.1:13957)। কম্পিউটারে আগে থেকেই স্থানীয় কপি চালু থাকলে সার্ভারের প্যানেলের জন্য আলাদা ব্রাউজার প্রোফাইল ব্যবহার করুন।

1. প্রথমে Master account তৈরি করুন। প্রথম সেটআপ কেবল localhost বা SSH টানেল দিয়ে করা যায়।
2. Authenticator দিয়ে 2FA সেট করুন। রিকভারি কোড নিরাপদে রাখুন।
3. **Connection** মেনুতে গিয়ে WhatsApp-এর Linked devices দিয়ে QR স্ক্যান করুন অথবা Phone number বেছে নিন।
4. **Connected** দেখালে সংযোগ সম্পন্ন। টানেল বন্ধ করতে Ctrl+C চাপুন। সার্ভিস চালু থাকবে। পরেরবার প্যানেল খুলতে শুধু টানেলের কমান্ডটি আবার চালান।

### ঐচ্ছিকভাবে LAN থেকে সরাসরি অ্যাক্সেস

Master account তৈরির পরে সার্ভারের নিজস্ব IP যদি `10.77.252.122` হয় এবং পোর্ট `3456` খালি থাকে, তাহলে `/opt/whatsapp-gateway/.env` ফাইলে শুধু এই তিনটি মান পরিবর্তন করুন।

```dotenv
HOST=10.77.252.122
PORT=3456
APP_URL=http://10.77.252.122:3456
```

`sudo systemctl restart whatsapp-gateway` চালিয়ে [LAN প্যানেল](http://10.77.252.122:3456) খুলুন। ফায়ারওয়ালে কেবল অনুমোদিত ডিভাইসের জন্য পোর্টটি খুলুন। সরাসরি HTTP সংযোগে লগইন তথ্য এনক্রিপ্টেড থাকে না। নিরাপদ অ্যাক্সেসের জন্য HTTPS ব্যবহার করুন অথবা আগের localhost সেটিংস ও SSH টানেল রাখুন।

### ৬. চালু, বন্ধ ও লগ

Ubuntu টার্মিনালে প্রয়োজন অনুযায়ী একটি কমান্ড চালান।

| কাজ | কমান্ড |
|---|---|
| চালু | `sudo systemctl start whatsapp-gateway` |
| বন্ধ | `sudo systemctl stop whatsapp-gateway` |
| কনফিগ পরিবর্তনের পর রিস্টার্ট | `sudo systemctl restart whatsapp-gateway` |
| অবস্থা | `sudo systemctl status whatsapp-gateway --no-pager` |
| সাম্প্রতিক লগ | `sudo journalctl -u whatsapp-gateway -n 80 --no-pager` |

**ব্যাকআপ** নিতে আগে সার্ভিস বন্ধ করুন। `.env`, `engine/data/`, `engine/auth_info/` ও থাকলে `engine/logs/` সুরক্ষিত স্থানে কপি করে সার্ভিস চালু করুন। এগুলোতে পাসওয়ার্ড-সম্পর্কিত তথ্য, চ্যাট ও WhatsApp সেশনের তথ্য থাকতে পারে।

### সোর্স থেকে প্যানেল পরিবর্তন করতে চাইলে

এই অংশ শুধু সম্পূর্ণ সোর্স ফোল্ডারের জন্য। Laravel 12, PHP 8.2+, Composer ও npm দিয়ে নতুন করে বিল্ড করতে `WhatsApp_Gateway` ফোল্ডারে চালান। একেবারে নতুন ইনস্টলে `APP_KEY` খালি থাকলে `composer install`-এর পরে একবার `php artisan key:generate` চালান।

```bash
cp -n .env.example .env
cd web
composer install
npm ci
npm run build
```

বিল্ড শেষে `engine/public/` আপডেট হয়। নতুন ফাইলগুলো সার্ভারের একই ডিরেক্টরিতে কপি করে সার্ভিস রিস্টার্ট করুন। `php artisan serve` চালাতে হবে না।

### Windows-এ ম্যানুয়ালি চালানো

`WhatsApp_Gateway` ফোল্ডারে PowerShell খুলে চালান। নতুন কপিতে প্রথমবার `engine` ফোল্ডারে `npm ci` চালিয়ে নিন। পুরোনো .env ও ডেটা রেখে দিন।

```powershell
if (!(Test-Path .env)) { Copy-Item .env.example .env }
cd engine
npm start
```

[স্থানীয় প্যানেল](http://127.0.0.1:3957) খুলুন। বন্ধ করতে Ctrl+C চাপুন।
