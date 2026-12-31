# OneSky Studio

Double-click **start.cmd** on Windows to render the UI and open http://127.0.0.1:3957. Leave the console open while using Studio. If Studio is running, the launcher reopens it. Use Ctrl+C in the server console to stop it.

On first use create a master account, set up an authenticator and save your recovery codes privately. Then open Connection to pair WhatsApp. The original gateway on port 3847 has independent accounts and sessions.

## Project structure

- Laravel 12 renders the Blade templates in web/resources/views with the studio:render Artisan command. Tailwind CSS 4 compiles web/resources/css/app.css. Generated HTML lives in engine/public.
- Node.js serves the pages, API, authentication, live updates and Baileys. Its SQLite database, credentials and logs stay under engine. Keep data, auth_info, logs and .env private.
- Run all engine commands from the engine directory. Do not point both applications at the same session or database.
- Rebuild after editing styles or templates with npm run build inside web. Restart the Node process to clear its template cache. No PHP web server is needed.

## Installing on another machine

Install Node.js 22.13 or later, PHP 8.2 or later with SQLite, and Composer. From this directory in PowerShell run

```powershell
Set-Location web
composer install
if (!(Test-Path .env)) { Copy-Item .env.example .env }
php artisan key:generate
npm ci
npm run build
Set-Location ../engine
if (!(Test-Path .env)) { Copy-Item .env.example .env }
npm ci
Set-Location ..
.\start.cmd
```

Inside engine run npm run test:e2e with Microsoft Edge installed. These browser tests use temporary mock accounts and simulated WhatsApp connections. The dashboard preview uses mock data.