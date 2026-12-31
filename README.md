# OneSky Self-Hosted WhatsApp Gateway (Free, Docker-Free)

আপনার নিজের পিসিতে **Docker ছাড়াই** সম্পূর্ণ ফ্রি ও ওপেন-সোর্স **Node.js + Baileys** দিয়ে তৈরি Self-Hosted WhatsApp HTTP REST API গেটওয়ে।  
ওয়ানস্কাই (OneSky) কাস্টমারদের **ইন্টারনেট বিল রিমাইন্ডার**, **নেটওয়ার্ক ডাউন/মেইনটেন্যান্স নোটিশ**, বা আপনার **Local AI / Python / ISP সফটওয়্যার** থেকে সরাসরি মেসেজ পাঠানোর জন্য তৈরি।

---

## প্রধান ফিচারসমূহ
- **১০০% ফ্রি ও Docker-Free**: সরাসরি Node.js-এ চলে, কোনো প্রতি-মেসেজ চার্জ বা Docker Desktop লাগে না।
- **একবার QR স্ক্যান**: `auth_info/` ফোল্ডারে সেশন সেভ থাকে, পিসি/সার্ভার রিস্টার্ট করলেও আবার স্ক্যান করতে হয় না।
- **বিল্ট-ইন ওয়েব ড্যাশবোর্ড (`http://127.0.0.1:3847`)**: ব্রাউজারে লাইভ QR কোড স্ক্যান, কানেকশন স্ট্যাটাস, কিউ পরিসংখ্যান ও টেস্ট মেসেজ পাঠানো যায়।
- **বাংলাদেশি নাম্বার অটো-নরমালাইজেশন**: `01712345678`, `+8801712345678`, `8801712345678` — সব ফরম্যাট অটোমেটিক WhatsApp JID (`8801712345678@s.whatsapp.net`) এ রূপান্তরিত হয়।
- **Anti-Ban কিউ প্রটেকশন**: প্রতিটি মেসেজের মাঝে র‍্যান্ডম বিরতি (`3.5–7.5` সেকেন্ড) ও দৈনিক মেসেজ লিমিট (`DAILY_LIMIT=500`) থাকে, যাতে নাম্বার ব্লক হওয়ার ঝুঁকি কমে।
- **Local AI Webhook (ঐচ্ছিক)**: কাস্টমার রিপ্লাই দিলে `.env`-এ `WEBHOOK_URL` সেট করে আপনার Local AI/সার্ভারে পাঠাতে পারবেন।

---

## ১. সবচেয়ে সহজ উপায় (One-Click Launch — Recommended)

### নতুন পিসিতে এক ক্লিকে সেটআপ করতে:
1. `OneSky-WhatsApp-Gateway-Setup.zip` ফাইলটি নতুন পিসিতে নিয়ে **Extract All** করুন।
2. এক্সট্র্যাক্ট করা ফোল্ডারের ভেতরে **`Setup-OneSky-WhatsApp.bat`**-এ **ডাবল-ক্লিক** করুন:
   - Node.js 20+ না থাকলে `winget` দিয়ে অটো-ইনস্টল করার চেষ্টা করবে।
   - `.env` কনফিগারেশন তৈরি করবে ও `npm` প্যাকেজ ইনস্টল করবে।
   - ডেস্কটপে **OneSky WhatsApp Gateway** শর্টকাট তৈরি করে অটোমেটিক গেটওয়ে ও ব্রাউজার ওপেন করবে।

### যে পিসিতে সেটআপ করা আছে সেখানে চালাতে:
কোনো কমান্ড টাইপ না করেই ফোল্ডার থেকে সরাসরি **`Start-OneSky-WhatsApp.bat`** ফাইলটিতে **ডাবল-ক্লিক** করুন:
- গেটওয়ে অটোমেটিক চালু হবে এবং ব্রাউজারে `http://127.0.0.1:3847` (QR ও স্ট্যাটাস ড্যাশবোর্ড) নিজেই ওপেন হবে।
- গেটওয়ে আগে থেকেই চালু থাকলে ডাবল-ক্লিক করলে ডুপ্লিকেট সার্ভার না চালিয়ে সরাসরি ড্যাশবোর্ড পেজটি খুলে দেবে।
- ডেস্কটপে শর্টকাট বানাতে চাইলে **`Create-Desktop-Shortcut.bat`** ফাইলটিতে একবার ডাবল-ক্লিক করুন — ডেস্কটপে **OneSky WhatsApp Gateway** আইকন তৈরি হয়ে যাবে।

### বিকল্প: টার্মিনাল থেকে চালু করা
### স্টেপ ১: কনফিগারেশন তৈরি (ঐচ্ছিক)
ডিফল্ট কনফিগারেশনেই সার্ভার চলবে। তবে পোর্ট, API Key বা ডিলে পরিবর্তন করতে চাইলে `.env.example` কপি করে `.env` বানান:

```powershell
Copy-Item .env.example .env
```

### স্টেপ ২: গেটওয়ে চালু করুন
```powershell
npm run open   # সার্ভার চালু করে অটোমেটিক ব্রাউজার ওপেন করবে
# অথবা শুধু সার্ভার চালু করতে:
npm start
```

### স্টেপ ৩: হোয়াটসঅ্যাপ লিংক (QR স্ক্যান)
1. ব্রাউজারে খুলুন: `http://127.0.0.1:3847` (অথবা টার্মিনালেও QR দেখাবে)।
2. ফোনে **WhatsApp -> Settings / Menu -> Linked Devices -> Link a Device** দিয়ে QR কোডটি স্ক্যান করুন।
3. স্ট্যাটাস **CONNECTED** হলেই API ব্যবহারের জন্য প্রস্তুত!

---

## ২. Python / Local AI থেকে ব্যবহার (OneSky Bill Reminder সহ)

কোনো অতিরিক্ত Python প্যাকেজ ছাড়াই বিল্ট-ইন ক্লায়েন্ট ও CSV বিল রিমাইন্ডার স্ক্রিপ্ট দেওয়া আছে:

```powershell
# প্রথমে প্রিভিউ (Dry Run — কোনো মেসেজ পাঠাবে না):
python examples/send_bill_reminders.py --csv examples/customers.sample.csv --dry-run

# গেটওয়ে CONNECTED থাকা অবস্থায় আসল মেসেজ পাঠাতে:
python examples/send_bill_reminders.py --csv examples/customers.sample.csv --send

# সিলেক্টেড WhatsApp গ্রুপে মেসেজ পাঠাতে:
python examples/send_group_message.py --list
python examples/send_group_message.py --match "OneSky" --message "আজ রাত ২টায় রক্ষণাবেক্ষণের কাজ চলবে।"
```

আপনার নিজের Python বা Local AI কোডে ব্যবহারের উদাহরণ:

```python
from examples.onesky_client import OneSkyWhatsAppClient

wa = OneSkyWhatsAppClient("http://127.0.0.1:3847")
wa.send_message("01712345678", "প্রিয় গ্রাহক, আপনার OneSky বিল পরিশোধিত হয়েছে। ধন্যবাদ!")
wa.send_media("01712345678", file_path="invoice.pdf", caption="আপনার এই মাসের বিল")
groups = wa.list_groups()["groups"]
wa.send_to_groups([groups[0]["id"]], "গ্রুপ নোটিশ: নেটওয়ার্ক আপডেট সম্পন্ন হয়েছে।", file_path="notice.png")
```

---

## ৩. REST API রেফারেন্স

| Method & Path | কাজ |
| --- | --- |
| `GET /` | ওয়েব ড্যাশবোর্ড (QR স্ক্যান, **Selected Groups**, ইমেজ/ভিডিও/ডকুমেন্ট সেন্ডার, ইনবক্স ও ডেলিভারি লগ) |
| `GET /api/health` | লাইভ হেলথ চেক |
| `GET /api/status` | কানেকশন, লিংকড নাম্বার ও কিউ স্ট্যাটাস |
| `GET /api/qr` | QR স্ট্রিং ও Base64 DataURL |
| `GET /api/qr.png` | QR PNG ইমেজ |
| `GET /api/groups` | আপনার WhatsApp অ্যাকাউন্টের সব গ্রুপের তালিকা |
| `POST /api/groups/add-members` | সিলেক্ট করা গ্রুপে নতুন মেম্বার অ্যাড করা (`{ "groupIds": [...], "phones": ["017..."] }`) |
| `GET /api/groups/:id/invite` | গ্রুপের ইনভাইট লিংক পাওয়া |
| `GET /api/inbox` | সাম্প্রতিক ইনকামিং মেসেজ তালিকা |
| `GET/POST/PUT/DELETE /api/group-notes` | গ্রুপগুলোর নোট/ক্যাটাগরি তৈরি, এডিট ও ডিলিট (অটো-সিলেক্টের জন্য) |
| `GET /api/settings` / `POST /api/settings` | কত সেকেন্ড পর পর মেসেজ যাবে (`minDelaySeconds`, `maxDelaySeconds`) ও দৈনিক লিমিট দেখা ও পরিবর্তন করা |
| `POST /api/send` | টেক্সট বা মিডিয়া (`image`/`video`/`document`/`audio`) কিউ বা তাৎক্ষণিক পাঠানো |
| `POST /api/send-bulk` | একসাথে একাধিক মেসেজ (ও ঐচ্ছিক শেয়ার্ড মিডিয়া) কিউ করা |
| `POST /api/send-groups` | সিলেক্টেড একাধিক গ্রুপে টেক্সট বা মিডিয়া পাঠানো |
| `POST /api/groups/add-members` / `/start` / `/status` / `/stop` / `/settings` | অ্যান্টি-ব্যান বিরতিতে (একে একে) সিলেক্টেড গ্রুপে মেম্বার অ্যাড, দৈনিক লিমিট ও লাইভ প্রোগ্রেস নিয়ন্ত্রণ |
| `GET /api/groups/:id/invite` | গ্রুপের ইনভাইট লিংক আনা |
| `GET /api/schedules` / `POST /api/schedules` | ভবিষ্যতের নির্দিষ্ট সময়ের জন্য গ্রুপ বা সিঙ্গেল মেসেজ শিডিউল দেখা ও তৈরি করা |
| `POST /api/schedules/:id/run` / `DELETE /api/schedules/:id` | শিডিউল করা মেসেজ এখনই পাঠানো বা মুছে ফেলা |
| `GET /api/jobs` / `GET /api/jobs/:id` | পাঠানো বা অপেক্ষমাণ মেসেজের স্ট্যাটাস দেখা |
| `POST /api/check-number` | নাম্বারে WhatsApp আছে কিনা যাচাই (`{ "phone": "017..." }`) |
| `POST /api/logout` | বর্তমান সেশন লগআউট করে নতুন QR তৈরি |

> `.env`-এ `API_KEY` সেট করলে সব `/api/*` রিকোয়েস্টে `x-api-key: <your-key>` অথবা `Authorization: Bearer <your-key>` হেডার পাঠাতে হবে।

### PowerShell `curl` / `Invoke-RestMethod` উদাহরণ:
```powershell
Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:3847/api/send" `
  -ContentType "application/json" `
  -Body '{"phone":"01712345678","message":"OneSky ইন্টারনেট: আজ রাত ২টায় রক্ষণাবেক্ষণের কাজ চলবে।"}'
```

---

## ৪. হোয়াটসঅ্যাপ নাম্বার ব্যান এড়ানোর সতর্কতা
1. **শুধু পরিচিত কাস্টমারদের মেসেজ দিন**: আপনার OneSky ISP-র রেজিস্টার্ড গ্রাহকদের বিল রিমাইন্ডার বা সার্ভিস নোটিশ পাঠান। অপরিচিত নাম্বারে মার্কেটিং স্প্যাম করবেন না।
2. **নতুন সিম দিয়ে শুরুতেই বড় বাল্ক পাঠাবেন না**: নতুন নাম্বার হলে প্রথম কয়েক দিন অল্প মেসেজ (`20–50`/দিন) পাঠিয়ে নাম্বারটি ওয়ার্ম-আপ করুন।
3. **ডিলে কমিয়ে দিবেন না**: `.env`-এ `MIN_DELAY_MS=3500` ও `MAX_DELAY_MS=7500` বজায় রাখা নিরাপদ।
4. **লগ চেক করুন**: সব মেসেজের ডেলিভারি ও এরর রেকর্ড `logs/messages.jsonl` ফাইলে সেভ থাকে।

---

## ৫. অটোমেটেড টেস্ট চালানো
```powershell
npm test
```
