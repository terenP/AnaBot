'use strict';
/**
 * ConfigManager.js – Ładowanie i zapisywanie konfiguracji
 */
const fs = require('fs');
const path = require('path');

const DEFAULT_CONFIG = {
    server: {
        host: 'nawalaj.anarchia.gg',
        port: 25565,
        version: '1.20.1'
    },
    settings: {
        autoReconnect: false,
        reconnectDelay: 5000,
        acceptTpa: false,
        stayViewDistance: 2,
        stayIntervalSec: 15,
        autoPowerSaveOnStay: false,
        joinDelayMs: 12000,
        debug: false,
        powerSave: {
            viewDistance: 2,
            disablePhysics: true,
            antiAfkTwitch: true,
            twitchIntervalSec: 60
        },
        enforceAnarchiaPasswordRequirements: true,
    },
    bots: []
};

class ConfigManager {
    /**
     * @param {string} configPath - full path to config.json
     */
    constructor(configPath, legacyConfigPath = null) {
        this.configPath = configPath;
        this.legacyConfigPath = legacyConfigPath;
        this.config = null;
    }

    load() {
        if (!fs.existsSync(this.configPath)) {
            // Import the previous config on first run, or create a fresh default.
            const initialConfig = this.legacyConfigPath && fs.existsSync(this.legacyConfigPath)
                ? JSON.parse(fs.readFileSync(this.legacyConfigPath, 'utf8'))
                : DEFAULT_CONFIG;
            this.config = this._deepMerge(DEFAULT_CONFIG, initialConfig);
            this.save();
            return this.config;
        }
        const raw = fs.readFileSync(this.configPath, 'utf8');
        this.config = JSON.parse(raw);

        // Merge defaults for missing keys
        this.config = this._deepMerge(DEFAULT_CONFIG, this.config);
        return this.config;
    }

    save() {
        const dir = path.dirname(this.configPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(this.configPath, JSON.stringify(this.config, null, 2), 'utf8');
    }

    getServer() { return this.config.server; }
    getSettings() { return this.config.settings; }
    getBots() { return this.config.bots || []; }
    getEnabledBots() { return this.getBots().filter((b) => b.enabled !== false); }

    static validatePassword(password, enforceRequirements = true) {
        if (!enforceRequirements) {
            return { valid: true, message: '' };
        }
        const value = String(password || '');
        const valid = value.length >= 14
            && value.length <= 32
            && /[A-Z]/.test(value)
            && /[a-z]/.test(value)
            && /\d/.test(value)
            && /[^A-Za-z0-9\s]/.test(value);
        return {
            valid,
            message: 'To hasło nie spełnia wymagań dla serwera anarchia.gg: wymagane 14–32 znaki, duża i mała litera, cyfra oraz znak specjalny.'
        };
    }

    addBotDef(username, password) {
        const normalizedUsername = String(username || '').trim().toLowerCase();
        if (!normalizedUsername) return { ok: false, error: 'Nazwa bota jest wymagana.' };

        const duplicate = this.config.bots.some((bot) =>
            String(bot.username || '').trim().toLowerCase() === normalizedUsername
        );
        if (duplicate) return { ok: false, error: `Bot o nicku „${username}” już istnieje.` };

        const enforceRequirements = this.config.settings.enforceAnarchiaPasswordRequirements !== false;
        const result = ConfigManager.validatePassword(password, enforceRequirements);
        if (!result.valid) return { ok: false, error: result.message };
        this.config.bots.push({ username, password, enabled: true });
        this.save();
        return { ok: true };
    }

    removeBotDef(username) {
        this.config.bots = this.config.bots.filter(
            (b) => b.username.toLowerCase() !== username.toLowerCase()
        );
        this.save();
    }

    updateBotDef(oldUsername, newDef) {
        if (Object.prototype.hasOwnProperty.call(newDef, 'username')) {
            const normalizedNewUsername = String(newDef.username || '').trim().toLowerCase();
            const duplicate = this.config.bots.some((bot) =>
                bot.username.toLowerCase() !== oldUsername.toLowerCase()
                && String(bot.username || '').trim().toLowerCase() === normalizedNewUsername
            );
            if (duplicate) {
                return { ok: false, error: `Bot o nicku „${newDef.username}” już istnieje.` };
            }
        }
        if (Object.prototype.hasOwnProperty.call(newDef, 'password')) {
            const enforceRequirements = this.config.settings.enforceAnarchiaPasswordRequirements !== false;
            const result = ConfigManager.validatePassword(newDef.password, enforceRequirements);
            if (!result.valid) return { ok: false, error: result.message };
        }
        const idx = this.config.bots.findIndex(
            (b) => b.username.toLowerCase() === oldUsername.toLowerCase()
        );
        if (idx === -1) return { ok: false, error: 'Bot nie został znaleziony.' };
        this.config.bots[idx] = { ...this.config.bots[idx], ...newDef };
        this.save();
        return { ok: true };
    }

    getBotDef(username) {
        return this.config.bots.find(
            (b) => b.username.toLowerCase() === username.toLowerCase()
        ) || null;
    }

    updateServer(serverConfig) {
        Object.assign(this.config.server, serverConfig);
        this.save();
    }

    updateSettings(settings) {
        this.config.settings = this._deepMerge(this.config.settings, settings);
        this.save();
    }

    _deepMerge(target, source) {
        const result = { ...target };
        for (const key of Object.keys(source)) {
            if (
                source[key] &&
                typeof source[key] === 'object' &&
                !Array.isArray(source[key]) &&
                target[key] &&
                typeof target[key] === 'object' &&
                !Array.isArray(target[key])
            ) {
                result[key] = this._deepMerge(target[key], source[key]);
            } else {
                result[key] = source[key];
            }
        }
        return result;
    }
}

module.exports = ConfigManager;
