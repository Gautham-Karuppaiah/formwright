'use strict';
// Real-clock settle checks: idle page, page timer, slow reply, a reply that never comes, long timer.
// Prints one JSON line per case.
const path = require('path');
const http = require('http');
const { chromium } = require(process.argv[2]);
const visible = require(path.join(__dirname, '../docs/workday/local/fill/visible.js'));

const server = http.createServer((req, res) => {
  if (req.url === '/hang') return;
  if (req.url === '/slow') return setTimeout(() => res.end('ok'), 400);
  res.setHeader('content-type', 'text/html');
  res.end('<input id=a value=old>');
});

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const network = visible.trackRequests(page);
  await page.goto(base + '/');
  await visible.trackTimers(page);
  const time = async (name, setup) => {
    await page.evaluate(setup);
    const began = Date.now();
    const settle = await visible.settle(page, network, { timeout: 20000 });
    const value = await page.evaluate(() => document.getElementById('a').value);
    console.log(JSON.stringify({ name, ms: Date.now() - began, settled: settle.settled, value, stale: network().stale }));
  };
  await time('idle', () => {});
  await time('timer', () => { setTimeout(() => { document.getElementById('a').value = 'timer'; }, 300); });
  await time('slow-request', () => { fetch('/slow').then(() => { document.getElementById('a').value = 'reply'; }); });
  await time('hung-request', () => { fetch('/hang').catch(() => {}); });
  await time('after-hung', () => { setTimeout(() => { document.getElementById('a').value = 'later'; }, 100); });
  await time('long-timer', () => { setTimeout(() => {}, 30000); });
  await page.evaluate(() => {
    const grid = document.createElement('div');
    grid.setAttribute('role', 'grid');
    grid.style.cssText = 'height:100px;overflow:auto;scroll-behavior:smooth';
    grid.innerHTML = '<div role="rowgroup" style="height:1200px">old</div>';
    document.body.append(grid);
    const rows = grid.firstElementChild;
    let last;
    grid.addEventListener('scroll', () => {
      rows.style.pointerEvents = 'none';
      cancelAnimationFrame(last);
      let start = performance.now();
      const end = now => {
        if (now - start < 150) last = requestAnimationFrame(end);
        else { rows.textContent = 'new'; rows.style.pointerEvents = ''; }
      };
      last = requestAnimationFrame(end);
    });
    grid.scrollTo({top: 800, behavior: 'smooth'});
  });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const scroll = await visible.settle(page, network, {timeout: 5000});
  console.log(JSON.stringify({name:'smooth-scroll', settled:scroll.settled,
    value:await page.locator('[role=rowgroup]').textContent()}));
  await browser.close();
  server.close();
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
