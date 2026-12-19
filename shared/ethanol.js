'use strict';
/**
 * ethanol.js - the fuel's ethanol content (%) from the engine unit, for the {{ethanol}} token (hud.js _startDme).
 *
 * Two sources, the first that answers wins:
 *
 *   1. ram       An MHD flex-fuel ROM keeps "Ethanol Content (Active)" (what the tune runs on) and
 *                "Ethanol Content (CAN)" (what the CAN ethanol sensor sends) as one byte each, in %, at ROM
 *                dependent RAM addresses. 0x23 ReadMemoryByAddress is refused on the MG1, so the two bytes go
 *                into a dynamic identifier, exactly as alexpereap's perea_mhd_flex does (protocol.js, MIT,
 *                Copyright (c) 2026 Alex Perea), and that identifier is read with 0x22:
 *                    22 F1 01                                  which program is flashed (SVK, type 08 entry)
 *                    2C 03 <did>                               forget our identifier
 *                    2C 02 <did> 14 <active 4> 01 <can 4> 01   identifier = active byte, then CAN byte
 *                    22 <did>                                  62 <did> <active> <can>
 *                Only when app.json config.dme.ethanolRam names the addresses, and only on the program family
 *                they were found on (`family`, the two id bytes of the SVK program entry, e.g. 5C64): on any
 *                other ROM the same address holds something else. The DME forgets the definition at an
 *                ignition cycle and MHD's own app clears it when it connects: it is defined again then.
 *                0x2C defines what a later read returns; it writes nothing to the engine unit's memory.
 *
 *   2. standard  config.dme.ethanol candidates over the kit's read-only link (kit/dids.js): by default OBD PID
 *                52 "ethanol fuel %" as UDS F452 and as service 01, 100/255 % a count. Many DMEs answer
 *                neither; then this is asked again every RETRY_MS only.
 *
 *   const eth = new EthanolSource(ctx.signals, log, config.dme);
 *   if (eth.due(now)) { const v = await eth.poll(didReader, now); }   // % or null; one request chain at a time
 *
 * eth.note says why there is no value, short enough for a box header ({{ethanolHead}} shows "ETH: <note>"):
 *   START     not asked yet                      NO CFG    no addresses in app.json and no standard value
 *   NO LINK   no diagnostic link in this app     ID NONE   the program id (22 F1 01) got no answer; ID 7Fxx = refused
 *   ROM xxxx  another program family (xxxx)      DEF xx    the dynamic identifier was refused (NRC xx; NONE = no answer)
 *   RD xx     the read was refused / NONE / LEN  PCT xx    the byte read is no percentage (hex)      ERR  an exception
 * '' once a value was read.
 *
 * Pure helpers (svkFamilies, defineRequest, parseRead) are exported for the tests.
 */

const DEFAULT_CANDIDATES = [
    { did: 'F452', bytes: 1, at: 0, factor: 100 / 255, offset: 0, min: 0, max: 100, timeoutMs: 800 },
    { obd: '52', bytes: 1, at: 0, factor: 100 / 255, offset: 0, min: 0, max: 100, timeoutMs: 800 },
];
const EVERY_MS = 3000;          // ethanol moves over minutes: one read every 3 s
const RETRY_MS = 300000;        // a source that gave nothing 3 times in a row: again in 5 min
const ROM_RETRY_MS = 60000;     // another program family than the addresses are for: looked at again in 1 min
const BACKOFF_MS = [5000, 10000, 20000, 30000];
const DYNAMIC_DIDS = ['F303', 'F301'];   // MHD's app takes F300 and F302; perea_mhd_flex takes these two as well

const hex2 = (x) => ('0' + (x & 0xFF).toString(16).toUpperCase()).slice(-2);
const bytesHex = (b) => (b || []).map(hex2).join('');
function hexBytes(s, n) {
    if (typeof s !== 'string' || !/^([0-9A-Fa-f]{2})+$/.test(s)) throw new Error('bad hex ' + s);
    const b = s.match(/../g).map((x) => parseInt(x, 16));
    if (n && b.length !== n) throw new Error(s + ' is not ' + n + ' bytes');
    return b;
}

/** The program families (two id bytes as hex, e.g. 5C64) of the type 08 entries in a 62 F1 01 reply. */
function svkFamilies(reply) {
    const out = [];
    if (!reply || reply[0] !== 0x62 || reply[1] !== 0xF1) return out;
    const d = reply.slice(3);
    for (let i = 0; i + 8 <= d.length; i++) {
        if ((d[i] === 0x08 || d[i] === 0x0D) && d[i + 1] === 0 && d[i + 2] === 0 && d[i + 3] !== 0) {
            if (d[i] === 0x08) { const f = bytesHex(d.slice(i + 3, i + 5)); if (out.indexOf(f) < 0) out.push(f); }
            i += 7;
        }
    }
    return out;
}

/** 2C 02 <did> 14 <active> 01 [<can> 01]: format 14 = 1-byte size, 4-byte address. */
function defineRequest(did, ram) {
    let d = [0x02].concat(hexBytes(did, 2), [0x14], hexBytes(ram.active, 4), [0x01]);
    if (ram.can) d = d.concat(hexBytes(ram.can, 4), [0x01]);
    return d;
}

/** 62 <did> <active> [<can>] -> { ok, active, can } (a byte over 100 is no percentage: null), or { ok: false, why, nrc }. */
function parseRead(reply, did, n) {
    if (!reply || !reply.length) return { ok: false, why: 'no reply' };
    if (reply[0] === 0x7F) return { ok: false, nrc: reply[2], why: 'NRC ' + hex2(reply[2]) };
    const b = hexBytes(did, 2);
    if (reply[0] !== 0x62 || reply[1] !== b[0] || reply[2] !== b[1]) return { ok: false, why: 'unexpected ' + bytesHex(reply.slice(0, 4)) };
    if (reply.length !== 3 + n) return { ok: false, why: 'length' };      // someone else defined it: define it again
    const pct = (x) => (x <= 100 ? x : null);
    return { ok: true, active: pct(reply[3]), can: n > 1 ? pct(reply[4]) : null };
}

class EthanolSource {
    /** signals: ctx.signals; dme: app.json config.dme ({ ecu, ethanol: [candidates], ethanolRam: { family, active, can, use, dids } }). */
    constructor(signals, log, dme, opts) {
        const o = opts || {};
        this.signals = signals; this.log = log;
        this.ecu = (dme && dme.ecu) || 18;
        this.candidates = dme && Array.isArray(dme.ethanol) ? dme.ethanol : DEFAULT_CANDIDATES;
        this.ram = null;
        const r = dme && dme.ethanolRam;
        if (r && r.active) {
            try {
                hexBytes(r.active, 4); if (r.can) hexBytes(r.can, 4);
                this.ram = {
                    family: r.family ? String(r.family).toUpperCase() : '', active: r.active, can: r.can || '',
                    use: r.use === 'can' ? 'can' : 'active',
                    dids: Array.isArray(r.dids) && r.dids.length ? r.dids : DYNAMIC_DIDS,
                };
                this.ram.dids.forEach((d) => hexBytes(d, 2));
            } catch (e) { this.ram = null; this.log.info('ethanol: config.dme.ethanolRam ignored (' + e.message + ')'); }
        }
        this.diag = o.diag || null;         // kit/diag.js Diag (tests pass a fake): made on first use
        this.nextAt = 0;
        this.state = this.ram ? 'identify' : 'standard';
        this.did = null; this.errors = 0; this.stdMiss = 0; this.source = ''; this.said = {};
        this.note = 'START';
    }

    due(now) { return now >= this.nextAt; }

    _say(key, text) { if (this.said.last !== key) { this.said.last = key; this.log.info('ethanol: ' + text); } }

    async _link() {
        if (!this.diag) {
            const { Diag } = require('./kit/diag');
            const d = new Diag(this.signals, this.log);
            d.quiet = true; d.busyMs = 100; d.busyLog = false;
            this.diag = d;
            await d.init();
        }
        return this.diag.p ? this.diag : null;
    }

    _ask(diag, sid, data, timeoutMs, accept) {
        return diag.physical(this.ecu, sid, data, timeoutMs, accept).catch(() => null);
    }

    _fail(now, why, note) {
        this.note = note || 'ERR';
        const wait = BACKOFF_MS[Math.min(this.errors, BACKOFF_MS.length - 1)];
        this.errors++;
        this.state = 'identify'; this.did = null;
        this.nextAt = now + wait;
        this._say('fail ' + why, 'no value from the engine unit\'s memory (' + why + '), trying again');
        return null;
    }

    /** One step of the RAM source: the value (%), null (nothing yet), or undefined (not for this ROM: use the standard source). */
    async _ram(now) {
        let diag;
        try { diag = await this._link(); } catch (e) { this._say('nolink', 'no diagnostic link (' + (e && e.message || e) + ')'); this.ram = null; return undefined; }
        if (!diag) { this.note = 'NO LINK'; this.nextAt = now + EVERY_MS; this._say('nolink2', 'the diagnostic link is not up (' + (this.diag.error || 'no proxy yet') + ')'); return null; }
        if (this.state === 'rom' && now >= this.romAt) this.state = 'identify';
        if (this.state === 'rom') return undefined;
        if (this.state === 'identify') {
            if (this.ram.family) {
                const svk = (n) => this._ask(diag, 0x22, [0xF1, n], 3000, (u) => (u[0] === 0x62 && u[1] === 0xF1 && u[2] === n) || (u[0] === 0x7F && u[1] === 0x22));
                const reply = await svk(0x01);
                if (!reply || reply[0] !== 0x62) return this._fail(now, 'the program id was not read', reply ? 'ID 7F' + hex2(reply[2]) : 'ID NONE');
                let fam = svkFamilies(reply);
                if (fam.indexOf(this.ram.family) < 0) fam = fam.concat(svkFamilies(await svk(0x02)));      // the second SVK, as perea_mhd_flex asks both
                if (fam.indexOf(this.ram.family) < 0) {
                    this.state = 'rom'; this.romAt = now + ROM_RETRY_MS; this.note = 'ROM ' + (fam[0] || 'NONE');
                    this._say('rom ' + fam.join(), 'the addresses are for program family ' + this.ram.family + ', this engine unit has ' + (fam.join(', ') || 'none readable') + ': not used');
                    return undefined;
                }
            }
            this.state = 'define';
        }
        if (this.state === 'define') {
            let nrc = '';
            for (let i = 0; i < this.ram.dids.length && !this.did; i++) {
                const did = this.ram.dids[i], b = hexBytes(did, 2);
                const acc = (sub) => (u) => (u[0] === 0x6C && u[1] === sub) || (u[0] === 0x7F && u[1] === 0x2C);
                await this._ask(diag, 0x2C, [0x03].concat(b), 1500, acc(0x03));       // 7F 2C 31 (none to forget) is fine
                const reply = await this._ask(diag, 0x2C, defineRequest(did, this.ram), 1500, acc(0x02));
                if (reply && reply[0] === 0x6C) this.did = did;
                else nrc = reply ? hex2(reply[2]) : 'NONE';
            }
            if (!this.did) return this._fail(now, 'the dynamic identifier was refused: ' + nrc, 'DEF ' + nrc);
            this.state = 'read';
        }
        const b = hexBytes(this.did, 2), n = this.ram.can ? 2 : 1;
        const reply = await this._ask(diag, 0x22, b, 800, (u) => (u[0] === 0x62 && u[1] === b[0] && u[2] === b[1]) || (u[0] === 0x7F && u[1] === 0x22));
        const r = parseRead(reply, this.did, n);
        if (!r.ok) {
            // 7F 22 31 after an ignition cycle, or MHD's app cleared / someone redefined it: define again, at once
            if (r.nrc === 0x31 || r.why === 'length') { this.state = 'define'; this.did = null; this.nextAt = now + 500; return null; }
            return this._fail(now, r.why, 'RD ' + (r.nrc != null ? hex2(r.nrc) : r.why === 'no reply' ? 'NONE' : 'BAD'));
        }
        const v = this.ram.use === 'can' ? (r.can !== null ? r.can : r.active) : (r.active !== null ? r.active : r.can);
        if (v === null) return this._fail(now, 'not a percentage (' + bytesHex(reply.slice(3)) + ')', 'PCT ' + hex2(reply[3]));
        this.errors = 0; this.source = 'memory ' + this.did; this.note = '';
        this._say('ok ram', v + ' % from the engine unit\'s memory (identifier ' + this.did + ', active ' + r.active + ', CAN ' + r.can + ')');
        this.nextAt = now + EVERY_MS;
        return v;
    }

    /** rd: hud.js's kit/dids.js DidReader on the read-only link. The ethanol content in %, or null. */
    async poll(rd, now) {
        now = now || Date.now();
        this.nextAt = now + EVERY_MS;                     // whatever happens below, never sooner than this
        try { return await this._poll(rd, now); } catch (e) { this.note = 'ERR'; this._say('err ' + (e && e.message), 'error: ' + (e && e.stack || e)); return null; }
    }

    async _poll(rd, now) {
        if (this.ram) {
            const v = await this._ram(now);
            if (v !== undefined) return v;
        }
        if (!rd || !this.candidates.length) { this.nextAt = now + RETRY_MS; return null; }
        const v = await rd.value('ethanol', this.candidates);
        if (typeof v === 'number' && isFinite(v)) {
            this.stdMiss = 0; this.source = 'standard'; this.note = '';
            this._say('ok std', v.toFixed(0) + ' % from the engine unit (standard identifier)');
            return v;
        }
        if (!this.ram) this.note = 'NO CFG';
        if (++this.stdMiss >= 3) {
            this.nextAt = now + (this.state === 'rom' ? Math.min(RETRY_MS, ROM_RETRY_MS) : RETRY_MS);
            this._say('none', 'the engine unit gives no standard ethanol value (OBD 52 / F452)' + (this.ram ? '' : ' and config.dme.ethanolRam has no addresses') + '; asked again every 5 min');
        }
        return null;
    }
}

module.exports = { EthanolSource, svkFamilies, defineRequest, parseRead, DEFAULT_CANDIDATES };
