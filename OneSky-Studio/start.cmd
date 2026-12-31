@echo off
cd /d "%~dp0web"
php artisan studio:render || (pause & exit /b 1)
cd ..\engine
node src/index.js --open || pause