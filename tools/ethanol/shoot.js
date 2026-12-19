const { chromium } = require('playwright');
const http = require('http');
function post(path, body) { return new Promise((res, rej) => { const d = JSON.stringify(body); const r = http.request({ host: '127.0.0.1', port: 8078, path, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(d) } }, (x) => { x.resume(); x.on('end', res); }); r.on('error', rej); r.end(d); }); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const jobs = JSON.parse(process.argv[2]);
  const b = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  for (const j of jobs) {
    for (const [k, v] of Object.entries(j.settings || {})) await post('/setting', { key: k, value: v });
    if (j.signals) await post('/signals', j.signals);
    await sleep(j.wait || 4000);
    const p = await b.newPage({ viewport: { width: 1920, height: 720 }, deviceScaleFactor: 1 });
    await p.goto('http://localhost:8078/?only=1&backdrop=0&clean=1&car=0');
    await sleep(5000);
    await p.screenshot({ path: j.out });
    await p.close();
    console.log('shot', j.out);
  }
  await b.close();
})().catch((e) => { console.error(e); process.exit(1); });
