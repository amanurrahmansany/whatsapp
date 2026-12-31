<!doctype html>
<html lang="en" data-theme="light" style="background:#042825">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign in · {{ $appName }}</title>
  <link rel="preload" href="/assets/manrope.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/assets/styles.css" />
  <link rel="stylesheet" href="/assets/gateway.css?v={{ $version }}" />
  <script src="/assets/login.js?v={{ $version }}" defer></script>
</head>
<body class="auth-page" data-login-mode="__GATEWAY_LOGIN_MODE__">
  
<aside class="showcase relative flex flex-col justify-between">
 <div class="flex items-center gap-3 text-2xl font-extrabold tracking-tight">@include('mark') <span class="brand-lockup">{{ $brandFirst }} <span class="gateway-name">{{ $brandRest }}</span></span></div>
 <div class="hero">
   @include('flight')
   <h2>Every conversation.<br><span>One workspace.</span></h2>
   <p>Manage WhatsApp chats, broadcasts and scheduled messages from a single dashboard.</p>
 </div>
</aside>
<section class="entry flex flex-col items-center justify-center">
<main class="auth-card">
<div class="step-tag flex items-center gap-2 text-xs font-bold uppercase tracking-widest">
<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M12 2 3 6v6q0 6 9 10 9-4 9-10V6Z"/><path d="m8 12 3 3 5-6"/></svg>
<span id="stage">Workspace access</span></div>

    <form id="passwordStep" class="hidden">
      <h1 id="passwordTitle">Sign in</h1><p id="intro">Enter your details to access {{ $appName }}.</p>
      <label for="username">Username</label>
      <input placeholder="Enter your username" id="username" name="username" type="text" autocomplete="username" autocapitalize="none" spellcheck="false" maxlength="32" required />
      <label for="password" id="passwordLabel">Password</label>
      <span class="auth-secret-field">
        <input placeholder="Enter your password" id="password" name="password" type="password" autocomplete="current-password" maxlength="128" required />
        <button type="button" class="auth-eye" data-shows="password" aria-label="Show password" aria-pressed="false">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
        </button>
      </span>
      <div id="confirmField" class="hidden">
        <label for="confirmPassword">Confirm password</label>
        <span class="auth-secret-field">
        <input placeholder="Repeat your password" id="confirmPassword" name="confirmPassword" type="password" autocomplete="new-password" maxlength="128" />
        <button type="button" class="auth-eye" data-shows="confirmPassword" aria-label="Show password" aria-pressed="false">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle></svg>
        </button>
      </span>
      </div>
      <button type="submit" class="primary" id="passwordSubmit">Continue <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 12h16m-7-7 7 7-7 7"/></svg></button>
    </form>

    <form id="codeStep" class="hidden">
      <h1 id="codeTitle">Two-factor authentication</h1>
      <div id="enrollBox" class="hidden">
        <p>Scan this QR code with Google Authenticator.</p>
        <img id="enrollQr" class="auth-qr" width="220" height="220" alt="Authenticator QR code" />
        <p class="auth-secret">Setup key: <span class="mono" id="enrollSecret"></span></p>
      </div>
      <label for="code" id="codeLabel">6-digit code</label>
      <input id="code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="14" required />
      <button type="submit" class="primary">Verify</button>
      <button type="button" class="auth-link" id="recoveryToggle">Use a recovery code</button>
    </form>

    <section id="recoveryStep" class="hidden">
      <h1>Recovery codes</h1>
      <p>Save these codes now. They are shown only once. Each code signs you in once if you lose your phone.</p>
      <pre id="recoveryCodes" class="auth-codes"></pre>
      <button type="button" class="secondary" id="copyCodes">Copy</button>
      <button type="button" class="primary" id="finish">I have saved them</button>
    </section>

    <p id="authError" class="auth-error" role="alert"></p>
  </main>
  <div class="secure flex items-center justify-center gap-2"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/></svg>Protected by two-factor authentication</div></section>
  @include('footer')
</body>
</html>
