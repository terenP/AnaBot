'use strict';
/**
 * AutoBot.js – Silnik bota Mineflayer (AnaBot Commercial)
 *
 * Obsługa:
 *  - Połączenie z serwerem MC (offline auth)
 *  - Automatyczne logowanie AuthMe
 *  - Tryb "stay" – bot stoi w miejscu z anti-AFK (skoki, rozglądanie, machanie)
 *  - Tryb oszczędzania energii (power save)
 *  - Akceptacja TPA
 *  - Watchdog (auto-reconnect przy braku pakietów)
 */
const mineflayer = require('mineflayer');
const { EventEmitter } = require('events');

const rand = (min, max) => min + Math.random() * (max - min);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- Helpers ---
const stripCodes = (s) => String(s).replace(/§[0-9a-fk-or]/gi, '');

function flattenText(v) {
    if (v == null) return '';
    if (typeof v === 'string') {
        const t = v.trim();
        if (t.startsWith('{') || t.startsWith('[') || t.startsWith('"')) {
            try { return flattenText(JSON.parse(t)); } catch (_) {}
        }
        return stripCodes(v);
    }
    if (Array.isArray(v)) return v.map(flattenText).join('');
    if (typeof v === 'object') {
        let out = '';
        if (v.text != null) out += flattenText(v.text);
        if (!out && v.translate) out += String(v.translate);
        if (Array.isArray(v.extra)) out += v.extra.map(flattenText).join('');
        if (v.value !== undefined && !out) out += flattenText(v.value);
        return out;
    }
    return String(v);
}

const norm = (s) => String(s)
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/\s+/g, ' ')
    .trim();

function itemTexts(item) {
    const out = [];
    const push = (v) => { const t = norm(flattenText(v)); if (t) out.push(t); };
    push(item.displayName);
    try { push(item.customName); } catch (_) {}
    try {
        const d = item.nbt && item.nbt.value && item.nbt.value.display && item.nbt.value.display.value;
        if (d) {
            if (d.Name) push(d.Name.value);
            if (d.Lore && d.Lore.value && Array.isArray(d.Lore.value.value)) {
                d.Lore.value.value.forEach(push);
            }
        }
    } catch (_) {}
    return out;
}

// --- States ---
const STATES = Object.freeze({
    IDLE: 'idle',
    CONNECTING: 'connecting',
    SPAWNED: 'spawned',
    REGISTERING: 'registering',
    LOGGING_IN: 'logging_in',
    LOGGED_IN: 'logged_in',
    WALKING: 'walking',
    WALK_DONE: 'walk_done',
    SELECTING_MODE: 'selecting_mode',
    MODE_SELECTED: 'mode_selected',
    STAYING: 'staying',
    POWER_SAVE: 'power_save',
    KICKED: 'kicked',
    DISCONNECTED: 'disconnected',
    READY: 'ready'
});

const DEFAULTS = {
    host: 'nawalaj.anarchia.gg',
    port: 25565,
    version: '1.20',
    username: null,
    password: null,
    autoReconnect: false,
    reconnectDelay: 5000,
    acceptTpa: false,
    autoSelectMode: true,
    autoWalk: true,
    modeSlot: 0,
    muted: true,
    watchdogMs: 90000,
    debug: false,

    // Right-click spam (to open server GUI on join)
    click: { intervalMin: 100, intervalMax: 200 },

    // Natural walking (to pass anti-bot on join)
    walk: { minDistance: 8, maxDurationMs: 25000 },

    // Stay & Anti-AFK
    stayViewDistance: 2,
    stayIntervalSec: 15,

    // Power Save
    autoPowerSaveOnStay: false,
    powerSaveViewDistance: 2,
    powerSaveDisablePhysics: true,
    antiAfkTwitch: true,
    twitchIntervalSec: 60
};

class AutoBot extends EventEmitter {
    constructor(options = {}) {
        super();
        const o = { ...DEFAULTS, ...options };
        o.walk = { ...DEFAULTS.walk, ...options.walk };
        o.click = { ...DEFAULTS.click, ...options.click };

        if (!o.username || !o.password) {
            throw new Error('AutoBot: username i password są wymagane');
        }

        this.opts = o;
        this.name = o.username;
        this.bot = null;
        this.state = STATES.IDLE;
        this.acceptTpa = !!o.acceptTpa;
        this.muted = !!o.muted;
        this.stopRequested = false;

        this._reconnectTimer = null;
        this._antiAfkTimer = null;
        this._resetSession();
    }

    _resetSession() {
        this.authed = false;
        this._authAttempted = false;
        this._registrationCode = null;
        this._loginAttempted = false;
        this._naturalWalkStarted = false;
        this._naturalWalkCompleted = false;
        this.modeSelected = false;
        this.powerSave = false;
        this._clicking = false;
        this._clickTimer = null;
        this._walking = null;
        this._windowTask = null;
        this._stateBeforeSave = null;
        this._lastPacketAt = Date.now();
        this._watchdog = null;
        this._staying = false;
        this._stayTimer = null;
        this._externalWindowHandler = false;
        this._stopAntiAfkHeartbeat();
        this._kickedReported = false;
        this._endReported = false;
    }

    log(msg) {
        this.emit('log', `[${this.name}] ${msg}`);
    }

    debugLog(msg) {
        if (this.opts.debug) this.log(msg);
    }

    _setState(state, detail) {
        this.state = state;
        this.emit('state', state, detail, this);
        this.emit(`state:${state}`, detail);
    }

    _later(fn, ms) {
        const b = this.bot;
        return setTimeout(() => {
            if (b && this.bot === b && !this.stopRequested) fn(b);
        }, ms);
    }

    waitFor(states, timeoutMs = 0) {
        const list = [].concat(states);
        if (list.includes(this.state)) return Promise.resolve(this.state);
        return new Promise((resolve, reject) => {
            let timer = null;
            const cleanup = () => { clearTimeout(timer); this.off('state', onState); };
            const onState = (s) => {
                if (list.includes(s)) { cleanup(); resolve(s); }
            };
            this.on('state', onState);
            if (timeoutMs) {
                timer = setTimeout(() => {
                    cleanup();
                    reject(new Error(`Timeout oczekiwania na stan: ${list.join('|')}`));
                }, timeoutMs);
            }
        });
    }

    getStatus() {
        return {
            name: this.name,
            state: this.state,
            connected: !!this.bot,
            authed: this.authed,
            modeSelected: this.modeSelected,
            powerSave: this.powerSave,
            staying: this._staying,
            walking: !!this._walking,
            clicking: this._clicking,
            acceptTpa: this.acceptTpa,
            muted: this.muted,
            lastPacketAgeMs: this.bot ? Date.now() - this._lastPacketAt : null
        };
    }

    // ================================================================
    //  CONNECTION
    // ================================================================
    start() {
        if (this.bot) return this;
        clearTimeout(this._reconnectTimer);
        this.stopRequested = false;
        this._resetSession();
        this._setState(STATES.CONNECTING);

        const o = this.opts;
        const botOptions = {
            host: o.host,
            port: Number(o.port) || 25565,
            username: o.username,
            version: o.version,
            auth: 'offline',
            hideErrors: false,
            settings: { chat: 'enabled', viewDistance: 'normal' }
        };

        try {
            const bot = mineflayer.createBot(botOptions);
            this.bot = bot;
            this._initEvents(bot);
            this._startWatchdog(bot);
        } catch (err) {
            this.log(`❌ Bot init error: ${err.message}`);
            this.emit('error', err);
        }

        return this;
    }

    stop() {
        this.stopRequested = true;
        clearTimeout(this._reconnectTimer);
        this._stopAntiAfkHeartbeat();
        if (this.bot) {
            this._cleanup();
            try { this.bot.end(); } catch (_) {}
            this.bot = null;
            this.log('🔌 Bot stopped');
        }
        this._resetSession();
        this._setState(STATES.READY);
        return this;
    }

    _cleanup() {
        clearInterval(this._watchdog);
        this._watchdog = null;
        this._stopAntiAfkHeartbeat();
        this.stopStaying();
        this.stopWalking('cleanup');
        this.stopClicking();
    }

    // ================================================================
    //  EVENTS
    // ================================================================
    _initEvents(bot) {
        bot._client.once('login', () => {
            bot._client.write('settings', {
                locale: 'pl_pl',
                viewDistance: 16,
                chatFlags: 0,
                chatColors: true,
                skinParts: 0x7f,
                mainHand: 1,
                enableTextFiltering: false,
                enableServerListing: true,
                resourcePack: 'enabled'
            });
            bot._client.write('plugin_message', {
                channel: 'minecraft:brand',
                data: Buffer.from('vanilla')
            });
        });

        bot.on('message', (jsonMsg) => {
            if (this.bot !== bot) return;
            const msg = jsonMsg.toString();
            if (!this.muted) this.emit('chat', msg);
            this._handleMessage(msg);
        });

        bot.once('resourcePack', () => {
            this.debugLog('Accepting resource pack');
            bot.acceptResourcePack();
        });

        bot.once('spawn', () => {
            if (this.bot !== bot) return;
            this._setState(STATES.SPAWNED);
            this.startClicking();
            if (this.authed && this.opts.autoWalk) {
                this._later(() => this.startWalking(), rand(1500, 3500));
            }
        });

        bot.on('windowOpen', (window) => {
            if (this.bot === bot) this._onWindow(window);
        });

        bot.on('kicked', (reason) => {
            if (this._kickedReported) return;
            this._kickedReported = true;
            this.log(`⚠️ Kicked: ${reason}`);
            this._setState(STATES.KICKED, String(reason));
            this.emit('kicked', reason);
        });

        bot.on('error', (err) => {
            this.log(`❌ Error: ${err.message}`);
            if (this.listenerCount('error') > 0) this.emit('error', err);
        });

        bot._client.on('packet', () => {
            this._lastPacketAt = Date.now();
        });

        bot.on('respawn', () => {
            if (this.bot !== bot) return;
            if(this.state === STATES.MODE_SELECTED) {
                this.log('🌍 Respawn / world change');
            }
            else {
                this.debugLog('🌍 Respawn / world change');
            }
            this.emit('respawn');
        });

        bot.on('end', (reason) => this._handleEnd(bot, reason));
    }

    _handleEnd(bot, reason) {
        if (this.bot !== bot) return;
        if (this._endReported) return;
        this._endReported = true;
        this._cleanup();
        this.bot = null;
        try { bot.end(); } catch (_) {}
        if (!this._kickedReported) {
            this.log(`🔌 Disconnected: ${reason || 'unknown'}`);
        }
        this._setState(STATES.DISCONNECTED, reason);
        this.emit('end', reason);

        if (this.opts.autoReconnect && !this.stopRequested) {
            this.log(`🔁 Reconnecting in ${this.opts.reconnectDelay}ms`);
            this._reconnectTimer = setTimeout(() => this.start(), this.opts.reconnectDelay);
        }
    }

    _startWatchdog(bot) {
        clearInterval(this._watchdog);
        const limit = this.opts.watchdogMs;
        if (!limit) return;
        this._lastPacketAt = Date.now();
        const every = Math.max(100, Math.min(2500, limit / 3));

        this._watchdog = setInterval(() => {
            if (this.bot !== bot) return clearInterval(this._watchdog);
            const age = Date.now() - this._lastPacketAt;
            if (age > limit) {
                const sec = Math.round(age / 1000);
                this.debugLog(`⏱️ No packets for ${sec}s – watchdog resetting`);
                this._handleEnd(bot, `watchdog: no packets for ${sec}s`);
            }
        }, every);
    }

    // ================================================================
    //  AUTH (AuthMe / registration)
    // ================================================================
    _handleMessage(msg) {
        const low = norm(msg);
        const pass = this.opts.password;

        // TPA
        if (this.acceptTpa && (low.includes('has requested') && low.includes('teleport'))) {
            const m = msg.match(/(\w{3,16}) has requested/i);
            this._later((b) => {
                b.chat('/tpaccept all');
                this.log('✅ TPA accepted');
                this.emit('tpa', m ? m[1] : null);
            }, rand(200, 800));
            return;
        }

        if (this.authed || this.powerSave) return;

        // Registration code: matches 4–6 digit codes in Polish/English prompts.
        const codeMatch = msg.match(/(?:\b(?:code|kod)\b[^0-9]{0,20}|\b)(\d{4,6})\b/i);
        const registrationPrompt = /register|rejestr|registration|zarejestr/.test(low);
        if (codeMatch && registrationPrompt && this._registrationCode !== codeMatch[1]) {
            this._registrationCode = codeMatch[1];
            this._authAttempted = true;
            this._setState(STATES.REGISTERING);
            this.log(`🔑 Registration code detected: ${codeMatch[1]}`);
            this._later((b) => {
                b.chat(`/register ${pass} ${pass} ${codeMatch[1]}`);
                this.debugLog('📨 Sent /register command');
            }, rand(800, 1800));
            return;
        }

        // Login prompt
        const loginPrompt = /\/login|login|zaloguj|log in|logowanie/.test(low);
        if (loginPrompt && !this._loginAttempted) {
            this._loginAttempted = true;
            this._setState(STATES.LOGGING_IN);
            this._later((b) => b.chat(`/login ${pass}`), rand(1800, 3000));
            this.debugLog('📨 Sending /login command');
            return;
        }

        // Successful AuthMe registration/login
        const success = /pomyslnie|zalogowan|registered|successfully|logged in|logged_in|zarejestrowan/.test(low);
        if (success) {
            this.authed = true;
            this._authAttempted = false;
            this._loginAttempted = false;
            this.log('✅ AuthMe authorization successful');
            this._setState(STATES.LOGGED_IN);
            if (this.opts.autoWalk) {
                this._later(() => this.startWalking(), rand(1500, 3500));
            }
        }
    }

    // ================================================================
    //  GUI WINDOWS (rules, mode select)
    // ================================================================
    _onWindow(window) {
        const bot = this.bot;

        // Book → close
        if (window.type === 'minecraft:book') {
            this._later((b) => { if (b.currentWindow) b.closeWindow(b.currentWindow); }, rand(300, 800));
            return;
        }

        const title = typeof window.title === 'string' ? window.title : JSON.stringify(window.title || '');
        const tl = title.toLowerCase();

        // Server rules (green concrete = accept)
        if (tl.includes('regulamin') || tl.includes('akceptacja') || tl.includes('zasady')) {
            const acceptSlot = window.slots.findIndex((item) =>
                item && (item.name === 'minecraft:green_concrete' || item.name === 'green_concrete' || item.type === 546)
            );
            if (acceptSlot !== -1) {
                this._later(() => this._click(acceptSlot), rand(500, 1300));
            }
            return;
        }

        // External window handler (e.g. market module) – don't interfere
        if (this._externalWindowHandler) return;

        // One-time window task (used by stay flow or external modules)
        if (this._windowTask) {
            const task = this._windowTask;
            this._windowTask = null;
            Promise.resolve(task(window)).catch((e) => this.debugLog(`Window task error: ${e.message}`));
            return;
        }

        // Default mode selection
        if (!this.modeSelected && this.opts.autoSelectMode) {
            this.modeSelected = true;
            this.stopClicking();
            this.stopWalking('GUI mode');
            this._setState(STATES.SELECTING_MODE, title);
            this._later(async () => {
                await this._click(this.opts.modeSlot);
                if (this.bot === bot) {
                    this._setState(STATES.MODE_SELECTED, `slot ${this.opts.modeSlot}`);
                }
            }, rand(150, 350));
        }
    }

    async _click(slot) {
        const bot = this.bot;
        if (!bot) return false;
        try {
            await Promise.race([bot.clickWindow(slot, 0, 0), sleep(3000)]);
            return true;
        } catch (e) {
            this.debugLog(`Click error slot ${slot}: ${e.message}`);
            return false;
        }
    }

    _findItemSlot(window, query) {
        const raw = norm(query);
        const id = raw.replace(/^minecraft:/, '').replace(/ /g, '_');
        const end = window.inventoryStart != null ? window.inventoryStart : window.slots.length;

        const entries = [];
        for (let i = 0; i < end; i++) {
            const item = window.slots[i];
            if (!item) continue;
            entries.push({ i, id: String(item.name || '').toLowerCase(), texts: itemTexts(item) });
        }

        let hit = entries.find((e) => e.id === id);
        if (!hit) hit = entries.find((e) => e.id.includes(id));
        if (!hit) hit = entries.find((e) => e.texts.some((t) => t.includes(raw)));
        return hit ? hit.i : -1;
    }

    // ================================================================
    //  RIGHT-CLICK SPAM (opens server GUI on join)
    // ================================================================
    startClicking() {
        const bot = this.bot;
        if (this._clicking || !bot) return;
        this._clicking = true;
        this.debugLog('🖱️ Right-click spam started');
        const { intervalMin, intervalMax } = this.opts.click;
        const tick = () => {
            if (!this._clicking || this.bot !== bot) {
                this._clicking = false;
                return;
            }
            try {
                if (bot.entity && !bot.currentWindow) bot.activateItem();
            } catch (_) {}
            this._clickTimer = setTimeout(tick, rand(intervalMin, intervalMax));
        };
        tick();
    }

    stopClicking() {
        if (!this._clicking) return;
        this._clicking = false;
        clearTimeout(this._clickTimer);
        this._clickTimer = null;
    }

    // ================================================================
    //  NATURAL WALKING (passes anti-bot on join)
    // ================================================================
    stopWalking(reason = 'stop') {
        if (this._walking) this._walking.stop(reason);
    }

    startWalking() {
        const bot = this.bot;
        if (!bot || !bot.entity || this._walking || this.powerSave) return Promise.resolve(0);
        if (this._naturalWalkStarted || this._naturalWalkCompleted) return Promise.resolve(0);

        this._naturalWalkStarted = true;
        const { minDistance, maxDurationMs } = this.opts.walk;
        this._setState(STATES.WALKING);
        this.debugLog('🚶 Natural walking started');

        return new Promise((resolve) => {
            const startTime = Date.now();
            let travelled = 0;
            let lastPos = bot.entity.position.clone();
            let yaw = bot.entity.yaw;
            let actionTimer = null;
            let distTimer = null;

            const clearControls = () => {
                try { bot.clearControlStates(); } catch (_) {}
            };

            const stop = (reason) => {
                if (this._walking !== handle) return;
                this._walking = null;
                this._naturalWalkCompleted = true;
                clearInterval(distTimer);
                clearTimeout(actionTimer);
                clearControls();
                this.debugLog(`🛑 Walking done (${reason}), ~${travelled.toFixed(1)} blocks`);
                if (this.state === STATES.WALKING && this.bot === bot) {
                    this._setState(STATES.WALK_DONE, `${travelled.toFixed(1)} blocks (${reason})`);
                }
                resolve(travelled);
            };

            const handle = { stop };
            this._walking = handle;

            distTimer = setInterval(() => {
                if (this.bot !== bot || !bot.entity) return stop('bot gone');
                if (this.powerSave || this.modeSelected) return stop('GUI/power save');
                const pos = bot.entity.position;
                const step = Math.hypot(pos.x - lastPos.x, pos.z - lastPos.z);
                if (step < 3) travelled += step;
                lastPos = pos.clone();
                if (travelled >= minDistance) return stop('distance reached');
                if (Date.now() - startTime > maxDurationMs) return stop('timeout');
            }, 100);

            const randomAction = () => {
                if (this._walking !== handle || this.bot !== bot || !bot.entity) return;
                yaw += (Math.random() - 0.5) * 1.2;
                bot.look(yaw, (Math.random() - 0.5) * 0.6, true).catch(() => {});

                bot.setControlState('forward', true);
                const s = Math.random();
                bot.setControlState('left', s < 0.25);
                bot.setControlState('right', s >= 0.25 && s < 0.5);
                bot.setControlState('sprint', Math.random() < 0.3);

                if (Math.random() < 0.3) {
                    bot.setControlState('jump', true);
                    setTimeout(() => {
                        try { bot.setControlState('jump', false); } catch (_) {}
                    }, rand(100, 250));
                }
                actionTimer = setTimeout(randomAction, rand(300, 900));
            };
            randomAction();
        });
    }

    // ================================================================
    //  STAY MODE – anti-AFK standing in place
    // ================================================================

    /**
     * Bot stands still, loads chunks, performs anti-AFK actions:
     * looking around, jumping, arm swinging, sneaking, micro-movement.
     *
     * @param {Object} opts
     * @param {number} opts.viewDistance  - render distance (default from config)
     * @param {number} opts.intervalSec  - anti-AFK action interval (default from config)
     * @returns {boolean}
     */
    stay(opts = {}) {
        const bot = this.bot;
        if (!bot || !bot.entity) {
            this.log('❌ Not connected – cannot enable stay');
            return false;
        }

        if (this._staying) {
            this.log('⚠️ Stay is already active');
            return true;
        }

        if (this.powerSave) this.exitPowerSave();

        // Stop other movement modes
        this.stopWalking('stay');
        this.stopClicking();

        this._staying = true;
        const viewDist = opts.viewDistance || this.opts.stayViewDistance || 2;
        const intervalMs = ((opts.intervalSec || this.opts.stayIntervalSec || 15) * 1000);

        try { bot.setSettings({ viewDistance: viewDist }); } catch (_) {}
        try { bot.physicsEnabled = true; } catch (_) {}
        try { bot.clearControlStates(); } catch (_) {}

        this.log(`🧍 Stay active (viewDistance: ${viewDist}, anti-AFK every ~${Math.round(intervalMs / 1000)}s)`);
        this._setState(STATES.STAYING);

        const tick = () => {
            if (!this._staying || !this.bot || this.bot !== bot || !bot.entity) {
                this._staying = false;
                return;
            }

            try {
                const action = Math.random();

                // 1. Always – random head rotation
                const yaw = (bot.entity.yaw || 0) + (Math.random() - 0.5) * 2.5;
                const pitch = (Math.random() - 0.5) * 1.0;
                bot.look(yaw, pitch, true).catch(() => {});

                // 2. Jump (40%)
                if (action < 0.4) {
                    bot.setControlState('jump', true);
                    setTimeout(() => {
                        try { bot.setControlState('jump', false); } catch (_) {}
                    }, rand(80, 200));
                }

                // 3. Arm swing (30%)
                if (action >= 0.4 && action < 0.7) {
                    bot.swingArm(Math.random() < 0.5 ? 'right' : 'left');
                }

                // 4. Brief sneak (15%)
                if (action >= 0.7 && action < 0.85) {
                    bot.setControlState('sneak', true);
                    setTimeout(() => {
                        try { bot.setControlState('sneak', false); } catch (_) {}
                    }, rand(500, 1500));
                }

                // 5. Micro forward+back (15%) – stays in place
                if (action >= 0.85) {
                    bot.setControlState('forward', true);
                    setTimeout(() => {
                        try {
                            bot.setControlState('forward', false);
                            bot.setControlState('back', true);
                            setTimeout(() => {
                                try { bot.setControlState('back', false); } catch (_) {}
                            }, rand(80, 200));
                        } catch (_) {}
                    }, rand(80, 200));
                }

            } catch (e) {
                this.log(`⚠️ Stay tick error: ${e.message}`);
            }

            const nextDelay = intervalMs * (0.7 + Math.random() * 0.6);
            this._stayTimer = setTimeout(tick, nextDelay);
        };

        this._stayTimer = setTimeout(tick, rand(1000, 3000));
        return true;
    }

    stopStaying() {
        if (!this._staying) return false;
        this._staying = false;
        clearTimeout(this._stayTimer);
        this._stayTimer = null;

        try {
            if (this.bot && this.bot.entity) {
                this.bot.clearControlStates();
            }
        } catch (_) {}

        this.log('🛑 Stay stopped');
        return true;
    }

    // ================================================================
    //  POWER SAVE
    // ================================================================
    _startAntiAfkHeartbeat() {
        this._stopAntiAfkHeartbeat();
        if (!this.opts.antiAfkTwitch) return;

        const intervalMs = (this.opts.twitchIntervalSec || 60) * 1000;
        const tick = () => {
            if (!this.powerSave || !this.bot || !this.bot.entity) return;
            try {
                const yawOffset = (Math.random() - 0.5) * 0.15;
                const newYaw = (this.bot.entity.yaw || 0) + yawOffset;
                const pitch = this.bot.entity.pitch || 0;
                this.bot.look(newYaw, pitch, true).catch(() => {});

                if (Math.random() < 0.5) {
                    this.bot.swingArm('right');
                }
            } catch (_) {}

            const nextDelay = intervalMs * (0.8 + Math.random() * 0.4);
            this._antiAfkTimer = setTimeout(tick, nextDelay);
        };

        this._antiAfkTimer = setTimeout(tick, intervalMs);
    }

    _stopAntiAfkHeartbeat() {
        if (this._antiAfkTimer) {
            clearTimeout(this._antiAfkTimer);
            this._antiAfkTimer = null;
        }
    }

    enterPowerSave() {
        const bot = this.bot;
        if (this.powerSave || !bot) return false;
        this.powerSave = true;
        this._stateBeforeSave = this.state;

        this.stopWalking('power save');
        this.stopClicking();
        try { bot.clearControlStates(); } catch (_) {}

        if (this.opts.powerSaveDisablePhysics) {
            try { bot.physicsEnabled = false; } catch (_) {}
        }

        try {
            bot.setSettings({ viewDistance: this.opts.powerSaveViewDistance });
        } catch (_) {}

        this._startAntiAfkHeartbeat();

        this.log(`💤 Power save ON (physics: OFF, viewDistance: ${this.opts.powerSaveViewDistance}, anti-AFK: ${this.opts.antiAfkTwitch ? 'ON' : 'OFF'})`);
        this._setState(STATES.POWER_SAVE);
        return true;
    }

    exitPowerSave() {
        const bot = this.bot;
        if (!this.powerSave || !bot) return false;
        this.powerSave = false;

        this._stopAntiAfkHeartbeat();

        try { bot.physicsEnabled = true; } catch (_) {}
        try { bot.setSettings({ viewDistance: 'normal' }); } catch (_) {}

        this.log('⚡ Power save OFF (physics: ON, viewDistance: normal)');
        this._setState(this._stateBeforeSave || STATES.SPAWNED);
        this._stateBeforeSave = null;
        return true;
    }

    // ================================================================
    //  UTILITY
    // ================================================================
    tpa(enable = true) {
        this.acceptTpa = !!enable;
        this.log(`TPA: ${this.acceptTpa ? 'accepting all' : 'disabled'}`);
        return this.acceptTpa;
    }

    chat(text) {
        if (!this.bot || !this.bot.entity) throw new Error('Bot is not on server');
        const t = String(text);
        if (!t.length) return false;
        this.bot.chat(t);
        return true;
    }

    mute(enable = true) {
        this.muted = !!enable;
        this.log(`🔇 Server chat: ${this.muted ? 'muted' : 'enabled'}`);
        return this.muted;
    }
}

AutoBot.STATES = STATES;
module.exports = AutoBot;
