'use strict';
// The RAM source through the kit's real diag.js (the built package), against a simulated TASU transport + MHD-like DME.
const assert = require('assert');
const path = require('path');
const PKG = path.resolve(process.argv[2]);
const E = require(path.join(PKG, 'ethanol.js'));
const log = { lines: [], info(s) { this.lines.push(s); }, warn(s) { this.lines.push('WARN ' + s); }, error(s) { this.lines.push('ERROR ' + s); } };
const DME = 0x12;
const mem = { 0xB0007A10: 45, 0xB0007A20: 47 };
const dyn = {};
const sentLog = [];
let onResp = null, pendingFirst = true, proxies = 0;
function frame(ecu, uds) { return { udsResponse: Buffer.from([0, 0, 0, 0, 0, 0, ecu, 0, 0].concat(uds)), errorCode: 'NO_ERROR' }; }
function dme(sid, d) {
    if (sid === 0x22 && d[0] === 0xF1 && d[1] === 0x01) return [0x62, 0xF1, 0x01, 0x01, 0, 0, 0, 0, 5, 0x08, 0, 0, 0x5C, 0x64, 0x14, 0x46, 0x06, 0x0D, 0, 0, 0x8A, 0x51, 0x14, 0x46, 0x13];
    if (sid === 0x23) return [0x7F, 0x23, 0x10];
    if (sid === 0x2C && d[0] === 0x03) { const k = (d[1] << 8) | d[2]; if (!dyn[k]) return [0x7F, 0x2C, 0x31]; delete dyn[k]; return [0x6C, 0x03, d[1], d[2]]; }
    if (sid === 0x2C && d[0] === 0x02) {
        const k = (d[1] << 8) | d[2];
        if (k < 0xF300 || k > 0xF303 || d[3] !== 0x14) return [0x7F, 0x2C, 0x31];
        const parts = [];
        for (let i = 4; i + 5 <= d.length; i += 5) parts.push({ a: ((d[i] << 24) | (d[i + 1] << 16) | (d[i + 2] << 8) | d[i + 3]) >>> 0, n: d[i + 4] });
        dyn[k] = parts; return [0x6C, 0x02, d[1], d[2]];
    }
    if (sid === 0x22) { const k = (d[0] << 8) | d[1]; if (!dyn[k]) return [0x7F, 0x22, 0x31]; return [0x62, d[0], d[1]].concat(dyn[k].map((p) => mem[p.a] === undefined ? 0xFF : mem[p.a])); }
    return [0x7F, sid, 0x11];
}
const signals = {
    proxy: async () => { proxies++; return {}; },
    on: async (p, name, cb) => { assert.strictEqual(name, 'sendTasuResponse'); onResp = cb; },
    onAvailable: async () => {},   // availability never reported: must still work, as the read-only link does
    call: async (p, method, a) => {
        assert.strictEqual(method, 'sendTasuRequest');
        const d = Array.prototype.slice.call(a.udsData);
        sentLog.push({ target: a.targetAddress, sid: a.serviceID, d });
        assert.strictEqual(a.targetAddress, DME);
        setTimeout(() => {
            onResp(frame(0x29, [0x62, d[0] || 0, d[1] || 0, 99, 99]));          // another unit's frame
            onResp(frame(DME, [0x62, 0xF4, 0x0B, 0x65]));                         // another app's DME poll answer
            if (a.serviceID === 0x2C && pendingFirst) { pendingFirst = false; onResp(frame(DME, [0x7F, 0x2C, 0x78])); }
            setTimeout(() => onResp(frame(DME, dme(a.serviceID, d))), 5);
        }, 5);
        return { TasuErrorEnum: 'NO_ERROR' };
    },
};
(async () => {
    // as shared/hud.js _startDme wires it: one Diag, shared by the read-only link (DidReader) and ethanol.js
    const { Diag } = require(path.join(PKG, 'kit/diag.js'));
    const { ReadOnlyDiag } = require(path.join(PKG, 'kit/readonly-diag.js'));
    const { DidReader } = require(path.join(PKG, 'kit/dids.js'));
    const spec = require(path.join(PKG, 'kit/app-spec.json'));
    const base = new Diag(signals, log);
    const link = new ReadOnlyDiag(signals, log, { silentAfter: Infinity, diag: base });
    const rd = new DidReader(link, { ecu: 18 });
    const s = new E.EthanolSource(signals, log, spec.config.dme, { diag: base });
    assert.strictEqual(await s.poll(rd, 500), null); assert.strictEqual(s.note, 'NO LINK');      // before the link is up
    await link.init();
    mem[0xB00060C2] = 13; mem[0xB00060D2] = 12;
    assert.strictEqual(await s.poll(rd, 4000), 13); assert.strictEqual(s.note, '');
    assert.strictEqual(await rd.read({ did: 'F40F', bytes: 1, at: 0, timeoutMs: 500 }), null);   // the app's own reads still go through the same proxy
    mem[0xB00060C2] = 12;
    assert.strictEqual(await s.poll(rd, 7000), 12);
    delete dyn[0xF303];                                                           // ignition cycle
    assert.strictEqual(await s.poll(rd, 10000), null);
    assert.strictEqual(await s.poll(rd, 10500), 12);
    assert.strictEqual(proxies, 1, 'one proxy only');
    const sids = sentLog.map((x) => x.sid.toString(16));
    assert.ok(sids.every((x) => x === '22' || x === '2c'), 'only 22 and 2C leave: ' + sids.join());
    let refused = false;                                                          // the read-only link itself still refuses 2C
    try { await link.physical(0x12, 0x2C, [0x03, 0xF3, 0x03], 500); } catch (e) { refused = /not allowed/.test(e.message); }
    assert.ok(refused, 'the read-only link refuses 2C');
    console.log('shared link, config from the built package: ok on node ' + process.version + ' (' + proxies + ' proxy, requests: ' + sids.join(' ') + ')');
    process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
