'use strict';
/**
 * BotManager.js – Zarządzanie wieloma instancjami AutoBot
 * Warstwa pośrednia między GUI (Electron) a silnikiem botów.
 */
const { EventEmitter } = require('events');
const AutoBot = require('./AutoBot');

class BotManager extends EventEmitter {
    constructor() {
        super();
        /** @type {Map<string, AutoBot>} key = username lowercase */
        this.bots = new Map();
    }

    /**
     * @param {Object} serverConfig  - { host, port, version }
     * @param {Object} settings      - global settings (reconnect, tpa, powerSave, etc.)
     * @param {Object} botDef        - { username, password, enabled? }
     * @returns {AutoBot}
     */
    addBot(serverConfig, settings, botDef) {
        const { username, password } = botDef;
        if (!username || !password) throw new Error('Bot must have username and password');

        const key = username.toLowerCase();
        if (this.bots.has(key)) throw new Error(`Bot "${username}" already exists`);

        const opts = {
            host: (serverConfig.host && serverConfig.host !== 'localhost' && serverConfig.host !== '127.0.0.1')
                ? serverConfig.host
                : 'nawalaj.anarchia.gg',
            port: Number(serverConfig.port) || 25565,
            version: serverConfig.version || '1.20',
            autoReconnect: !!settings.autoReconnect,
            reconnectDelay: Number(settings.reconnectDelay) || 5000,
            acceptTpa: !!settings.acceptTpa,
            stayViewDistance: Number(settings.stayViewDistance) || 2,
            stayIntervalSec: Number(settings.stayIntervalSec) || 15,
            autoPowerSaveOnStay: !!settings.autoPowerSaveOnStay,
            powerSaveViewDistance: Number(settings.powerSave?.viewDistance) || 2,
            powerSaveDisablePhysics: settings.powerSave?.disablePhysics !== false,
            antiAfkTwitch: settings.powerSave?.antiAfkTwitch !== false,
            twitchIntervalSec: Number(settings.twitchIntervalSec) || 60,
            debug: settings.debug === true,
            username,
            password
        };

        const bot = new AutoBot(opts);

        // Relay events to manager
        bot.on('log', (msg) => this.emit('bot:log', username, msg));
        bot.on('state', (state, detail) => this.emit('bot:state', username, state, detail));
        bot.on('chat', (msg) => this.emit('bot:chat', username, msg));
        bot.on('tpa', (nick) => this.emit('bot:tpa', username, nick));
        bot.on('kicked', (reason) => this.emit('bot:kicked', username, reason));
        bot.on('end', (reason) => this.emit('bot:end', username, reason));
        bot.on('error', (err) => this.emit('bot:error', username, err));

        this.bots.set(key, bot);
        return bot;
    }

    removeBot(username) {
        const key = username.toLowerCase();
        const bot = this.bots.get(key);
        if (!bot) return false;
        bot.stop();
        this.bots.delete(key);
        this.emit('bot:removed', username);
        return true;
    }

    getBot(username) {
        return this.bots.get(username.toLowerCase()) || null;
    }

    getAllBots() {
        return [...this.bots.values()];
    }

    getAllStatuses() {
        return this.getAllBots().map((b) => b.getStatus());
    }

    // --- Bulk operations ---

    startAll() {
        for (const bot of this.bots.values()) {
            if (!bot.bot) bot.start();
        }
    }

    stopAll() {
        for (const bot of this.bots.values()) {
            bot.stop();
        }
    }

    stayAll(opts = {}) {
        for (const bot of this.bots.values()) {
            if (bot.bot && bot.bot.entity) bot.stay(opts);
        }
    }

    stopStayAll() {
        for (const bot of this.bots.values()) {
            bot.stopStaying();
        }
    }

    destroy() {
        this.stopAll();
        this.bots.clear();
        this.removeAllListeners();
    }
}

module.exports = BotManager;
