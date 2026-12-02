'use strict';

(() => {
    // ---------- Helpers ----------
    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
    const MAX_U32 = 4294967295;
    const DAY = 86400;
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

    function el(tag, attrs = {}, ...children) {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) {
            if (v == null || v === false) continue;
            if (k === 'class') node.className = v;
            else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
            else node.setAttribute(k, v === true ? '' : v);
        }
        for (const c of children.flat()) {
            if (c != null && c !== false) node.append(c instanceof Node ? c : String(c));
        }
        return node;
    }

    const SVG_NS = 'http://www.w3.org/2000/svg';
    function svg(tag, attrs = {}, ...children) {
        const node = document.createElementNS(SVG_NS, tag);
        for (const [k, v] of Object.entries(attrs)) if (v != null) node.setAttribute(k, v);
        for (const c of children.flat()) if (c != null) node.append(c instanceof Node ? c : String(c));
        return node;
    }

    const UNITS = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 };

    function parseDuration(input) {
        const s = String(input).trim().toLowerCase().replace(/\s+/g, '');
        if (/^\d+$/.test(s)) return Number(s);
        if (!/^(\d+[wdhms])+$/.test(s)) return NaN;
        let total = 0;
        for (const [, n, u] of s.matchAll(/(\d+)([wdhms])/g)) total += Number(n) * UNITS[u];
        return total;
    }

    function fmtDur(sec) {
        if (!Number.isFinite(sec)) return '∞';
        sec = Math.round(sec);
        if (sec <= 0) return '0s';
        const parts = [];
        for (const [u, n] of [['d', 86400], ['h', 3600], ['m', 60], ['s', 1]]) {
            if (sec >= n) {
                const q = Math.floor(sec / n);
                parts.push(q + u);
                sec -= q * n;
            }
            if (parts.length === 2) break;
        }
        return parts.join(' ');
    }

    function fmtNum(n) {
        if (!Number.isFinite(n)) return '—';
        const abs = Math.abs(n);
        const digits = abs >= 100 ? 0 : abs >= 10 ? 1 : abs >= 1 ? 2 : abs >= 0.01 ? 3 : 4;
        return n.toLocaleString('en-US', { maximumFractionDigits: digits });
    }

    function fmtBytes(b) {
        const units = ['B', 'KB', 'MB', 'GB', 'TB'];
        let i = 0;
        while (b >= 1024 && i < units.length - 1) { b /= 1024; i++; }
        return fmtNum(b) + ' ' + units[i];
    }

    // Durations offered by sliders; typed values may be anything.
    const NICE = [0, 1, 2, 5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 300, 600, 900, 1200, 1800, 2400, 3600, 5400,
        7200, 10800, 14400, 21600, 28800, 43200, 86400, 172800, 259200, 345600, 432000, 604800, 864000,
        1209600, 1814400, 2419200, 3600000, 4838400, 7257600];

    function nearestIndex(values, v) {
        let best = 0, bestD = Infinity;
        values.forEach((x, i) => {
            const d = Math.abs(Math.log1p(x) - Math.log1p(v));
            if (d < bestD) { bestD = d; best = i; }
        });
        return best;
    }

    // ---------- State ----------
    const DEFAULTS = {
        zone: 'example.com.',
        ttl: 3600,
        mname: 'ns1.example.com.',
        rname: 'hostmaster.example.com.',
        serial: 2026113001,
        refresh: 7200,
        retry: 900,
        expire: 1209600,
        minimum: 300,

        outageStart: 3600,
        outageDuration: 21600,
        notifyOnRecovery: true,
        showExpire: false,

        mode: 'hidden',
        secondaries: 2,
        zones: 1,
        resolvers: 2000,
        changesPerDay: 10,
        notify: true,
        xfr: 'ixfr',
        zoneRecords: 500,
        recordsPerChange: 2,
        recordBytes: 60,
        qExisting: 500,
        nExisting: 200,
        qNx: 50,
        nNx: 1000,
        qRandom: 0,
        dnssec: false,
        internalQps: 200,
        internalOwnPct: 30,

        propScenario: 'change',
    };

    const state = { ...DEFAULTS };
    const SOA_KEYS = ['ttl', 'refresh', 'retry', 'expire', 'minimum'];

    const PRESETS = [
        {
            id: 'static',
            name: 'Rarely changing zone',
            desc: 'Corporate site, parked or brand domains. Edits are rare and pushed with NOTIFY.',
            values: { ttl: 86400, refresh: 86400, retry: 7200, expire: 2419200, minimum: 3600 },
            load: { changesPerDay: 0.1 },
            note: 'Long REFRESH is safe because NOTIFY pushes changes; 4-week EXPIRE rides out long primary outages; 1h negative TTL per RFC 2308.',
        },
        {
            id: 'standard',
            name: 'Normal zone',
            desc: 'Typical production zone with occasional changes during the day.',
            values: { ttl: 3600, refresh: 7200, retry: 900, expire: 1209600, minimum: 300 },
            load: { changesPerDay: 10 },
            note: 'The classic cheat-sheet values: 2h REFRESH, 15m RETRY, 2-week EXPIRE, 5-minute negative caching so new names show up fast.',
        },
        {
            id: 'dynamic',
            name: 'Fast-changing zone',
            desc: 'Kubernetes / service discovery / DDNS: records churn constantly.',
            values: { ttl: 30, refresh: 300, retry: 60, expire: 86400, minimum: 30 },
            load: { changesPerDay: 2000, recordsPerChange: 1 },
            note: 'Short TTLs and negative TTL keep answers current. Short EXPIRE because stale service endpoints are worse than SERVFAIL. Note: BIND secondaries clamp REFRESH ≥ 300s and RETRY ≥ 500s by default.',
        },
        {
            id: 'route53',
            name: 'AWS Route 53 default',
            desc: 'Default SOA created by Route 53 for a new hosted zone.',
            values: { ttl: 900, refresh: 7200, retry: 900, expire: 1209600, minimum: 86400 },
            note: 'MINIMUM is 1 day, but the SOA record TTL is 900s — so NXDOMAIN is effectively cached for 15 minutes (RFC 2308: the lower of the two). Provider defaults may change; verify with dig.',
        },
        {
            id: 'windows',
            name: 'Windows Server DNS default',
            desc: 'Defaults for a new zone in Microsoft DNS / AD-integrated zones.',
            values: { ttl: 3600, refresh: 900, retry: 600, expire: 86400, minimum: 3600 },
            note: 'Short 1-day EXPIRE: secondaries stop answering quickly if the primary is lost. AD-integrated zones replicate via AD, not zone transfers, so SOA timers matter mainly for external secondaries.',
        },
    ];

    // ---------- Bindings ----------
    const updaters = [];
    let source = null;

    function set(key, value, from) {
        if (state[key] === value) return;
        state[key] = value;
        source = from || null;
        render();
        source = null;
    }

    function durationField(cfg) {
        const id = 'f-' + cfg.key;
        const values = NICE.filter((v) => v >= cfg.min && v <= cfg.max);
        const input = el('input', {
            id, type: 'text', autocomplete: 'off', spellcheck: 'false',
            'aria-describedby': cfg.hint ? id + '-hint' : null,
        });
        const human = el('span', { class: 'dur-human' });
        const range = el('input', {
            type: 'range', class: 'dur-range', min: 0, max: values.length - 1, step: 1,
            'aria-label': cfg.label + ' slider',
        });

        input.addEventListener('input', () => {
            const v = parseDuration(input.value);
            const ok = Number.isFinite(v) && v >= cfg.min && v <= MAX_U32;
            input.classList.toggle('invalid', !ok);
            if (ok) set(cfg.key, v, input);
        });
        input.addEventListener('blur', () => {
            input.classList.remove('invalid');
            input.value = state[cfg.key];
        });
        range.addEventListener('input', () => set(cfg.key, values[Number(range.value)], range));

        updaters.push(() => {
            const v = state[cfg.key];
            if (source !== input) input.value = v;
            if (source !== range) range.value = nearestIndex(values, v);
            human.textContent = fmtDur(v);
        });

        return el('div', { class: `field dur-field c-${cfg.cls}` },
            el('label', { class: 'field-label', for: id }, cfg.n ? el('span', { class: 'badge' }, cfg.n) : null, cfg.label),
            el('div', { class: 'dur-row' }, input, human),
            range,
            cfg.hint ? el('p', { class: 'hint', id: id + '-hint' }, cfg.hint) : null,
        );
    }

    function bindControls() {
        for (const ctrl of $$('[data-bind]')) {
            const key = ctrl.dataset.bind;
            const kind = ctrl.dataset.kind
                || (ctrl.type === 'checkbox' ? 'bool' : ctrl.type === 'radio' ? 'radio' : ctrl.type === 'number' ? 'num' : 'str');

            const read = () => {
                if (kind === 'bool') return ctrl.checked;
                if (kind === 'radio') return ctrl.checked ? ctrl.value : undefined;
                if (kind === 'num') {
                    const v = Number(ctrl.value);
                    const min = ctrl.min !== '' ? Number(ctrl.min) : 0;
                    const max = ctrl.max !== '' ? Number(ctrl.max) : Infinity;
                    return ctrl.value !== '' && Number.isFinite(v) && v >= min && v <= max ? v : undefined;
                }
                if (kind === 'u32') {
                    const s = ctrl.value.trim();
                    return /^\d{1,10}$/.test(s) && Number(s) <= MAX_U32 ? Number(s) : undefined;
                }
                return ctrl.value.trim();
            };

            ctrl.addEventListener(kind === 'bool' || kind === 'radio' ? 'change' : 'input', () => {
                const v = read();
                if (kind === 'num' || kind === 'u32') ctrl.classList.toggle('invalid', v === undefined);
                if (v !== undefined) set(key, v, ctrl);
            });
            if (kind === 'num' || kind === 'u32') {
                ctrl.addEventListener('blur', () => { ctrl.classList.remove('invalid'); ctrl.value = state[key]; });
            }

            updaters.push(() => {
                if (source === ctrl) return;
                if (kind === 'bool') ctrl.checked = !!state[key];
                else if (kind === 'radio') ctrl.checked = state[key] === ctrl.value;
                else ctrl.value = state[key];
            });
        }
    }

    // ---------- SOA analysis ----------
    const negTtl = (s) => Math.min(s.ttl, s.minimum);

    function decodeSerial(serial) {
        const str = String(serial);
        const m = /^(\d{4})(\d{2})(\d{2})(\d{2})$/.exec(str);
        if (!m) return null;
        const [, y, mo, d, nn] = m.map(Number);
        const date = new Date(Date.UTC(y, mo - 1, d));
        if (y < 1990 || date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
        return { date, nn };
    }

    function todaySerialBase() {
        const t = new Date();
        return Number(`${t.getUTCFullYear()}${String(t.getUTCMonth() + 1).padStart(2, '0')}${String(t.getUTCDate()).padStart(2, '0')}00`);
    }

    function lint(s) {
        const out = [];
        const add = (level, text, ref) => out.push({ level, text, ref });

        if (s.retry >= s.refresh) {
            add('bad', `RETRY (${fmtDur(s.retry)}) should be shorter than REFRESH (${fmtDur(s.refresh)}), otherwise secondaries poll slower after a failure than when healthy.`, 'RFC 1912');
        } else {
            add('ok', `RETRY (${fmtDur(s.retry)}) < REFRESH (${fmtDur(s.refresh)}).`, 'RFC 1912');
        }

        if (s.expire <= s.refresh + s.retry) {
            add('bad', `EXPIRE (${fmtDur(s.expire)}) must exceed REFRESH + RETRY, or the zone may expire before the first retry.`, 'RFC 1035');
        } else if (s.expire < 7 * s.refresh) {
            add('warn', `EXPIRE is less than 7× REFRESH — little headroom to fix a broken primary.`, 'RFC 1912');
        } else {
            add('ok', `EXPIRE (${fmtDur(s.expire)}) is much larger than REFRESH.`, 'RFC 1912');
        }

        if (s.refresh < 1200 || s.refresh > 43200) {
            add('warn', `REFRESH ${fmtDur(s.refresh)} is outside the RFC 1912 suggestion of 20m–12h. Fine for NOTIFY-driven or highly dynamic zones if you know the trade-off.`, 'RFC 1912');
        }
        if (s.expire < 1209600 || s.expire > 2419200) {
            add('warn', `EXPIRE ${fmtDur(s.expire)} is outside the RFC 1912 suggestion of 2–4 weeks.`, 'RFC 1912');
        }
        if (s.refresh < 300) add('info', 'BIND secondaries raise REFRESH to min-refresh-time (default 300s).', 'BIND');
        if (s.retry < 500) add('info', 'BIND secondaries raise RETRY to min-retry-time (default 500s).', 'BIND');

        const neg = negTtl(s);
        if (s.minimum === 0) {
            add('warn', 'MINIMUM is 0: NXDOMAIN answers are not cached, every lookup of a missing name reaches your servers.', 'RFC 2308');
        } else if (s.minimum > 10800) {
            add('warn', `MINIMUM ${fmtDur(s.minimum)} exceeds the RFC 2308 recommendation of 1–3h. Resolvers cap it anyway (BIND max-ncache-ttl 3h, Unbound cache-max-negative-ttl 1h).`, 'RFC 2308');
        } else {
            add('ok', `Negative caching for ${fmtDur(neg)} — new names become visible quickly.`, 'RFC 2308');
        }
        if (s.ttl < s.minimum) {
            add('info', `Effective negative TTL is ${fmtDur(neg)}: the lower of the SOA record TTL (${fmtDur(s.ttl)}) and MINIMUM (${fmtDur(s.minimum)}).`, 'RFC 2308 §5');
        }

        const dec = decodeSerial(s.serial);
        if (dec) {
            if (dec.date.getTime() > Date.now() + DAY * 1000) {
                add('warn', 'SERIAL date is in the future. You can never go back to today\'s date without a serial rollover.', 'RFC 1982');
            }
        } else {
            add('info', 'SERIAL is not in YYYYMMDDnn form — fine (counter or Unix time) as long as it always increases.', 'RFC 1982');
        }

        if (s.rname.includes('@')) {
            add('bad', 'RNAME must not contain "@". Write admin@example.com as admin.example.com.', 'RFC 1035');
        }
        for (const [label, v] of [['Zone', s.zone], ['MNAME', s.mname], ['RNAME', s.rname]]) {
            if (v && v !== '@' && !v.endsWith('.')) {
                add('warn', `${label} "${v}" has no trailing dot, so it is relative to $ORIGIN (becomes ${v}.${s.zone.replace(/\.$/, '')}.).`, 'Zone file');
            }
        }
        return out;
    }

    function rnameToEmail(rname) {
        const r = rname.replace(/\.$/, '');
        let i = 0;
        while ((i = r.indexOf('.', i)) !== -1 && r[i - 1] === '\\') i++;
        if (i <= 0) return '';
        return r.slice(0, i).replace(/\\\./g, '.') + '@' + r.slice(i + 1);
    }

    // ---------- Render: calculator ----------
    function renderRecord() {
        const s = state;
        const z = $('#zone-out');
        const span = (cls, text) => el('span', { class: cls }, text);
        const val = (key, v) => span('v v-' + key, String(v));
        const pad = (v, n) => ' '.repeat(Math.max(1, n - String(v).length));

        z.replaceChildren(
            span('k', '$ORIGIN'), ' ', span('n', s.zone), '\n',
            span('k', '$TTL'), ' ', val('ttl', s.ttl), pad(s.ttl, 12), span('cm', `; ${fmtDur(s.ttl)}`), '\n\n',
            span('n', '@'), '  ', span('cm', 'IN'), '  ', span('k', 'SOA'), '  ', s.mname, ' ', s.rname, ' (\n',
            '        ', val('serial', s.serial), pad(s.serial, 12), span('cm', '; serial'), '\n',
            '        ', val('refresh', s.refresh), pad(s.refresh, 12), span('cm', `; refresh  (${fmtDur(s.refresh)})`), '\n',
            '        ', val('retry', s.retry), pad(s.retry, 12), span('cm', `; retry    (${fmtDur(s.retry)})`), '\n',
            '        ', val('expire', s.expire), pad(s.expire, 12), span('cm', `; expire   (${fmtDur(s.expire)})`), '\n',
            '        ', val('minimum', s.minimum), ' )', pad(s.minimum, 10), span('cm', `; minimum  (${fmtDur(s.minimum)}, negative TTL)`),
        );

        $('#dig-out').textContent = `${s.mname} ${s.rname} ${s.serial} ${s.refresh} ${s.retry} ${s.expire} ${s.minimum}`;

        const email = rnameToEmail(s.rname);
        $('#rname-email').textContent = email ? `Mailbox: ${email}` : '';

        const dec = decodeSerial(s.serial);
        $('#serial-decoded').textContent = dec
            ? `Decoded: ${dec.date.toISOString().slice(0, 10)}, revision ${String(dec.nn).padStart(2, '0')}`
            : `Counter / timestamp form${s.serial > 1e9 ? ` (as Unix time: ${new Date(s.serial * 1000).toISOString().replace('.000Z', 'Z')})` : ''}`;
    }

    function renderMetrics() {
        const s = state;
        const neg = negTtl(s);
        const sync = s.notify ? 'seconds' : fmtDur(s.refresh);
        const syncSec = s.notify ? 0 : s.refresh;
        const attempts = s.expire > s.refresh ? 1 + Math.floor((s.expire - s.refresh) / s.retry) : 0;

        const items = [
            {
                c: 'refresh', label: 'Change reaches secondaries', value: s.notify ? '≈ seconds' : '≤ ' + fmtDur(s.refresh),
                note: s.notify ? `NOTIFY enabled. If a NOTIFY is lost: up to ${fmtDur(s.refresh)}.` : 'No NOTIFY: secondaries find out at the next REFRESH.'
            },
            {
                c: 'ttl', label: 'Changed record visible everywhere', value: '≤ ' + fmtDur(syncSec + s.ttl),
                note: `Sync (${sync}) + old answers cached for $TTL ${fmtDur(s.ttl)}.`
            },
            {
                c: 'minimum', label: 'New name visible everywhere', value: '≤ ' + fmtDur(syncSec + neg),
                note: `If someone looked it up before it existed, NXDOMAIN is cached for ${fmtDur(neg)}.`
            },
            {
                c: 'retry', label: 'Resync after primary returns', value: s.notify ? '≈ seconds' : '≤ ' + fmtDur(s.retry),
                note: s.notify ? 'Primary sends NOTIFY on startup; otherwise next RETRY.' : 'Next RETRY attempt.'
            },
            {
                c: 'expire', label: 'Survives primary outage for', value: fmtDur(s.expire),
                note: `Counted from the last successful refresh. ${fmtNum(attempts)} poll attempts before giving up.`
            },
            {
                c: 'serial', label: 'SOA polls per secondary', value: fmtNum(DAY / s.refresh) + ' /day',
                note: `Per zone. ${fmtNum(DAY / s.retry)} /day while the primary is unreachable.`
            },
        ];

        $('#metrics').replaceChildren(...items.map((m) =>
            el('div', { class: `metric c-${m.c}` },
                el('div', { class: 'metric-label' }, m.label),
                el('div', { class: 'metric-value' }, m.value),
                el('div', { class: 'metric-note' }, m.note),
            )));
    }

    function renderChecks() {
        const tags = { ok: 'OK', warn: 'Warn', bad: 'Error', info: 'Info' };
        $('#checks').replaceChildren(...lint(state).map((c) =>
            el('li', { class: 'lvl-' + c.level },
                el('span', { class: 'check-tag' }, tags[c.level]),
                el('span', {}, c.text, ' ', el('span', { class: 'check-ref' }, c.ref)),
            )));
    }

    // ---------- Explainer ----------
    const FIELD_CARDS = [
        { key: 'serial', n: 1, title: 'SERIAL — The Version Number' },
        { key: 'refresh', n: 2, title: 'REFRESH — Normal Check-In Timer' },
        { key: 'retry', n: 3, title: 'RETRY — Panic / Faster Polling' },
        { key: 'expire', n: 4, title: 'EXPIRE — The "Sell-By" Date' },
        { key: 'minimum', n: 5, title: 'MINIMUM — Remembering "Does Not Exist"' },
    ];
    let fieldRefs = [];
    let lcRefs = null;

    function fieldAnim(key) {
        switch (key) {
            case 'serial':
                return el('div', { class: 'fa fa-serial', 'aria-hidden': 'true' },
                    el('div', { class: 'fa-roll' }, el('span', { 'data-roll': 'a' }), el('span', { 'data-roll': 'b' })));
            case 'refresh':
                return el('div', { class: 'fa fa-refresh', 'aria-hidden': 'true' }, el('div', { class: 'fa-clock' }, el('i')));
            case 'retry':
                return el('div', { class: 'fa fa-retry', 'aria-hidden': 'true' }, el('i'), el('i'), el('i'));
            case 'expire':
                return el('div', { class: 'fa fa-expire', 'aria-hidden': 'true' }, el('div', { class: 'fa-drain' }, el('i')));
            default:
                return el('div', { class: 'fa fa-minimum', 'aria-hidden': 'true' }, el('span', {}, 'NXDOMAIN'));
        }
    }

    function fieldText(key, s) {
        const b = (t) => el('b', {}, t);
        const code = (t) => el('code', {}, t);
        const f = fmtDur;
        switch (key) {
            case 'serial': return {
                value: String(s.serial),
                what: ['Tells secondary servers whether the zone has changed.'],
                rule: ['Always ', b('increment'), ' it on every edit — if it isn\'t higher, secondaries ignore the change! Common format: ', code('YYYYMMDDnn'), ' (nn = edit # of the day).'],
                hook: 'Stamp version — like a release tag (v2.1 → v2.2).',
            };
            case 'refresh': return {
                value: `${s.refresh}s (${f(s.refresh)})`,
                what: ['How often secondaries ask the primary: ', el('i', {}, '"Is your serial higher than mine?"'), ' If yes, they pull the update (AXFR/IXFR).'],
                rule: ['With NOTIFY it is only a safety net; without NOTIFY it is your worst-case sync delay.'],
                hook: `Regular check — pressing "Check Mail" every ${f(s.refresh)}.`,
            };
            case 'retry': return {
                value: `${s.retry}s (${f(s.retry)})`,
                what: ['Replaces REFRESH while the primary doesn\'t respond.'],
                rule: ['Always set ', b('shorter than REFRESH'), ' so secondaries catch up quickly once the primary is back. ',
                    s.retry < s.refresh ? el('span', { class: 'ok-text' }, '✓ holds now') : el('span', { class: 'bad-text' }, '✗ broken now')],
                hook: `Re-dial on fail — knock again every ${f(s.retry)}.`,
            };
            case 'expire': return {
                value: `${s.expire}s (${f(s.expire)})`,
                what: ['Max time a secondary trusts its copy without hearing from the primary. After ', b(f(s.expire)), ' it ', b('stops answering'), ' (SERVFAIL) rather than serve stale data.'],
                rule: ['RFC 1912 suggests 2–4 weeks: enough to rebuild a dead primary over a long weekend.'],
                hook: `Evict stale zone — toss it out after ${f(s.expire)}.`,
            };
            default: return {
                value: `${s.minimum}s (${f(s.minimum)})`,
                what: ['RFC 2308: how long resolvers cache ', b('NXDOMAIN ("Not Found")'), ' answers, e.g. ', code('typo.' + (s.zone.replace(/\.$/, '') || 'example.com')), ' — not normal record TTLs.'],
                rule: ['Effective = min(SOA TTL, MINIMUM) = ', b(f(negTtl(s))), '.'],
                hook: 'Missing cache — keep it low (1m–1h) so new names resolve quickly.',
            };
        }
    }

    function buildExplainer() {
        fieldRefs = FIELD_CARDS.map((f) => {
            const pill = el('span', { class: 'fc-value' });
            const body = el('div', { class: 'fc-body' });
            const hook = el('p', { class: 'fc-hook' });
            const card = el('article', { class: `field-card c-${f.key}`, 'data-field': f.key },
                el('header', { class: 'fc-head' }, el('span', { class: 'badge' }, f.n), el('h4', {}, f.title), pill),
                el('div', { class: 'fc-main' }, fieldAnim(f.key), body),
                hook,
                el('a', { class: 'fc-tune', href: '#f-' + f.key }, 'Tune in calculator →'));
            $('#field-cards').append(card);
            return { f, card, pill, body, hook };
        });

        const highlight = (key) => {
            for (const n of $$('[data-field]', $('#explainer'))) n.classList.toggle('hl', n.dataset.field === key);
        };
        for (const root of [$('#explainer-code'), $('#field-cards')]) {
            const pick = (e) => {
                const n = e.target.closest('[data-field]');
                if (n) highlight(n.dataset.field);
            };
            root.addEventListener('mouseover', pick);
            root.addEventListener('focusin', pick);
            root.addEventListener('mouseleave', () => highlight(null));
        }

        buildLifecycle();
    }

    function buildLifecycle() {
        const T = (x, y, cls, text) => svg('text', { x, y, class: cls, 'text-anchor': 'middle' }, text || '');
        const badge = (cx, y, text, cls) => {
            const w = text.length * 6.6 + 16;
            return svg('g', { class: 'lc-badge ' + cls },
                svg('rect', { x: cx - w / 2, y, width: w, height: 19, rx: 5 }), T(cx, y + 13.5, '', text));
        };
        const pill = (cx, y, cls) => {
            const rect = svg('rect', { y, height: 23, rx: 11.5 });
            const text = T(cx, y + 15.5, '');
            return { g: svg('g', { class: 'lc-pill ' + cls }, rect, text), rect, text, cx };
        };
        const ball = (d, cls, dur) => {
            const c = svg('circle', { r: 5, class: 'lc-ball ' + cls });
            if (reducedMotion) c.setAttribute('visibility', 'hidden');
            else c.append(svg('animateMotion', { path: d, dur, repeatCount: 'indefinite' }));
            return c;
        };
        const refresh = pill(210, 40, 'c-refresh');
        const retry = pill(490, 4, 'c-retry');
        const expire = pill(760, 40, 'c-expire');
        const hops = ['M 355 70 Q 395 35 435 70', 'M 448 70 Q 490 35 532 70', 'M 545 70 Q 588 35 630 70']
            .map((d, i) => svg('path', { d, class: 'lc-hop', style: `animation-delay:${i * 0.5}s`, 'marker-end': 'url(#lc-arrow)' }));

        const root = svg('svg', { viewBox: '0 0 980 136', role: 'img', 'aria-label': 'Secondary lifecycle: serial check, refresh polling, primary down, periodic retries, then the zone expires and the secondary stops answering.' },
            svg('defs', {},
                svg('marker', { id: 'lc-arrow', viewBox: '0 0 10 10', refX: 7, refY: 5, markerWidth: 6, markerHeight: 6, orient: 'auto-start-reverse' },
                    svg('path', { d: 'M 0 1 L 10 5 L 0 9 z', class: 'lc-arrow-head' }))),
            svg('line', { x1: 80, y1: 80, x2: 900, y2: 80, class: 'lc-track' }),
            svg('line', { x1: 80, y1: 80, x2: 340, y2: 80, class: 'lc-seg c-refresh' }),
            svg('line', { x1: 340, y1: 80, x2: 640, y2: 80, class: 'lc-seg lc-dash c-retry' }),
            svg('line', { x1: 640, y1: 80, x2: 880, y2: 80, class: 'lc-seg c-expire' }),
            hops,
            ball('M 92 74 Q 151 54 210 74 Q 269 54 328 74', 'c-refresh', '2.4s'),
            ball('M 352 74 Q 395 34 440 74 Q 490 34 538 74 Q 588 34 634 74', 'c-retry', '2.4s'),
            svg('circle', { cx: 80, cy: 80, r: 9, class: 'lc-dot c-serial' }),
            svg('circle', { cx: 340, cy: 80, r: 9, class: 'lc-dot lc-pulse c-retry' }),
            svg('circle', { cx: 880, cy: 80, r: 9, class: 'lc-dot lc-pulse c-expire' }),
            T(80, 56, 'lc-h c-serial', '① SERIAL'), T(80, 103, 'lc-sub', 'Check version'), badge(80, 112, 'NOERROR / AXFR', 'c-serial'),
            refresh.g, T(210, 103, 'lc-sub c-refresh', 'Healthy sync polling'), badge(210, 112, 'NOERROR (fresh)', 'c-refresh'),
            T(340, 56, 'lc-h c-retry', 'Primary down!'), T(340, 103, 'lc-sub', 'Sync timeout'), badge(340, 112, 'TIMEOUT (sync)', 'c-retry'),
            retry.g, T(490, 103, 'lc-sub c-retry', 'Periodic retry hops to primary'), badge(490, 112, 'NOERROR (cached)', 'c-retry'),
            expire.g, T(760, 103, 'lc-sub c-expire', 'Zone data is too old'),
            T(880, 56, 'lc-h c-expire', 'Expired!'), badge(880, 112, 'SERVFAIL', 'c-expire'),
        );
        $('#lifecycle').append(root);
        lcRefs = { refresh, retry, expire };
    }

    function renderExplainer() {
        const s = state;
        const span = (cls, t) => el('span', { class: cls }, t);
        const line = (key, n, label, text) => el('span', { class: 'xl-line', 'data-field': key, tabindex: 0 },
            '    ', span('v v-' + key, String(s[key])), ' '.repeat(Math.max(1, 12 - String(s[key]).length)),
            span('cm', '; '), span('xl-label xl-' + key, `${n}. ${label}`), span('cm', ` — ${text}`));

        $('#explainer-title').textContent = `${s.zone.replace(/\.$/, '') || 'example.com'}.zone — Start of Authority (SOA) Record`;
        $('#explainer-code').replaceChildren(
            span('n', s.zone), '   ', span('cm', 'IN'), '   ', span('k', 'SOA'), '   ', s.mname, ' ', s.rname, ' (',
            line('serial', 1, 'SERIAL ', 'zone version number (YYYYMMDDnn)'),
            line('refresh', 2, 'REFRESH', `normal sync check every ${fmtDur(s.refresh)}`),
            line('retry', 3, 'RETRY  ', `if the primary is down, retry every ${fmtDur(s.retry)}`),
            line('expire', 4, 'EXPIRE ', `stop answering after ${fmtDur(s.expire)} of failure`),
            line('minimum', 5, 'MINIMUM', `cache NXDOMAIN ("Not Found") for ${fmtDur(s.minimum)}`),
            ')');

        for (const { f, card, pill, body, hook } of fieldRefs) {
            const t = fieldText(f.key, s);
            pill.textContent = t.value;
            body.replaceChildren(
                el('p', {}, el('b', {}, 'What it does: '), ...t.what),
                el('p', {}, el('b', {}, 'The rule: '), ...t.rule));
            hook.textContent = '💡 Memory hook: ' + t.hook;
            if (f.key === 'serial') {
                $('[data-roll="a"]', card).textContent = s.serial;
                $('[data-roll="b"]', card).textContent = (s.serial + 1) % (MAX_U32 + 1);
            }
        }

        for (const [p, text] of [
            [lcRefs.refresh, `② REFRESH (${fmtDur(s.refresh)})`],
            [lcRefs.retry, `③ RETRY (hop every ${fmtDur(s.retry)})`],
            [lcRefs.expire, `④ EXPIRE (${fmtDur(s.expire)})`],
        ]) {
            const w = text.length * 6.6 + 24;
            p.text.textContent = text;
            p.rect.setAttribute('x', p.cx - w / 2);
            p.rect.setAttribute('width', w);
        }

        const ok = s.retry < s.refresh && s.refresh < s.expire;
        $('#golden-values').replaceChildren(
            el('span', { class: 't-retry' }, `(${fmtDur(s.retry)})`), ' < ',
            el('span', { class: 't-refresh' }, `(${fmtDur(s.refresh)})`), ' << ',
            el('span', { class: 't-expire' }, `(${fmtDur(s.expire)})`),
            el('span', { class: 'golden-status ' + (ok ? 'ok' : 'bad') }, ok ? '✓ holds' : '✗ broken'));
    }

    // ---------- Presets ----------
    function activePreset() {
        return PRESETS.find((p) => SOA_KEYS.every((k) => p.values[k] === state[k]));
    }

    function renderPresetList() {
        $('#preset-list').replaceChildren(...PRESETS.map((p) => {
            const v = p.values;
            return el('button', {
                type: 'button', class: 'preset', role: 'listitem', 'data-preset': p.id, 'aria-pressed': 'false',
                onclick: () => applyPreset(p),
            },
                el('span', { class: 'preset-name' }, p.name),
                el('span', { class: 'preset-desc' }, p.desc),
                el('span', { class: 'preset-values' }, `${v.refresh} ${v.retry} ${v.expire} ${v.minimum} · TTL ${v.ttl}`),
            );
        }));
    }

    function applyPreset(p) {
        Object.assign(state, p.values, p.load || {});
        render();
    }

    function renderPresetState() {
        const active = activePreset();
        for (const b of $$('.preset')) b.setAttribute('aria-pressed', String(active?.id === b.dataset.preset));
        $('#preset-note').textContent = active ? active.note : 'Custom values.';
    }

    // ---------- Outage simulation ----------
    function simulate(s) {
        const { refresh, retry, expire } = s;
        const a = s.outageStart;
        const end = s.outageStart + s.outageDuration;
        let horizon = (end + retry + refresh) * 1.05;
        if (s.showExpire) horizon = Math.max(horizon, (a + expire) * 1.08);

        const events = [{ t: 0, type: 'sync' }];
        const syncTimes = [0];
        let lastSync = 0, lastT = 0, next = refresh;
        let failing = false, firstFail = null, syncBeforeFail = 0, recovered = null, recoveredBy = null;
        let fails = 0, notified = false;
        let guard = 0;

        while (next <= horizon && guard++ < 100000) {
            if (s.notifyOnRecovery && !notified && end < next && end > lastT) {
                notified = true;
                events.push({ t: end, type: 'notify' });
                syncTimes.push(end);
                if (failing) { failing = false; recovered = end; recoveredBy = 'NOTIFY'; }
                lastSync = lastT = end;
                next = end + refresh;
                continue;
            }
            if (next >= a && next < end) {
                // Whole run of failed retries until the primary is back.
                const k = Math.ceil((end - next) / retry);
                events.push({ type: 'fails', t: next, step: retry, k });
                if (!failing) { failing = true; firstFail = next; syncBeforeFail = lastSync; }
                fails += k;
                lastT = next + (k - 1) * retry;
                next += k * retry;
            } else {
                events.push({ t: next, type: failing ? 'recover' : 'sync' });
                syncTimes.push(next);
                if (failing) { failing = false; recovered = next; recoveredBy = 'RETRY'; }
                lastSync = lastT = next;
                next += refresh;
            }
        }

        let expiredAt = null;
        if (firstFail !== null) {
            const exp = syncBeforeFail + expire;
            if (exp < (recovered ?? Infinity)) expiredAt = exp;
        }
        return { events, syncTimes, horizon, a, end, firstFail, syncBeforeFail, recovered, recoveredBy, expiredAt, fails };
    }

    function niceStep(horizon) {
        const steps = [60, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 172800, 604800, 1209600, 2419200];
        return steps.find((st) => horizon / st <= 8) || 2419200;
    }

    let tlCtx = null;

    function renderTimeline() {
        const s = state;
        const r = simulate(s);
        const W = 1000, H = 200, L = 16, R = 16, Y = 120;
        const x = (t) => L + (Math.min(t, r.horizon) / r.horizon) * (W - L - R);
        const g = [];
        const revealed = svg('g', { 'clip-path': 'url(#tl-reveal)' });

        // Outage band
        const ox1 = x(r.a), ox2 = x(r.end);
        g.push(svg('rect', { class: 'tl-outage', x: ox1, y: 44, width: Math.max(2, ox2 - ox1), height: 34, rx: 4 }));
        const outageLabel = `Primary down · ${fmtDur(s.outageDuration)}`;
        g.push(svg('text', {
            class: 'tl-label', x: Math.min(Math.max((ox1 + ox2) / 2, L + 80), W - R - 80), y: 34, 'text-anchor': 'middle',
        }, outageLabel));

        // Status segments
        const fresh1End = r.firstFail ?? r.horizon;
        const staleEnd = r.expiredAt ?? r.recovered ?? r.horizon;
        const segs = [['tl-fresh', 0, fresh1End]];
        if (r.firstFail !== null) {
            segs.push(['tl-stale', r.firstFail, staleEnd]);
            if (r.expiredAt !== null) segs.push(['tl-expired', r.expiredAt, r.recovered ?? r.horizon]);
            if (r.recovered !== null) segs.push(['tl-fresh', r.recovered, r.horizon]);
        }
        g.push(svg('rect', { class: 'tl-track', x: L, y: Y - 7, width: W - L - R, height: 14, rx: 7 }));
        g.push(revealed);
        for (const [cls, t1, t2] of segs) {
            if (t2 > t1) revealed.append(svg('rect', { class: cls, x: x(t1), y: Y - 7, width: Math.max(1, x(t2) - x(t1)), height: 14 }));
        }

        // Expire marker
        const expT = r.expiredAt ?? (s.showExpire ? (r.firstFail !== null ? r.syncBeforeFail : 0) + s.expire : null);
        if (expT !== null && expT <= r.horizon) {
            const ex = x(expT);
            revealed.append(svg('line', { class: 'tl-expire-line', x1: ex, x2: ex, y1: 86, y2: Y + 22 }));
            revealed.append(svg('text', { class: 'tl-expire-text', x: ex, y: 100, 'text-anchor': ex > W - 160 ? 'end' : 'start', dx: ex > W - 160 ? -6 : 6 },
                r.expiredAt !== null ? 'EXPIRED → SERVFAIL' : 'EXPIRE limit'));
        }

        // Events
        let lastFailX = -Infinity;
        for (const ev of r.events) {
            if (ev.type === 'fails') {
                for (let i = 0; i < ev.k; i++) {
                    const fx = x(ev.t + i * ev.step);
                    if (fx - lastFailX < 8) continue;
                    lastFailX = fx;
                    revealed.append(svg('line', { class: 'tl-fail', x1: fx, x2: fx, y1: Y - 13, y2: Y + 13 }));
                }
            } else if (ev.type === 'notify') {
                const nx = x(ev.t);
                revealed.append(svg('rect', { class: 'tl-notify', x: nx - 7, y: Y - 7, width: 14, height: 14, transform: `rotate(45 ${nx} ${Y})` }));
            } else {
                revealed.append(svg('circle', { class: ev.type === 'recover' ? 'tl-recover' : 'tl-sync', cx: x(ev.t), cy: Y, r: ev.type === 'recover' ? 8 : 6 }));
            }
        }

        // Axis
        const step = niceStep(r.horizon);
        g.push(svg('line', { class: 'tl-axis', x1: L, x2: W - R, y1: Y + 30, y2: Y + 30 }));
        for (let t = 0; t <= r.horizon; t += step) {
            const tx = x(t);
            g.push(svg('line', { class: 'tl-axis', x1: tx, x2: tx, y1: Y + 26, y2: Y + 34 }));
            g.push(svg('text', { x: tx, y: Y + 52, 'text-anchor': t === 0 ? 'start' : 'middle' }, t === 0 ? 'last sync' : '+' + fmtDur(t)));
        }

        const clip = svg('rect', { x: 0, y: 0, width: W, height: H });
        const head = svg('g', { class: 'tl-head' },
            svg('line', { x1: 0, x2: 0, y1: 22, y2: Y + 30 }),
            svg('path', { d: 'M -7 12 L 7 12 L 0 22 Z' }));
        g.push(head);

        const defs = svg('defs', {},
            svg('pattern', { id: 'tl-hatch', width: 8, height: 8, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
                svg('line', { class: 'tl-hatch-line', x1: 0, y1: 0, x2: 0, y2: 8 })),
            svg('clipPath', { id: 'tl-reveal' }, clip));

        const summary = timelineSummary(r);
        const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': summary.map((i) => i.text).join(' ') }, defs, g);
        $('#tl-svg').replaceChildren(root);
        $('#tl-summary').replaceChildren(...summary.map((i) => el('li', { class: i.cls || '' }, ...i.parts)));
        tlCtx = { r, x, clip, head };
        tlPlayer?.draw();
    }

    function tlFrame(p, playing) {
        if (!tlCtx) return;
        const { r, x, clip, head } = tlCtx;
        const t = p * r.horizon;
        const px = x(t);
        clip.setAttribute('width', px + 1);
        head.setAttribute('transform', `translate(${px} 0)`);
        head.style.display = p < 1 || playing ? '' : 'none';
        tlPlayer.clock.textContent = `t = +${fmtDur(t)} after last sync`;
        renderTlStatus(r, t);
    }

    function renderTlStatus(r, t) {
        const s = state;
        const up = !(t >= r.a && t < r.end);
        let sec = 'fresh';
        if (r.firstFail !== null && t >= r.firstFail && (r.recovered === null || t < r.recovered)) {
            sec = r.expiredAt !== null && t >= r.expiredAt ? 'expired' : 'stale';
        }
        let lastSync = 0;
        for (const st of r.syncTimes) { if (st <= t) lastSync = st; else break; }
        const level = { fresh: 'ok', stale: 'warn', expired: 'bad' }[sec];
        const chips = [
            ['Primary', up ? 'UP' : 'DOWN', up ? 'ok' : 'down'],
            ['Secondary', { fresh: 'In sync', stale: `Retrying every ${fmtDur(s.retry)}`, expired: 'Zone expired' }[sec], level],
            ['Answers to resolvers', { fresh: 'NOERROR', stale: 'NOERROR (unverified)', expired: 'SERVFAIL' }[sec], level],
            ['Last good sync', fmtDur(t - lastSync) + ' ago', ''],
            ['Expires in', sec === 'expired' ? '—' : fmtDur(lastSync + s.expire - t), sec === 'stale' ? 'warn' : ''],
        ];
        $('#tl-status').replaceChildren(...chips.map(([k, v, c]) =>
            el('div', { class: 'chip ' + c }, el('span', {}, k), el('b', {}, v))));
    }

    function timelineSummary(r) {
        const b = (t) => el('b', {}, t);
        const items = [];
        const add = (cls, ...parts) => items.push({ cls, parts, text: parts.map((p) => (p.textContent ?? p)).join('') });

        if (r.firstFail === null) {
            add('ok verdict', 'Outage fell between polls — secondaries never noticed.');
            return items;
        }
        add('', 'First failed poll ', b(fmtDur(r.firstFail - r.a)), ' after the primary went down; ', b(fmtNum(r.fails)), ' failed attempts every ', b(fmtDur(state.retry)), '.');
        if (r.recovered !== null) {
            add('', 'Secondaries resynced ', b(fmtDur(r.recovered - r.end)), ' after the primary came back (via ', r.recoveredBy, ').');
        }
        add('warn', 'Answers served without being able to verify freshness for ', b(fmtDur((r.expiredAt ?? r.recovered ?? r.horizon) - r.firstFail)), '.');
        if (r.expiredAt !== null) {
            add('bad verdict', 'Zone EXPIRED ', b(fmtDur(r.expiredAt - r.a)), ' into the outage — secondaries returned SERVFAIL for ',
                b(fmtDur((r.recovered ?? r.horizon) - r.expiredAt)), '. Raise EXPIRE or fix the primary faster.');
        } else {
            add('ok verdict', 'Zone never expired — ', b(fmtDur(r.syncBeforeFail + state.expire - r.end)), ' of EXPIRE headroom left when the primary returned.');
        }
        return items;
    }

    // ---------- Playback ----------
    let tlPlayer = null;
    let propPlayer = null;

    function createPlayer(root, { duration, initial, onFrame }) {
        const playBtn = $('[data-act="play"]', root);
        const scrub = $('[data-act="scrub"]', root);
        const speed = $('[data-act="speed"]', root);
        let p = initial, playing = false, last = 0, raf = 0;

        const label = () => {
            playBtn.textContent = playing ? 'Pause' : p >= 1 ? 'Replay' : 'Play';
            playBtn.setAttribute('aria-pressed', String(playing));
        };
        const draw = () => {
            scrub.value = String(Math.round(p * 1000));
            onFrame(p, playing);
        };
        const frame = (now) => {
            p = Math.min(1, p + ((now - last) / duration) * Number(speed.value));
            last = now;
            if (p >= 1) playing = false;
            draw();
            label();
            if (playing) raf = requestAnimationFrame(frame);
        };
        const play = () => {
            if (playing) return;
            if (p >= 1) p = 0;
            playing = true;
            last = performance.now();
            label();
            raf = requestAnimationFrame(frame);
        };
        const pause = () => {
            playing = false;
            cancelAnimationFrame(raf);
            label();
            draw();
        };

        playBtn.addEventListener('click', () => (playing ? pause() : play()));
        $('[data-act="reset"]', root).addEventListener('click', () => { pause(); p = 0; draw(); label(); });
        scrub.addEventListener('input', () => { pause(); p = Number(scrub.value) / 1000; draw(); label(); });
        label();

        return {
            play, draw,
            restart() { pause(); p = 0; play(); },
            clock: $('[data-act="clock"]', root),
        };
    }

    // ---------- Propagation ----------
    const PROP_RESOLVERS = 8;
    const RING = 2 * Math.PI * 10;
    const OLD_IP = '192.0.2.10';
    const NEW_IP = '198.51.100.20';
    let propSeed = 7;
    let propCtx = null;

    function mulberry32(seed) {
        let a = seed >>> 0;
        return () => {
            a = (a + 0x6D2B79F5) >>> 0;
            let t = a;
            t = Math.imul(t ^ (t >>> 15), t | 1);
            t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
    }

    function simulateProp(s, seed) {
        const rnd = mulberry32(seed);
        const ttl = s.propScenario === 'create' ? negTtl(s) : s.ttl;
        const secs = [];
        for (let i = 0; i < Math.min(s.secondaries, 4); i++) {
            // NOTIFY: query + IXFR within seconds; otherwise the change waits for each secondary's next poll.
            secs.push({ sync: s.notify ? 1 + rnd() * 2 : rnd() * s.refresh });
        }
        const ns = secs.map((sec, i) => ({ kind: 'sec', i, sync: sec.sync }));
        if (s.mode === 'public') ns.unshift({ kind: 'primary', sync: 0 });

        const resolvers = [];
        for (let j = 0; j < PROP_RESOLVERS; j++) {
            const fetches = [];
            let t = rnd() * ttl;
            for (let guard = 0; guard < 2000; guard++) {
                const k = Math.floor(rnd() * ns.length);
                const fresh = t >= ns[k].sync;
                fetches.push({ t, ns: k, fresh });
                if (fresh) break;
                t += Math.max(ttl, 1);
            }
            resolvers.push({ fetches, done: fetches[fetches.length - 1].t });
        }
        const syncs = secs.map((x) => x.sync);
        const done = Math.max(...resolvers.map((r) => r.done));
        return {
            ttl, secs, ns, resolvers, done,
            firstSync: Math.min(...syncs),
            lastSync: Math.max(...syncs),
            horizon: Math.max(done, ...syncs, 10) * 1.08,
            staleRefetches: resolvers.reduce((n, r) => n + r.fetches.filter((f) => !f.fresh).length, 0),
        };
    }

    function renderPropagation() {
        const s = state;
        const sim = simulateProp(s, propSeed);
        const W = 1000, H = 420, PX = 110, PW = 210, SX = 440, RX = 760;
        const pEdge = PX + PW / 2;
        const oldAns = s.propScenario === 'create' ? 'NXDOMAIN' : OLD_IP;

        const node = (x, y, w, h, cls, title, sub) => {
            const subText = svg('text', { class: 'p-sub', y: 15, 'text-anchor': 'middle' }, sub || '');
            const grp = svg('g', { class: 'p-node ' + cls, transform: `translate(${x} ${y})` },
                svg('rect', { x: -w / 2, y: -h / 2, width: w, height: h, rx: 10 }),
                svg('text', { class: 'p-title', y: -3, 'text-anchor': 'middle' }, title), subText);
            return { grp, sub: subText };
        };

        const links = svg('g', { class: 'p-links' });
        const nodes = svg('g');
        const packets = svg('g');

        const primaryY = s.mode === 'internal' ? 150 : H / 2;
        const primaryTitle = { hidden: 'Primary (hidden)', public: 'Primary (public)', internal: 'Primary + resolver' }[s.mode];
        const primary = node(PX, primaryY, PW, 56, 'p-primary is-new', primaryTitle, `edited → serial ${(s.serial + 1) % (MAX_U32 + 1)}`);
        nodes.append(primary.grp);
        if (s.mode === 'internal') {
            links.append(svg('line', { x1: PX, y1: primaryY + 28, x2: PX, y2: 272 }));
            nodes.append(node(PX, 300, PW, 56, 'p-internal is-new', 'Internal clients', `get ${NEW_IP} at t=0`).grp);
        }

        const n = sim.secs.length;
        const secPos = sim.secs.map((_, i) => [SX, H / 2 + (i - (n - 1) / 2) * 90]);
        const secs = secPos.map(([x, y], i) => {
            links.append(svg('line', { x1: pEdge, y1: primaryY, x2: x - 75, y2: y }));
            const nd = node(x, y, 150, 52, 'p-secondary', `Secondary ${i + 1}`, '');
            nodes.append(nd.grp);
            return nd;
        });
        if (s.secondaries > n) {
            nodes.append(svg('text', { class: 'p-note', x: SX, y: H - 8, 'text-anchor': 'middle' }, `showing ${n} of ${s.secondaries} secondaries`));
        }

        const resY = (j) => 26 + j * 52;
        const res = sim.resolvers.map((_, j) => {
            const ring = svg('circle', { class: 'p-ring', cx: -46, cy: 0, r: 10, 'stroke-dasharray': RING.toFixed(2), transform: 'rotate(-90 -46 0)' });
            const answer = svg('text', { class: 'p-answer', x: 72, y: 5 });
            const grp = svg('g', { class: 'p-node p-resolver', transform: `translate(${RX} ${resY(j)})` },
                svg('rect', { x: -62, y: -17, width: 124, height: 34, rx: 8 }),
                svg('circle', { class: 'p-ring-bg', cx: -46, cy: 0, r: 10 }), ring,
                svg('text', { class: 'p-title', x: 8, y: 5, 'text-anchor': 'middle' }, `Resolver ${j + 1}`), answer);
            nodes.append(grp);
            return { grp, ring, answer };
        });

        propCtx = {
            sim, primary, secs, res, packets, oldAns,
            primaryPos: [pEdge, primaryY],
            secIn: secPos.map(([x, y]) => [x - 75, y]),
            nsOut: sim.ns.map((x) => (x.kind === 'primary' ? [pEdge, primaryY] : [SX + 75, secPos[x.i][1]])),
            resIn: sim.resolvers.map((_, j) => [RX - 62, resY(j)]),
        };
        $('#prop-svg').replaceChildren(svg('svg', {
            viewBox: `0 0 ${W} ${H}`, role: 'img',
            'aria-label': 'Animation of a DNS change travelling from the primary to secondaries and resolver caches',
        }, links, nodes, packets));
        renderPropSummary(sim);
        propPlayer?.draw();
    }

    function propFrame(p) {
        if (!propCtx) return;
        const c = propCtx, sim = c.sim, s = state;
        const t = p * sim.horizon;
        const d = sim.horizon * 0.04;

        c.primary.grp.classList.toggle('flash', t < d);
        sim.secs.forEach((sec, i) => {
            const on = t >= sec.sync;
            c.secs[i].grp.classList.toggle('is-new', on);
            c.secs[i].sub.textContent = `serial ${on ? (s.serial + 1) % (MAX_U32 + 1) : s.serial}`;
        });

        let nNew = 0;
        sim.resolvers.forEach((r, j) => {
            let cur = null, next = null;
            for (const f of r.fetches) {
                if (f.t <= t) cur = f;
                else { next = f; break; }
            }
            const isNew = !!cur && cur.fresh;
            if (isNew) nNew++;
            const ref = c.res[j];
            ref.grp.classList.toggle('is-new', isNew);
            ref.answer.textContent = isNew ? NEW_IP : c.oldAns;
            const frac = !isNew && next && sim.ttl > 0 ? Math.min(1, (next.t - t) / sim.ttl) : 0;
            ref.ring.setAttribute('stroke-dashoffset', (RING * (1 - frac)).toFixed(2));
        });

        const pk = [];
        const move = (from, to, t0, t1, cls) => {
            if (t1 <= t0 || t < t0 || t > t1) return;
            const f = (t - t0) / (t1 - t0);
            pk.push(svg('circle', { class: 'pk ' + cls, cx: from[0] + (to[0] - from[0]) * f, cy: from[1] + (to[1] - from[1]) * f, r: 6 }));
        };
        sim.secs.forEach((sec, i) => {
            if (s.notify) {
                move(c.primaryPos, c.secIn[i], 0, d, 'pk-notify');
                move(c.primaryPos, c.secIn[i], d * 0.5, d * 1.5, 'pk-xfr');
            } else {
                const q0 = Math.max(0, sec.sync - d);
                const mid = (q0 + sec.sync) / 2;
                move(c.secIn[i], c.primaryPos, q0, mid, 'pk-poll');
                move(c.primaryPos, c.secIn[i], mid, sec.sync, 'pk-xfr');
            }
        });
        sim.resolvers.forEach((r, j) => {
            for (const f of r.fetches) move(c.nsOut[f.ns], c.resIn[j], Math.max(0, f.t - d), f.t, f.fresh ? 'pk-new' : 'pk-old');
        });
        c.packets.replaceChildren(...pk);

        $('#prop-bar').style.width = `${(nNew / sim.resolvers.length) * 100}%`;
        $('#prop-pct').textContent = `${nNew} / ${sim.resolvers.length} resolvers serve the new answer`;
        propPlayer.clock.textContent = `t = +${fmtDur(t)}`;
    }

    function renderPropSummary(sim) {
        const s = state;
        const b = (t) => el('b', {}, t);
        const items = [];
        if (s.notify) {
            items.push(['ok', ['Secondaries received NOTIFY and transferred the change within ', b('~' + fmtDur(sim.lastSync)), '.']]);
        } else {
            items.push(['warn', ['Without NOTIFY each secondary picked the change up at its next REFRESH poll: after ',
                b(fmtDur(sim.firstSync)), '–', b(fmtDur(sim.lastSync)), ' (worst case ', b(fmtDur(s.refresh)), ').']]);
        }
        items.push(['', ['Last resolver switched at ', b('+' + fmtDur(sim.done)), '. Worst case = sync + ',
            s.propScenario === 'create' ? 'negative TTL' : '$TTL', ' = ', b(fmtDur((s.notify ? 3 : s.refresh) + sim.ttl)), '.']]);
        if (sim.staleRefetches > 0) {
            items.push(['warn', [b(String(sim.staleRefetches)), ` time${sim.staleRefetches > 1 ? 's' : ''} a resolver's cache expired, it asked a secondary that had not synced yet, and cached the OLD answer for another `, b(fmtDur(sim.ttl)), '.']]);
        }
        if (s.propScenario === 'create') {
            items.push(['', ['Each resolver here asked for the name before it existed, so it holds NXDOMAIN for min(SOA TTL, MINIMUM) = ', b(fmtDur(sim.ttl)), '.']]);
        }
        if (s.mode === 'internal') {
            items.push(['ok', ['Internal clients of the primary saw the change at ', b('t = 0'), ' — authoritative data, no cache. The internet waits longer: the classic "works for me".']]);
        } else if (s.mode === 'public') {
            items.push(['', ['Resolvers that happen to ask the public primary get the new answer immediately.']]);
        }
        $('#prop-summary').replaceChildren(...items.map(([cls, parts]) => el('li', { class: cls }, ...parts)));
    }

    // ---------- Resolver limits ----------
    const RESOLVER_CAPS = [
        { name: 'BIND 9', pos: 604800, posOpt: 'max-cache-ttl', neg: 10800, negOpt: 'max-ncache-ttl' },
        { name: 'Unbound', pos: 86400, posOpt: 'cache-max-ttl', neg: 3600, negOpt: 'cache-max-negative-ttl' },
        { name: 'PowerDNS Recursor', pos: 86400, posOpt: 'max-cache-ttl', neg: 3600, negOpt: 'max-negative-ttl' },
        { name: 'Windows DNS Server', pos: 86400, posOpt: 'MaxCacheTtl', neg: 900, negOpt: 'MaxNegativeCacheTtl' },
    ];
    const LIM_MAX = 2419200;
    const limScale = (v) => (Math.log1p(Math.max(0, v)) / Math.log1p(LIM_MAX)) * 100;
    let limRefs = [];

    function buildLimits() {
        const groups = [
            { key: 'neg', title: 'How long NXDOMAIN is cached', cap: 'neg', opt: 'negOpt', c: 'minimum' },
            { key: 'pos', title: 'How long positive answers are cached', cap: 'pos', opt: 'posOpt', c: 'ttl' },
        ];
        limRefs = groups.map((g) => {
            const published = el('span', { class: 'lim-published' });
            const summary = el('p', { class: 'lim-summary' });
            const rows = RESOLVER_CAPS.map((r) => {
                const ghost = el('div', { class: 'lim-ghost' });
                const fill = el('div', { class: 'lim-fill' });
                const value = el('span', { class: 'lim-value' });
                const row = el('div', { class: 'lim-row' },
                    el('div', { class: 'lim-name' }, r.name, el('code', {}, `${r[g.opt]} ${fmtDur(r[g.cap])}`)),
                    el('div', { class: 'lim-track' }, ghost, fill,
                        el('div', { class: 'lim-cap', style: `left:${limScale(r[g.cap])}%`, title: `${r[g.opt]} = ${fmtDur(r[g.cap])}` })),
                    value);
                return { r, row, ghost, fill, value };
            });
            const axis = el('div', { class: 'lim-row lim-axis-row', 'aria-hidden': 'true' }, el('div'),
                el('div', { class: 'lim-axis' }, [[1, '1s'], [60, '1m'], [3600, '1h'], [86400, '1d'], [604800, '1w'], [LIM_MAX, '4w']]
                    .map(([v, l]) => el('span', { style: `left:${limScale(v)}%` }, l))),
                el('span'));
            $('#limits-out').append(el('div', { class: `lim-group c-${g.c}` },
                el('div', { class: 'lim-head' }, el('h4', {}, g.title), published),
                rows.map((x) => x.row), axis, summary));
            return { g, published, summary, rows };
        });
    }

    function renderLimits() {
        const s = state;
        for (const { g, published, summary, rows } of limRefs) {
            const v = g.key === 'neg' ? negTtl(s) : s.ttl;
            published.textContent = g.key === 'neg'
                ? `You publish min(SOA TTL ${fmtDur(s.ttl)}, MINIMUM ${fmtDur(s.minimum)}) = ${fmtDur(v)}`
                : `You publish $TTL ${fmtDur(v)}`;
            const effs = rows.map(({ r, ghost, fill, value }) => {
                const cap = r[g.cap];
                const eff = Math.min(v, cap);
                ghost.style.width = `${limScale(v)}%`;
                fill.style.width = `${limScale(eff)}%`;
                value.replaceChildren(fmtDur(eff), v > cap ? el('span', { class: 'lim-tag' }, 'capped') : '');
                return eff;
            });
            const caps = rows.map((x) => x.r[g.cap]);
            const lo = fmtDur(Math.min(...effs)), hi = fmtDur(Math.max(...effs));
            if (v > Math.max(...caps)) {
                summary.textContent = `Above every cap: resolvers keep it only ${lo}–${hi}. Raising it further changes nothing.`;
            } else if (v > Math.min(...caps)) {
                summary.textContent = `Partly capped: effective ${lo}–${hi} depending on the resolver.`;
            } else {
                summary.textContent = 'Below every cap: all these resolvers honor your value.';
            }
        }
    }

    // ---------- Load ----------
    function cachedRate(q, resolvers, names, ttl) {
        if (q <= 0) return 0;
        const lambda = q / (resolvers * names);
        return q / (1 + lambda * ttl);
    }

    function computeLoad(s) {
        const S = s.secondaries, Z = s.zones, C = s.changesPerDay;
        const neg = negTtl(s);

        const existing = cachedRate(s.qExisting, s.resolvers, s.nExisting, s.ttl);
        const nx = cachedRate(s.qNx, s.resolvers, s.nNx, neg);
        const random = s.dnssec ? cachedRate(s.qRandom, s.resolvers, s.zoneRecords, neg) : s.qRandom;
        const total = existing + nx + random;

        const nsCount = s.mode === 'public' ? S + 1 : S;
        const perNs = total / nsCount;

        const windows = DAY / s.refresh;
        // Without NOTIFY, all changes inside one REFRESH window ride on one transfer.
        const xfrPerZonePerDay = s.notify ? C : windows * (1 - Math.exp(-C / windows));
        const xfrPerDay = S * Z * xfrPerZonePerDay;
        const changesPerXfr = xfrPerZonePerDay > 0 ? Math.max(1, C / xfrPerZonePerDay) : 0;
        const xfrBytes = s.xfr === 'axfr'
            ? s.zoneRecords * s.recordBytes
            : (2 * changesPerXfr * s.recordsPerChange + 4) * s.recordBytes;

        const soaPolls = S * Z * windows;
        const notifies = s.notify ? S * Z * C : 0;
        const syncMsgs = soaPolls + notifies + xfrPerDay;
        const internalQps = s.mode === 'internal' ? s.internalQps : 0;
        const internalAuth = (internalQps * s.internalOwnPct) / 100;

        return {
            existing, nx, random, total, nsCount, perNs, neg,
            soaPolls, notifies, xfrPerDay, xfrBytes,
            xfrBytesPerDay: xfrPerDay * xfrBytes,
            retryPolls: S * Z * DAY / s.retry,
            primaryQps: (s.mode === 'public' ? perNs : 0) + internalQps + syncMsgs / DAY,
            primaryPublic: s.mode === 'public' ? perNs : 0,
            internalQps, internalAuth,
            internalRec: internalQps - internalAuth,
            syncMsgs,
        };
    }

    function renderTopology(r) {
        const s = state;
        const shown = Math.min(s.secondaries, 4);
        const ns = [];
        if (s.mode === 'public') ns.push(el('span', { class: 'node node-primary' }, 'Primary'));
        for (let i = 0; i < shown; i++) ns.push(el('span', { class: 'node node-secondary' }, `Secondary ${i + 1}`));
        if (s.secondaries > shown) ns.push(el('span', { class: 'node node-more' }, `+${s.secondaries - shown} more`));

        // Faster dash movement = more traffic on that link.
        const flow = (label, qps, back) => el('div', { class: 'arrow flowing' + (back ? ' back' : '') }, label,
            el('span', { class: 'flow', style: `--dur:${Math.max(0.25, 2.6 - Math.log10(1 + qps) * 0.6).toFixed(2)}s` }));

        const cols = [
            el('div', { class: 'topo-col' }, el('span', { class: 'topo-col-title' }, 'Resolvers'),
                el('span', { class: 'node node-resolver' }, `${fmtNum(s.resolvers)} caches`)),
            flow(`${fmtNum(r.total)} q/s`, r.total, false),
            el('div', { class: 'topo-col' }, el('span', { class: 'topo-col-title' }, 'NS set (public)'), el('div', { class: 'topo-ns' }, ns)),
        ];
        if (s.mode !== 'public') {
            cols.push(
                flow('NOTIFY / XFR', r.syncMsgs / DAY, true),
                el('div', { class: 'topo-col' }, el('span', { class: 'topo-col-title' }, s.mode === 'internal' ? 'Hidden + resolver' : 'Hidden'),
                    el('span', { class: 'node node-primary' }, 'Primary')),
            );
        }
        if (s.mode === 'internal') {
            cols.push(
                flow(`${fmtNum(r.internalQps)} q/s`, r.internalQps, true),
                el('div', { class: 'topo-col' }, el('span', { class: 'topo-col-title' }, 'Your network'),
                    el('span', { class: 'node node-internal' }, 'Internal clients')),
            );
        }
        $('#topology').replaceChildren(...cols);
    }

    function renderLoad() {
        const s = state;
        const r = computeLoad(s);

        const cats = [
            { c: 'refresh', label: 'Existing names', q: s.qExisting, a: r.existing, note: `cached for $TTL ${fmtDur(s.ttl)}` },
            { c: 'minimum', label: 'Non-existing names (NXDOMAIN)', q: s.qNx, a: r.nx, note: `negative TTL ${fmtDur(r.neg)}` },
            {
                c: 'expire', label: 'Random subdomains', q: s.qRandom, a: r.random,
                note: s.dnssec ? `NSEC ranges cached for ${fmtDur(r.neg)}` : 'no cache hits possible'
            },
        ];
        const max = Math.max(...cats.map((c) => c.q), 1e-9);
        const bars = cats.map((c) => {
            const hit = c.q > 0 ? (1 - c.a / c.q) * 100 : 0;
            return el('div', { class: `c-${c.c}` },
                el('div', { class: 'bar-row-title' }, el('span', {}, c.label), el('span', {}, `${fmtNum(hit)}% cache hit`)),
                el('div', { class: 'bar', title: 'Light: queries at resolvers · Solid: queries reaching authoritative servers' },
                    el('div', { class: 'bar-fill', style: `width:${(c.q / max) * 100}%` }),
                    el('div', { class: 'bar-fill auth', style: `width:${(c.a / max) * 100}%` }),
                    el('div', { class: 'bar-text' }, `${fmtNum(c.a)} / ${fmtNum(c.q)} q/s reach authoritative`)),
                el('div', { class: 'bar-note' }, c.note),
            );
        });
        bars.push(el('p', { class: 'hint' }, 'Total to authoritative servers: ', el('b', {}, fmtNum(r.total) + ' q/s'),
            ` (${fmtNum(r.total * DAY)} /day), spread over ${r.nsCount} nameserver${r.nsCount > 1 ? 's' : ''}.`));
        $('#load-traffic').replaceChildren(...bars);

        const perSecondarySync = r.syncMsgs / s.secondaries;
        const roles = { hidden: 'hidden', public: 'public', internal: 'hidden + resolver' };
        const rows = [
            ['Primary', roles[s.mode], r.primaryPublic, r.internalQps, r.syncMsgs, r.primaryQps],
            [`Each secondary (×${s.secondaries})`, 'public', r.perNs, 0, perSecondarySync, r.perNs + perSecondarySync / DAY],
        ];
        $('#load-servers').replaceChildren(
            el('thead', {}, el('tr', {}, ['Server', 'Role', 'Resolver q/s', 'Internal q/s', 'Sync msg/day', 'Total q/s'].map((h) => el('th', { scope: 'col' }, h)))),
            el('tbody', {}, rows.map((row) => el('tr', {},
                el('td', {}, row[0]), el('td', {}, row[1]), ...row.slice(2).map((v) => el('td', {}, fmtNum(v)))))),
        );

        const b = (t) => el('b', {}, t);
        const sync = [
            ['', ['SOA polls from secondaries: ', b(fmtNum(r.soaPolls)), ' /day']],
            ['', ['NOTIFY messages: ', b(fmtNum(r.notifies)), ' /day', s.notify ? '' : ' (disabled)']],
            ['', [`${s.xfr.toUpperCase()} transfers: `, b(fmtNum(r.xfrPerDay)), ' /day × ≈', b(fmtBytes(r.xfrBytes)), ' = ', b(fmtBytes(r.xfrBytesPerDay)), ' /day']],
            ['warn', ['While the primary is unreachable, secondaries poll ', b(fmtNum(r.retryPolls)), ' /day (every RETRY).']],
        ];
        if (!s.notify && s.changesPerDay > DAY / s.refresh) {
            sync.push(['warn', ['More changes than REFRESH windows per day: secondaries lag up to ', b(fmtDur(s.refresh)), '. Enable NOTIFY.']]);
        }
        if (s.mode === 'hidden') {
            sync.push(['ok', ['Hidden primary: shielded from resolver traffic and attacks. Restrict zone transfers with ACLs/TSIG; use ', el('code', {}, 'also-notify'), ' for any secondary not listed in NS.']]);
        } else if (s.mode === 'public') {
            sync.push(['warn', ['Public primary takes ', b(fmtNum(r.primaryPublic)), ' q/s of resolver traffic plus sync duties; an attack on it can delay zone updates.']]);
        } else {
            sync.push(['', ['Internal clients: ', b(fmtNum(r.internalAuth)), ' q/s answered from zone data, ', b(fmtNum(r.internalRec)), ' q/s recursion to the internet.']]);
            sync.push(['warn', ['Internal clients see changes instantly (no cache in between) while the internet waits for sync + TTL — expect "works for me" reports.']]);
            sync.push(['warn', ['Authoritative and recursive roles share one box: recursion spikes, cache-poisoning attempts or resolver bugs can hurt your zone master. Restrict ',
                el('code', {}, 'allow-recursion'), ' to your networks and never expose it as an open resolver.']]);
        }
        $('#load-sync').replaceChildren(...sync.map(([cls, parts]) => el('li', { class: cls }, ...parts)));

        renderTopology(r);
    }

    // ---------- URL hash ----------
    let hashTimer = null;
    function writeHash() {
        clearTimeout(hashTimer);
        hashTimer = setTimeout(() => {
            const p = new URLSearchParams();
            for (const [k, v] of Object.entries(state)) {
                if (v !== DEFAULTS[k]) p.set(k, typeof v === 'boolean' ? (v ? '1' : '0') : String(v));
            }
            const str = p.toString();
            history.replaceState(null, '', str ? '#' + str : location.pathname + location.search);
        }, 250);
    }

    function readHash() {
        const p = new URLSearchParams(location.hash.slice(1));
        for (const [k, raw] of p) {
            if (!(k in DEFAULTS)) continue;
            const def = DEFAULTS[k];
            if (typeof def === 'boolean') state[k] = raw === '1';
            else if (typeof def === 'number') {
                const n = Number(raw);
                if (Number.isFinite(n) && n >= 0 && n <= MAX_U32) state[k] = n;
            } else if (k === 'mode') {
                if (['hidden', 'public', 'internal'].includes(raw)) state[k] = raw;
            } else if (k === 'propScenario') {
                if (raw === 'change' || raw === 'create') state[k] = raw;
            } else if (k === 'xfr') {
                if (raw === 'ixfr' || raw === 'axfr') state[k] = raw;
            } else {
                state[k] = raw.slice(0, 255);
            }
        }
        if (state.secondaries < 1) state.secondaries = 1;
        for (const k of ['refresh', 'retry', 'resolvers', 'nExisting', 'nNx', 'zoneRecords', 'zones']) {
            if (state[k] < 1) state[k] = DEFAULTS[k];
        }
    }

    // ---------- Theme ----------
    const THEME_KEY = 'dns-soa-theme';
    const darkQuery = matchMedia('(prefers-color-scheme: dark)');

    function storedTheme() {
        try { return localStorage.getItem(THEME_KEY); } catch { return null; }
    }

    function applyTheme(theme) {
        const root = document.documentElement;
        if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
        else delete root.dataset.theme;
        const effective = root.dataset.theme || (darkQuery.matches ? 'dark' : 'light');
        root.dataset.effectiveTheme = effective;
        $('#theme-toggle').setAttribute('aria-label', `Switch to ${effective === 'dark' ? 'light' : 'dark'} theme`);
    }

    function initTheme() {
        applyTheme(storedTheme());
        darkQuery.addEventListener('change', () => applyTheme(storedTheme()));
        $('#theme-toggle').addEventListener('click', () => {
            const next = document.documentElement.dataset.effectiveTheme === 'dark' ? 'light' : 'dark';
            try { localStorage.setItem(THEME_KEY, next); } catch { /* storage unavailable */ }
            applyTheme(next);
        });
    }

    // ---------- Misc UI ----------
    let toastTimer = null;
    function toast(msg) {
        const t = $('#toast');
        t.textContent = msg;
        t.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
    }

    async function copyText(text, msg) {
        try {
            await navigator.clipboard.writeText(text);
            toast(msg);
        } catch {
            toast('Copy failed — select and copy manually');
        }
    }

    async function lookupSoa(name) {
        const endpoints = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve'];
        let lastErr;
        for (const base of endpoints) {
            try {
                const res = await fetch(`${base}?name=${encodeURIComponent(name)}&type=SOA`, { headers: { accept: 'application/dns-json' } });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                const json = await res.json();
                const rr = (json.Answer || []).find((a) => a.type === 6) || (json.Authority || []).find((a) => a.type === 6);
                if (!rr) throw new Error('no SOA record in response');
                const parts = String(rr.data).trim().split(/\s+/);
                if (parts.length < 7) throw new Error('unexpected SOA format');
                const nums = parts.slice(2, 7).map(Number);
                if (!nums.every((n) => Number.isInteger(n) && n >= 0 && n <= MAX_U32)) throw new Error('invalid SOA numbers');
                const zone = String(rr.name).endsWith('.') ? rr.name : rr.name + '.';
                return { zone, ttl: Number(rr.TTL) || 0, mname: parts[0], rname: parts[1], nums, viaAuthority: !(json.Answer || []).some((a) => a.type === 6) };
            } catch (e) {
                lastErr = e;
            }
        }
        throw lastErr;
    }

    function initActions() {
        $('#share').addEventListener('click', () => {
            clearTimeout(hashTimer);
            writeHash();
            setTimeout(() => copyText(location.href, 'Share link copied'), 300);
        });

        for (const b of $$('[data-copy]')) {
            b.addEventListener('click', () => copyText($('#' + b.dataset.copy).textContent, 'Copied to clipboard'));
        }

        $('#serial-bump').addEventListener('click', () => {
            const base = todaySerialBase();
            set('serial', state.serial >= base ? (state.serial + 1) % (MAX_U32 + 1) : base);
        });
        $('#serial-unix').addEventListener('click', () => set('serial', Math.floor(Date.now() / 1000)));

        $('#lookup-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const status = $('#lookup-status');
            const name = $('#lookup-name').value.trim().replace(/\.$/, '');
            status.classList.remove('error');
            if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)*$/i.test(name) || name.length > 253) {
                status.textContent = 'Enter a valid domain name, e.g. example.org';
                status.classList.add('error');
                return;
            }
            status.textContent = 'Looking up…';
            try {
                const r = await lookupSoa(name);
                const [serial, refresh, retry, expire, minimum] = r.nums;
                Object.assign(state, { zone: r.zone, mname: r.mname, rname: r.rname, serial, refresh, retry, expire, minimum });
                if (r.ttl > 0) state.ttl = r.ttl;
                render();
                status.textContent = `Loaded SOA of ${r.zone}${r.viaAuthority ? ` (the zone containing ${name})` : ''}.`;
            } catch (err) {
                status.textContent = `Lookup failed: ${err.message}`;
                status.classList.add('error');
            }
        });
    }

    // ---------- Foldable sections ----------
    const FOLD_KEY = 'dns-soa-folded';
    const folded = (() => {
        try { return new Set(JSON.parse(localStorage.getItem(FOLD_KEY) || '[]')); } catch { return new Set(); }
    })();

    function setFolded(sec, isFolded, persist = true) {
        sec.classList.toggle('collapsed', isFolded);
        $('.card-body', sec).hidden = isFolded;
        $('.fold-btn', sec).setAttribute('aria-expanded', String(!isFolded));
        if (isFolded) folded.add(sec.id);
        else folded.delete(sec.id);
        if (persist) {
            try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded])); } catch { /* storage unavailable */ }
        }
    }

    function revealTarget(target) {
        const sec = target.closest('main > section.card');
        if (sec?.classList.contains('collapsed')) setFolded(sec, false);
        const isField = target.matches('input, select');
        target.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: isField ? 'center' : 'start' });
        if (isField) target.focus({ preventScroll: true });
    }

    function initFolding() {
        const sections = $$('main > section.card');
        for (const sec of sections) {
            const head = $('.card-head', sec);
            const h2 = $('h2', head);
            const body = el('div', { class: 'card-body', id: sec.id + '-body' });
            for (const child of [...sec.children]) if (child !== head) body.append(child);
            sec.append(body);
            const btn = el('button', { type: 'button', class: 'fold-btn', 'aria-expanded': 'true', 'aria-controls': body.id },
                el('span', { class: 'sec-num', 'aria-hidden': 'true' }), el('span', {}, h2.textContent),
                el('span', { class: 'chev', 'aria-hidden': 'true' }));
            h2.replaceChildren(btn);
            btn.addEventListener('click', () => setFolded(sec, !sec.classList.contains('collapsed')));
            if (folded.has(sec.id)) setFolded(sec, true, false);
        }
        $('#collapse-all').addEventListener('click', () => sections.forEach((s) => setFolded(s, true)));
        $('#expand-all').addEventListener('click', () => sections.forEach((s) => setFolded(s, false)));

        // In-page links must not clobber the state stored in the URL hash.
        document.addEventListener('click', (e) => {
            const a = e.target.closest('a[href^="#"]');
            const target = a && document.getElementById(a.getAttribute('href').slice(1));
            if (!target) return;
            e.preventDefault();
            revealTarget(target);
        });
    }

    // ---------- Main ----------
    function render() {
        for (const u of updaters) u();
        for (const g of $$('[data-show-mode]')) g.hidden = g.dataset.showMode !== state.mode;
        renderExplainer();
        renderRecord();
        renderMetrics();
        renderChecks();
        renderPresetState();
        renderPropagation();
        renderTimeline();
        renderLimits();
        renderLoad();
        writeHash();
    }

    function init() {
        readHash();
        initTheme();
        initFolding();

        $('#ttl-field').append(durationField({ key: 'ttl', cls: 'ttl', label: '$TTL — default record TTL (also the SOA record TTL)', min: 0, max: 604800 }));
        $('#soa-fields').append(
            durationField({
                key: 'refresh', n: 2, cls: 'refresh', label: 'REFRESH', min: 1, max: 4838400,
                hint: 'How often secondaries ask the primary: "is your SERIAL higher than mine?"'
            }),
            durationField({
                key: 'retry', n: 3, cls: 'retry', label: 'RETRY', min: 1, max: 2419200,
                hint: 'Poll interval after a failed refresh, until the primary answers again.'
            }),
            durationField({
                key: 'expire', n: 4, cls: 'expire', label: 'EXPIRE', min: 60, max: 7257600,
                hint: 'If the primary is unreachable this long, secondaries stop answering (SERVFAIL).'
            }),
            durationField({
                key: 'minimum', n: 5, cls: 'minimum', label: 'MINIMUM', min: 0, max: 604800,
                hint: 'Negative-caching TTL (RFC 2308): how long resolvers remember NXDOMAIN.'
            }),
        );
        $('#outage-start-field').append(durationField({ key: 'outageStart', cls: 'retry', label: 'Primary goes down after last sync', min: 0, max: 7257600 }));
        $('#outage-duration-field').append(durationField({ key: 'outageDuration', cls: 'expire', label: 'Outage duration', min: 1, max: 7257600 }));

        renderPresetList();
        buildExplainer();
        buildLimits();
        bindControls();
        initActions();
        tlPlayer = createPlayer($('#tl-player'), { duration: 10000, initial: 1, onFrame: tlFrame });
        propPlayer = createPlayer($('#prop-player'), { duration: 12000, initial: 0, onFrame: propFrame });
        $('#prop-reroll').addEventListener('click', () => {
            propSeed = Math.floor(Math.random() * MAX_U32);
            renderPropagation();
            propPlayer.restart();
        });
        render();

        if (!reducedMotion && 'IntersectionObserver' in window) {
            const io = new IntersectionObserver((entries) => {
                if (!entries.some((e) => e.isIntersecting)) return;
                propPlayer.play();
                io.disconnect();
            }, { threshold: 0.5 });
            io.observe($('#prop-svg'));
        }

        window.addEventListener('hashchange', () => {
            if (!location.hash) return;
            readHash();
            render();
        });
    }

    init();
})();
