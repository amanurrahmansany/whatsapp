import { chromium } from 'playwright';
import { startE2EServer } from './e2e/mock-server.mjs';
const b=await chromium.launch({channel:'msedge'});
const p=await b.newPage({viewport:{width:1366,height:820},deviceScaleFactor:0.72});
p.setDefaultTimeout(5500);
p.on('pageerror',e=>console.error(e.stack));
const mock=await startE2EServer();
try{
await p.goto('http://127.0.0.1:3957/');
await p.waitForSelector('#username');
await p.evaluate(()=>document.fonts.ready);
await p.screenshot({path:'../setup.png'});
await p.setViewportSize({width:375,height:700});
await p.screenshot({path:'../mobile.png',fullPage:true});
await p.setViewportSize({width:1366,height:820});
await mock.open(p);
await p.locator('[data-tab=dashboard]').click();
await p.waitForSelector('.bar-col');
await p.waitForTimeout(400);
await p.screenshot({path:'../dashboard.png'});
await p.locator('#themeBtn').click();
await p.setViewportSize({width:390,height:820});
await p.waitForTimeout(350);
await p.screenshot({path:'../compact.png'});
}finally{await b.close();await mock.close()}