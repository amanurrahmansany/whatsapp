# Self-Hosted WhatsApp Gateway (Free, Docker-Free)

আপনার নিজের পিসিতে **Docker ছাড়াই** সম্পূর্ণ ফ্রি ও ওপেন-সোর্স **Node.js + Baileys** দিয়ে তৈরি Self-Hosted WhatsApp HTTP REST API গেটওয়ে।  
ওয়ানস্কাই (OneSky) কাস্টমারদের **ইন্টারনেট বিল রিমাইন্ডার**, **নেটওয়ার্ক ডাউন/মেইনটেন্যান্স নোটিশ**, বা আপনার **Local AI / Python / ISP সফটওয়্যার** থেকে সরাসরি মেসেজ পাঠানোর জন্য তৈরি।

---

## প্রধান ফিচারসমূহ
- **১০০% ফ্রি ও Docker-Free**: সরাসরি Node.js-এ চলে, কোনো প্রতি-মেসেজ চার্জ বা Docker Desktop লাগে না।
- **একবার QR স্ক্যান**: `auth_info/` ফোল্ডারে সেশন সেভ থাকে, পিসি/সার্ভার রিস্টার্ট করলেও আবার স্ক্যান করতে হয় না।
- **বিল্ট-ইন ওয়েব ড্যাশবোর্ড (`http://127.0.0.1:3847`)**: ব্রাউজারে লাইভ QR কোড স্ক্যান, কানেকশন স্ট্যাটাস, কিউ পরিসংখ্যান ও টেস্ট মেসেজ পাঠানো যায়।
- **বাংলাদেশি নাম্বার অটো-নরমালাইজেশন**: `01712345678`, `+8801712345678`, `8801712345678` — সব ফরম্যাট অটোমেটিক WhatsApp JID (`8801712345678@s.whatsapp.net`) এ রূপান্তরিত হয়।
- **Anti-Ban কিউ প্রটেকশন**: প্রতিটি মেসেজের মাঝে র‍্যান্ডম বিরতি (`3.5–7.5` সেকেন্ড) ও দৈনিক মেসেজ লিমিট (`DAILY_LIMIT=500`) থাকে, যাতে নাম্বার ব্লক হওয়ার ঝুঁকি কমে।
- **প্রত্যেকের নিজের WhatsApp**: প্রতিটি Admin নিজের নম্বর লিংক করে। চ্যাট, কিউ, শিডিউল ও নোট সবার আলাদা।
- **Master panel**: Master সব Admin-এর ব্রডকাস্ট ও শিডিউল দেখতে, এডিট, pause, এখনই পাঠাতে ও delete করতে পারে। কারও চ্যাট দেখা যায় না।
- **লগইন ও 2FA**: প্রতিটি ইউজারের আলাদা পাসওয়ার্ড ও Google Authenticator কোড। রোল তিনটি: Master, Admin ও Operator।
- **Audit log**: কে, কখন, কোন IP থেকে কী করেছে তার রেকর্ড।
- **Templates**: বারবার লাগে এমন মেসেজ (বিল, লাইন ডাউন, অফার) সেভ করে চ্যাট, New message বা Broadcast-এ এক ক্লিকে বসানো যায়। প্রতিটি Admin-এর আলাদা; Operator শুধু দেখতে ও ব্যবহার করতে পারে; Master যেকোনো Admin-এর টেমপ্লেট তৈরি, এডিট ও ডিলিট করতে পারে।
- **Dark ও Light mode**: মেনুর নিচের বাটন দিয়ে বদলানো যায়।
- **Schedule**: চ্যাটে (একজন বা গ্রুপ) ও **New message**-এ ঘড়ির বাটন দিয়ে, আর একাধিক গ্রুপের জন্য **Broadcast** থেকে।
- **Queue**: প্রতিটি ব্রডকাস্ট বা মেসেজের কিউ আলাদা করে দেখা, pause, resume, আগে পাঠানো ও delete করা যায়। Pause রিস্টার্টের পরেও থাকে।
- **Dashboard ও Sent log** (Master ও Admin): কোন ইউজার কতগুলো মেসেজ, কাকে, কী পাঠিয়েছে।
- **Local AI Webhook (ঐচ্ছিক)**: কাস্টমার রিপ্লাই দিলে `.env`-এ `WEBHOOK_URL` সেট করে আপনার Local AI/সার্ভারে পাঠাতে পারবেন।

---

## ১. Windows-এ চালানো

### স্টেপ ১: ইনস্টল (শুধু প্রথমবার)
[Node.js](https://nodejs.org/) 22.13 বা নতুন ভার্সন ইনস্টল করুন। তারপর প্রজেক্ট ফোল্ডারে:

```powershell
npm ci --omit=dev
Copy-Item .env.example .env
```

পোর্ট, API key বা ডিলে বদলাতে `.env` এডিট করুন।

### স্টেপ ২: গেটওয়ে চালু করুন
```powershell
npm run open   # সার্ভার চালু করে অটোমেটিক ব্রাউজার ওপেন করবে
# অথবা শুধু সার্ভার চালু করতে:
npm start
```

### স্টেপ ৩: অ্যাকাউন্ট ও 2FA সেটআপ
1. যে পিসিতে গেটওয়ে চলছে সেখানকার ব্রাউজারে `http://127.0.0.1:3847` খুলুন। প্রথমবার **Create master account** আসবে। এই অ্যাকাউন্টটিই Master।
2. ইউজারনেম ও কমপক্ষে ১০ অক্ষরের পাসওয়ার্ড দিন।
3. ফোনের **Google Authenticator** দিয়ে QR স্ক্যান করে ৬-সংখ্যার কোড দিন।
4. ৮টি recovery code একবারই দেখাবে। নিরাপদ জায়গায় রাখুন।

অন্যদের জন্য Master **Users** থেকে অ্যাকাউন্ট খোলে। প্রথম লগইনে তারা নিজেদের 2FA QR পাবে। এরপর Admin **Connection** পেজে নিজের WhatsApp-এর QR স্ক্যান করবে।

| | Master | Admin | Operator |
| --- | --- | --- | --- |
| সংখ্যা | একজন | যত খুশি | যত খুশি, প্রত্যেকে একজন Admin-এর |
| WhatsApp | নিজের | নিজের | তার Admin-এর (লিংক বা আনলিংক করতে পারে না) |
| চ্যাট, ব্রডকাস্ট, শিডিউল, কিউ | নিজের | নিজের | তার Admin-এর |
| Templates | সবার, এডিটসহ | নিজের, এডিটসহ | তার Admin-এর, শুধু ব্যবহার |
| Master panel (সবার ব্রডকাস্ট ও শিডিউল) | হ্যাঁ | না | না |
| Dashboard ও Sent log | সবার ব্রডকাস্ট, শিডিউল, বাল্ক ও API মেসেজ | নিজের ও নিজের Operator-দের | না |
| ইউজার তৈরি | সবার | Master অনুমতি দিলে শুধু নিজের Operator | না |
| Audit log, পাঠানোর লিমিট | হ্যাঁ | না | না |

Operator চ্যাট, ব্রডকাস্ট বা শিডিউলে যা-ই লিখুক, মেসেজের শেষে নতুন লাইনে `--BR_<username>` নিজে থেকে যোগ হয়। Forward করা মেসেজ ও ভয়েস মেসেজে যোগ হয় না।

কোনো Admin-কে নিজের Operator যোগ করতে দিতে চাইলে Master **Users** পেজে তার **Can add operators** চালু করবে (শুরুতে বন্ধ থাকে)। তখন সেই Admin শুধু নিজের Operator যোগ করতে, মুছতে ও তাদের পাসওয়ার্ড রিসেট করতে পারে। বন্ধ করলে আগের Operator-রা থেকে যায়, কিন্তু Admin আর তাদের বদলাতে পারে না।

চ্যাট এবং **New message** থেকে পাঠানো মেসেজ Master-এর প্যানেল বা Sent log-এ আসে না। তবে সার্ভারের ফাইলে (`data/`, `logs/`) এগুলো থাকে। নিজের পাসওয়ার্ড সবাই **Users** থেকে বদলাতে পারে।

পুরোনো ভার্সন থেকে আপডেট করলে সবচেয়ে আগে খোলা সক্রিয় Admin নিজে থেকে Master হয়। পুরোনো Operator-দের **Users → Change role** থেকে একজন Admin দিন, না দিলে তারা কাজ করতে পারবে না।

- **কেউ পাসওয়ার্ড ভুলে গেলে:** Master **Users → Reset password** দিয়ে নতুন পাসওয়ার্ড সেট করবে। তখন সেই ইউজার সব জায়গা থেকে লগআউট হয়ে যায়; তার 2FA ও ডেটা আগের মতোই থাকে।
- **ফোন হারালে:** recovery code দিয়ে লগইন করুন, অথবা Master **Users → Reset 2FA** চাপলে পরের লগইনে নতুন QR আসবে।
- **কেউই ঢুকতে না পারলে:** গেটওয়ের পিসিতে `npm run reset-user -- <username>` চালান।
- **কোড না মিললে:** গেটওয়ের পিসি ও ফোনের সময় ঠিক আছে কিনা দেখুন।

### স্টেপ ৪: হোয়াটসঅ্যাপ লিংক (QR স্ক্যান)
1. ব্রাউজারে খুলুন: `http://127.0.0.1:3847`।
2. ফোনে **WhatsApp -> Settings / Menu -> Linked Devices -> Link a Device** দিয়ে QR কোডটি স্ক্যান করুন।
3. স্ট্যাটাস **CONNECTED** হলেই API ব্যবহারের জন্য প্রস্তুত!

---

## ২. Ubuntu-তে চালানো (Desktop বা Server / VPS)

`.ps1` ফাইলগুলো শুধু Windows-এর জন্য। Ubuntu-তে নিচের কমান্ডগুলো ব্যবহার করুন।

### ধাপ ১: Node.js 22.13 বা নতুন ভার্সন ইনস্টল
Ubuntu-র ডিফল্ট `apt` প্যাকেজে Node.js পুরোনো হতে পারে, তাই NodeSource থেকে Node.js 22 নিন:

```bash
sudo apt update
sudo apt install -y curl git
curl -fsSL https://deb.nodesource.com/setup_22.x -o nodesource_setup.sh
sudo bash nodesource_setup.sh
sudo apt install -y nodejs
node -v   # v22.13 বা তার বেশি দেখাতে হবে
```

### ধাপ ২: প্রজেক্ট ডাউনলোড ও সেটআপ
```bash
cd ~
git clone https://github.com/amanurrahmansany/whatsapp.git whatsapp-gateway
cd whatsapp-gateway
npm ci --omit=dev
cp .env.example .env
nano .env   # পোর্ট, API_KEY বা ডিলে বদলাতে চাইলে
```

শিডিউল ও দৈনিক লিমিট সার্ভারের লোকাল সময় অনুযায়ী চলে। VPS-এ সাধারণত UTC থাকে, তাই বাংলাদেশ সময় সেট করুন:

```bash
sudo timedatectl set-timezone Asia/Dhaka
```

### ধাপ ৩: চালু করে QR স্ক্যান
```bash
npm start
```

- QR কোড ড্যাশবোর্ডের **Connection** পেজে দেখাবে (VPS হলে আগে ধাপ ৪-এর SSH টানেল দিন)। ফোনে **WhatsApp -> Linked Devices -> Link a Device** দিয়ে স্ক্যান করুন।
- Ubuntu Desktop হলে ব্রাউজারে `http://127.0.0.1:3847` খুলুন (`npm run open` দিলে নিজেই খুলবে)।
- বন্ধ করতে `Ctrl+C` চাপুন।

### ধাপ ৪: VPS-এর ড্যাশবোর্ড নিজের পিসি থেকে দেখা
পোর্ট ইন্টারনেটে খুলবেন না। নিজের পিসি থেকে SSH টানেল দিন (`user` ও `SERVER_IP` বদলে নিন):

```bash
ssh -L 3847:127.0.0.1:3847 user@SERVER_IP
```

এই টার্মিনাল খোলা রেখে নিজের পিসির ব্রাউজারে `http://127.0.0.1:3847` খুলুন। পিসিতেও গেটওয়ে চালু থাকলে আগে সেটি বন্ধ করুন।

### ধাপ ৫: সবসময় চালু রাখা (systemd)
আগে `Ctrl+C` দিয়ে `npm start` বন্ধ করুন, তারপর প্রজেক্ট ফোল্ডারের ভেতর থেকে এই কমান্ড চালান:

```bash
sudo tee /etc/systemd/system/whatsapp-gateway.service > /dev/null <<UNIT
[Unit]
Description=WhatsApp Gateway
After=network-online.target
Wants=network-online.target

[Service]
User=$USER
WorkingDirectory=$PWD
ExecStart=$(command -v node) src/index.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT

sudo systemctl daemon-reload
sudo systemctl enable --now whatsapp-gateway
```

সার্ভার রিস্টার্ট হলেও গেটওয়ে নিজে চালু হবে।

| কাজ | কমান্ড |
| --- | --- |
| স্ট্যাটাস দেখা | `sudo systemctl status whatsapp-gateway` |
| লাইভ লগ দেখা | `journalctl -u whatsapp-gateway -f` |
| রিস্টার্ট | `sudo systemctl restart whatsapp-gateway` |
| বন্ধ করা | `sudo systemctl stop whatsapp-gateway` |

### আপডেট করা
নতুন ভার্সন GitHub-এ push করার পর Ubuntu-তে:

```bash
cd ~/whatsapp-gateway
git pull --ff-only
npm ci --omit=dev
sudo systemctl restart whatsapp-gateway
```

### ডাটাবেস
`data/gateway.db`-এ সব ইউজার (Master, Admin, Operator), Sent log ও Audit log থাকে। পুরোনো ভার্সনের `data/users.json`, `logs/sent-messages.jsonl` ও `logs/audit.jsonl` প্রথমবার চালুর সময় নিজে থেকে ডাটাবেসে চলে আসে, এরপর এগুলো আর পড়া হয় না। `users.json`-এ পুরোনো পাসওয়ার্ডের হ্যাশ ও 2FA তথ্য থাকে, তাই সব ঠিক থাকলে মুছে ফেলুন।

ব্যাকআপ নিতে গেটওয়ে বন্ধ করে `data/` ও `auth_info/` ফোল্ডার কপি করুন।

চ্যাট `data/chat-history.db` ফাইলে (SQLite) থাকে, প্রতি চ্যাটে শেষ ৩০০টি মেসেজ। পুরোনো ভার্সনের `chat-history.json` প্রথমবার চালুর সময় নিজে থেকে ডাটাবেসে চলে আসে। JSON ফাইলটি ব্যাকআপ হিসেবে থেকে যায়; সব ঠিক থাকলে মুছে ফেলতে পারেন। WhatsApp আনলিংক করলে দুটোই মুছে যায়।

### জরুরি সতর্কতা
- `auth_info/` ফোল্ডারে Master-এর এবং `data/accounts/`-এ Admin-দের WhatsApp লগইন ও চ্যাট থাকে। এটি কাউকে দেবেন না বা Git-এ তুলবেন না।
- একই `auth_info/` দিয়ে একসাথে দুই জায়গায় গেটওয়ে চালাবেন না, এতে সেশন conflict হয়।
- Admin-কে Disable করলে তার WhatsApp, কিউ ও শিডিউল থেমে যায়। Delete করলে WhatsApp আনলিংক হয় ও তার সব ডেটা মুছে যায়; তার Operator-দের নতুন Admin দিতে হয়।
- API key দিয়ে পাঠানো মেসেজ Master-এর নম্বর থেকে যায়। `WEBHOOK_URL`-এও শুধু সেই নম্বরের মেসেজ যায়।
- `HOST=0.0.0.0` দিলে পাসওয়ার্ড HTTP-তে খোলা অবস্থায় যায়। এর বদলে SSH টানেল বা HTTPS ব্যবহার করুন।
- `data/gateway.db`-এ লগইন ও 2FA তথ্য, Audit log এবং কে কাকে কী পাঠিয়েছে (মেসেজের লেখাসহ) থাকে। এটিও শেয়ার করবেন না।
- Python উদাহরণগুলো Ubuntu-তে `python` এর বদলে `python3` দিয়ে চালান।

---

## ৩. Python / Local AI থেকে ব্যবহার (OneSky Bill Reminder সহ)

কোনো অতিরিক্ত Python প্যাকেজ ছাড়াই বিল্ট-ইন ক্লায়েন্ট ও CSV বিল রিমাইন্ডার স্ক্রিপ্ট দেওয়া আছে:

```powershell
# প্রথমে প্রিভিউ (Dry Run — কোনো মেসেজ পাঠাবে না):
python examples/send_bill_reminders.py --csv examples/customers.sample.csv --dry-run

# গেটওয়ে CONNECTED থাকা অবস্থায় আসল মেসেজ পাঠাতে:
python examples/send_bill_reminders.py --csv examples/customers.sample.csv --send

# সিলেক্টেড WhatsApp গ্রুপে মেসেজ পাঠাতে:
python examples/send_group_message.py --list
python examples/send_group_message.py --match "OneSky" --message "আজ রাত ২টায় রক্ষণাবেক্ষণের কাজ চলবে।"
```

আপনার নিজের Python বা Local AI কোডে ব্যবহারের উদাহরণ:

```python
from examples.onesky_client import OneSkyWhatsAppClient

wa = OneSkyWhatsAppClient("http://127.0.0.1:3847", api_key="<your-key>")
wa.send_message("01712345678", "প্রিয় গ্রাহক, আপনার OneSky বিল পরিশোধিত হয়েছে। ধন্যবাদ!")
wa.send_media("01712345678", file_path="invoice.pdf", caption="আপনার এই মাসের বিল")
groups = wa.list_groups()["groups"]
wa.send_to_groups([groups[0]["id"]], "গ্রুপ নোটিশ: নেটওয়ার্ক আপডেট সম্পন্ন হয়েছে।", file_path="notice.png")
```

---

## ৪. REST API রেফারেন্স

| Method & Path | কাজ |
| --- | --- |
| `GET /` | ওয়েব ড্যাশবোর্ড (QR স্ক্যান, **Selected Groups**, ইমেজ/ভিডিও/ডকুমেন্ট সেন্ডার, ইনবক্স ও ডেলিভারি লগ) |
| `GET /api/health` | লাইভ হেলথ চেক |
| `GET /api/status` | কানেকশন, লিংকড নাম্বার ও কিউ স্ট্যাটাস |
| `GET /api/qr` | QR স্ট্রিং ও Base64 DataURL |
| `GET /api/qr.png` | QR PNG ইমেজ |
| `GET /api/groups` | আপনার WhatsApp অ্যাকাউন্টের সব গ্রুপের তালিকা |
| `GET /api/groups/:id/invite` | গ্রুপের ইনভাইট লিংক পাওয়া |
| `GET /api/inbox` | সাম্প্রতিক ইনকামিং মেসেজ তালিকা |
| `GET/POST/PUT/DELETE /api/group-notes` | গ্রুপগুলোর নোট/ক্যাটাগরি তৈরি, এডিট ও ডিলিট (অটো-সিলেক্টের জন্য) |
| `GET /api/settings` / `POST /api/settings` | কত সেকেন্ড পর পর মেসেজ যাবে (`minDelaySeconds`, `maxDelaySeconds`) ও দৈনিক লিমিট দেখা ও পরিবর্তন করা |
| `POST /api/send` | টেক্সট বা মিডিয়া (`image`/`video`/`document`/`audio`) কিউ বা তাৎক্ষণিক পাঠানো |
| `POST /api/send-bulk` | একসাথে একাধিক মেসেজ (ও ঐচ্ছিক শেয়ার্ড মিডিয়া) কিউ করা |
| `POST /api/send-groups` | সিলেক্টেড একাধিক গ্রুপে টেক্সট বা মিডিয়া পাঠানো |
| `POST /api/groups/add-members` / `/start` / `/status` / `/stop` / `/settings` | অ্যান্টি-ব্যান বিরতিতে (একে একে) সিলেক্টেড গ্রুপে মেম্বার অ্যাড, দৈনিক লিমিট ও লাইভ প্রোগ্রেস নিয়ন্ত্রণ |
| `GET /api/schedules` / `POST /api/schedules` | ভবিষ্যতের নির্দিষ্ট সময়ের জন্য গ্রুপ বা সিঙ্গেল মেসেজ শিডিউল দেখা ও তৈরি করা |
| `PUT /api/schedules/:id` | অপেক্ষমাণ শিডিউলের মেসেজ, সময় বা রিপিট পরিবর্তন (`message`, `scheduledAt`, `repeat`) |
| `POST /api/schedules/:id/run` / `DELETE /api/schedules/:id` | শিডিউল করা মেসেজ এখনই পাঠানো বা মুছে ফেলা |
| `GET /api/jobs` / `GET /api/jobs/:id` | পাঠানো বা অপেক্ষমাণ মেসেজের স্ট্যাটাস দেখা |
| `POST /api/check-number` | নাম্বারে WhatsApp আছে কিনা যাচাই (`{ "phone": "017..." }`) |
| `GET /api/master/accounts` | সব Admin-এর ব্রডকাস্ট কিউ ও শিডিউল (শুধু Master, ব্রাউজার লগইন দিয়ে) |
| `POST /api/logout` | WhatsApp আনলিংক করে নতুন QR তৈরি; চ্যাট, অপেক্ষমাণ মেসেজ ও সেভ করা গ্রুপ নোট মুছে যায় (শিডিউল ও Sent log থাকে) |

> লগইন ছাড়া `/api/*` বন্ধ। Python বা অন্য সফটওয়্যার থেকে ব্যবহার করতে `.env`-এ `API_KEY` সেট করে গেটওয়ে রিস্টার্ট করুন, তারপর রিকোয়েস্টে `x-api-key: <your-key>` অথবা `Authorization: Bearer <your-key>` হেডার দিন। উদাহরণ স্ক্রিপ্টগুলো কী পড়ে `WA_API_KEY` environment variable থেকে (`$env:WA_API_KEY = "<your-key>"`)। API key দিয়ে Users, Audit log বা Master panel দেখা যায় না।

### PowerShell `curl` / `Invoke-RestMethod` উদাহরণ:
```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3847/api/send" `
  -Headers @{ "x-api-key" = "<your-key>" } -ContentType "application/json" `
  -Body '{"phone":"01712345678","message":"OneSky ইন্টারনেট: আজ রাত ২টায় রক্ষণাবেক্ষণের কাজ চলবে।"}'
```

---

## ৫. হোয়াটসঅ্যাপ নাম্বার ব্যান এড়ানোর সতর্কতা
1. **শুধু পরিচিত কাস্টমারদের মেসেজ দিন**: আপনার OneSky ISP-র রেজিস্টার্ড গ্রাহকদের বিল রিমাইন্ডার বা সার্ভিস নোটিশ পাঠান। অপরিচিত নাম্বারে মার্কেটিং স্প্যাম করবেন না।
2. **নতুন সিম দিয়ে শুরুতেই বড় বাল্ক পাঠাবেন না**: নতুন নাম্বার হলে প্রথম কয়েক দিন অল্প মেসেজ (`20–50`/দিন) পাঠিয়ে নাম্বারটি ওয়ার্ম-আপ করুন।
3. **ডিলে কমিয়ে দিবেন না**: `.env`-এ `MIN_DELAY_MS=3500` ও `MAX_DELAY_MS=7500` বজায় রাখা নিরাপদ।
4. **লগ চেক করুন**: সব মেসেজের ডেলিভারি ও এরর রেকর্ড `logs/messages.jsonl` ফাইলে সেভ থাকে।

---

## ৬. অটোমেটেড টেস্ট চালানো
```powershell
npm test
```
