'use strict';
const assert = require('assert');
const E = require('../../shared/ethanol.js');
const log = { lines: [], info(s) { this.lines.push(s); } };
const SVK = [0x62, 0xF1, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x05,
    0x01, 0x00, 0x00, 0x1A, 0x2B, 0x01, 0x02, 0x03,           // hardware entry (type 01)
    0x08, 0x00, 0x00, 0x5C, 0x64, 0x14, 0x46, 0x06,           // program 00005C64144606
    0x0D, 0x00, 0x00, 0x8A, 0x51, 0x14, 0x46, 0x13];          // calibration
function fakeDiag(o) {
    const d = { p: {}, available: true, sent: [], defined: null, o: o || {} };
    d.physical = async (ecu, sid, data, ms, accept) => {
        d.sent.push((sid.toString(16) + ' ' + data.map((x) => ('0' + x.toString(16)).slice(-2)).join(' ')).toUpperCase());
        assert.strictEqual(ecu, 18);
        let r = null;
        if (sid === 0x22 && data[0] === 0xF1) r = d.o.svk || SVK;
        else if (sid === 0x2C && data[0] === 0x03) r = [0x7F, 0x2C, 0x31];
        else if (sid === 0x2C && data[0] === 0x02) {
            const did = (data[1] << 8) | data[2];
            if ((d.o.refuse || []).indexOf(did) >= 0) r = [0x7F, 0x2C, 0x31];
            else { d.defined = { did, n: (data.length - 4) / 5 }; r = [0x6C, 0x02, data[1], data[2]]; }
        } else if (sid === 0x22) {
            const did = (data[0] << 8) | data[1];
            if (!d.defined || d.defined.did !== did) r = [0x7F, 0x22, 0x31];
            else r = [0x62, data[0], data[1]].concat((d.o.bytes || [45, 46]).slice(0, d.defined.n));
        }
        if (r && accept && !accept(r)) throw new Error('accept() refused the reply to ' + d.sent[d.sent.length - 1]);
        return r;
    };
    return d;
}
const rdNone = { value: async () => null };
const rdStd = { value: async (name, list) => { assert.strictEqual(name, 'ethanol'); assert.ok(list.length >= 2); return 27.4; } };
const RAM = { family: '5C64', active: 'B0007A10', can: 'B0007A20' };
(async () => {
    // helpers
    assert.deepStrictEqual(E.svkFamilies(SVK), ['5C64']);
    assert.deepStrictEqual(E.defineRequest('F303', RAM), [0x02, 0xF3, 0x03, 0x14, 0xB0, 0x00, 0x7A, 0x10, 0x01, 0xB0, 0x00, 0x7A, 0x20, 0x01]);
    assert.deepStrictEqual(E.parseRead([0x62, 0xF3, 0x03, 45, 46], 'F303', 2), { ok: true, active: 45, can: 46 });
    assert.strictEqual(E.parseRead([0x62, 0xF3, 0x03, 45], 'F303', 2).why, 'length');

    // 1. RAM path, right ROM
    let d = fakeDiag(), s = new E.EthanolSource(null, log, { ecu: 18, ethanolRam: RAM }, { diag: d });
    assert.strictEqual(await s.poll(rdNone, 1000), 45);
    assert.deepStrictEqual(d.sent, ['22 F1 01', '2C 03 F3 03', '2C 02 F3 03 14 B0 00 7A 10 01 B0 00 7A 20 01', '22 F3 03']);
    assert.ok(!s.due(2000) && s.due(4000));
    d.sent.length = 0; d.o.bytes = [52, 46];
    assert.strictEqual(await s.poll(rdNone, 4000), 52);
    assert.deepStrictEqual(d.sent, ['22 F3 03']);                       // steady state: one read
    // 3. ignition cycle: the DME forgot it -> defined again on the next step
    d.defined = null; d.sent.length = 0;
    assert.strictEqual(await s.poll(rdNone, 7000), null);
    assert.ok(s.due(7500));
    assert.strictEqual(await s.poll(rdNone, 7500), 52);
    assert.deepStrictEqual(d.sent, ['22 F3 03', '2C 03 F3 03', '2C 02 F3 03 14 B0 00 7A 10 01 B0 00 7A 20 01', '22 F3 03']);
    // use: can
    d = fakeDiag(); s = new E.EthanolSource(null, log, { ethanolRam: Object.assign({ use: 'can' }, RAM) }, { diag: d });
    assert.strictEqual(await s.poll(rdNone, 1), 46);

    // 2. another ROM: no 2C leaves, the standard source is used
    d = fakeDiag(); s = new E.EthanolSource(null, log, { ethanolRam: Object.assign({}, RAM, { family: '5D55' }) }, { diag: d });
    assert.strictEqual(await s.poll(rdStd, 1000), 27.4);
    assert.deepStrictEqual(d.sent, ['22 F1 01', '22 F1 02']);
    assert.strictEqual(await s.poll(rdStd, 4000), 27.4);
    assert.deepStrictEqual(d.sent, ['22 F1 01', '22 F1 02']);           // not asked again within a minute
    s = new E.EthanolSource(null, log, { ethanolRam: Object.assign({}, RAM, { family: '5D55' }) }, { diag: fakeDiag() });
    assert.strictEqual(await s.poll(rdNone, 1000), null); assert.strictEqual(s.note, 'ROM 5C64');

    // 4. F303 refused -> F301
    d = fakeDiag({ refuse: [0xF303] }); s = new E.EthanolSource(null, log, { ethanolRam: RAM }, { diag: d });
    assert.strictEqual(await s.poll(rdNone, 1000), 45);
    assert.strictEqual(s.did, 'F301');
    // both refused -> null, backoff, never the standard source's number
    d = fakeDiag({ refuse: [0xF303, 0xF301] }); s = new E.EthanolSource(null, log, { ethanolRam: RAM }, { diag: d });
    assert.strictEqual(await s.poll(rdStd, 1000), null);
    assert.ok(!s.due(5999) && s.due(6000));

    // 7. not a percentage (wrong address): null, not shown
    d = fakeDiag({ bytes: [200, 255] }); s = new E.EthanolSource(null, log, { ethanolRam: RAM }, { diag: d });
    assert.strictEqual(await s.poll(rdNone, 1000), null);

    // 8. one address only
    d = fakeDiag({ bytes: [33] }); s = new E.EthanolSource(null, log, { ethanolRam: { family: '5C64', active: 'B0007A10' } }, { diag: d });
    assert.strictEqual(await s.poll(rdNone, 1000), 33);
    assert.ok(d.sent.indexOf('2C 02 F3 03 14 B0 00 7A 10 01') >= 0);

    // link down (car asleep): nothing sent
    d = fakeDiag(); d.p = null; s = new E.EthanolSource(null, log, { ethanolRam: RAM }, { diag: d });
    assert.strictEqual(await s.poll(rdStd, 1000), null);
    assert.deepStrictEqual(d.sent, []); assert.strictEqual(s.note, 'NO LINK');
    // notes
    d = fakeDiag(); s = new E.EthanolSource(null, log, { ethanolRam: RAM }, { diag: d });
    assert.strictEqual(s.note, 'START'); await s.poll(rdNone, 1000); assert.strictEqual(s.note, '');
    d = fakeDiag({ refuse: [0xF303, 0xF301] }); s = new E.EthanolSource(null, log, { ethanolRam: RAM }, { diag: d }); await s.poll(rdNone, 1000); assert.strictEqual(s.note, 'DEF 31');
    d = fakeDiag({ bytes: [200, 255] }); s = new E.EthanolSource(null, log, { ethanolRam: RAM }, { diag: d }); await s.poll(rdNone, 1000); assert.strictEqual(s.note, 'PCT C8');
    d = fakeDiag(); d.physical = async () => null; s = new E.EthanolSource(null, log, { ethanolRam: RAM }, { diag: d }); await s.poll(rdNone, 1000); assert.strictEqual(s.note, 'ID NONE');
    d = fakeDiag(); d.physical = async () => { throw new Error('transport refused: X'); }; s = new E.EthanolSource(null, log, { ethanolRam: RAM }, { diag: d }); await s.poll(rdNone, 1000); assert.strictEqual(s.note, 'ID NONE');
    s = new E.EthanolSource(null, log, {}); await s.poll(rdNone, 1000); assert.strictEqual(s.note, 'NO CFG');
    s = new E.EthanolSource(null, log, {}); await s.poll(rdStd, 1000); assert.strictEqual(s.note, '');

    // 6. no addresses (as shipped): no Diag is ever made, only the read-only reader is asked
    s = new E.EthanolSource(null, log, { ethanolRam: { family: '5C64', active: '', can: '' } });
    assert.strictEqual(s.ram, null);
    assert.strictEqual(await s.poll(rdStd, 1000), 27.4);
    assert.strictEqual(s.diag, null);
    s = new E.EthanolSource(null, log, { ecu: 18 });
    for (let t = 0; t < 3; t++) assert.strictEqual(await s.poll(rdNone, 1000 + t * 3000), null);
    assert.ok(!s.due(7000 + 299000) && s.due(7000 + 300000));         // 5 min retry after 3 misses
    // bad config is ignored, not thrown
    s = new E.EthanolSource(null, log, { ethanolRam: { active: 'XYZ' } });
    assert.strictEqual(s.ram, null);
    console.log('ethanol.js: all tests passed on node ' + process.version);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
