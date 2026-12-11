'use strict';
/**
 * main.js – Electron main process for AnaBot
 */
const { app, BrowserWindow, ipcMain } = require('electron');
app.setAppUserModelId('com.anabot.app');
const path = require('path');
const ConfigManager = require('./src/config/ConfigManager');
// --- Paths ---
const CONFIG_PATH = path.join(app.getPath('appData'), 'AnaBot', 'config.json');
const LEGACY_CONFIG_PATH = path.join(__dirname, 'config', 'default.json');

// --- Managers ---
const configManager = new ConfigManager(CONFIG_PATH, LEGACY_CONFIG_PATH);
let botManager = null;
let mainWindow = null;

function sendToRenderer(channel, ...args) {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, ...args);
    }
}

function initializeBotManager() {
    if (botManager) return botManager;
    botManager = new (require('./src/bot/BotManager'))();
    botManager.on('bot:log', (name, msg) => sendToRenderer('bot:log', name, msg));
    botManager.on('bot:state', (name, state, detail) => sendToRenderer('bot:state', name, state, detail));
    botManager.on('bot:chat', (name, msg) => sendToRenderer('bot:chat', name, msg));
    botManager.on('bot:kicked', (name, reason) => sendToRenderer('bot:kicked', name, reason));
    botManager.on('bot:end', (name, reason) => sendToRenderer('bot:end', name, reason));
    botManager.on('bot:error', (name, err) => sendToRenderer('bot:error', name, err?.message || String(err)));
    botManager.on('bot:added', (name) => sendToRenderer('bot:added', name));
    botManager.on('bot:removed', (name) => sendToRenderer('bot:removed', name));
    return botManager;
}

// ================================================================
//  WINDOW
// ================================================================
function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1100,
        height: 720,
        minWidth: 800,
        minHeight: 500,
        title: 'AnaBot',
        frame: false,
        titleBarStyle: 'hidden',
        icon: path.join(__dirname, 'assets', 'anabot.ico'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            devTools: true
        }
    });

    mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
    mainWindow.setMenuBarVisibility(false);

    mainWindow.on('closed', () => { mainWindow = null; });
}

// ================================================================
//  STARTUP
// ================================================================
app.whenReady().then(async () => {
    configManager.load();
    void initializeDiscordRpc();
    createWindow();
});

app.on('window-all-closed', () => {
    if (botManager) botManager.destroy();
    app.quit();
});

// ================================================================
//  IPC HANDLERS (renderer → main)
// ================================================================

// --- Config ---
ipcMain.handle('config:get', () => {
    return configManager.config;
});
ipcMain.handle('config:getServer', () => {
    return configManager.getServer();
});
ipcMain.handle('config:updateServer', (_e, data) => {
    configManager.updateServer(data);
    return { ok: true };
});
ipcMain.handle('config:getSettings', () => {
    return configManager.getSettings();
});
ipcMain.handle('config:updateSettings', (_e, data) => {
    configManager.updateSettings(data);
    return { ok: true };
});
ipcMain.handle('config:getBots', () => {
    return configManager.getBots();
});
ipcMain.handle('config:addBot', (_e, username, password) => {
    return configManager.addBotDef(username, password);
});
ipcMain.handle('config:removeBot', (_e, username) => {
    configManager.removeBotDef(username);
    return { ok: true };
});
ipcMain.handle('config:getBotDef', (_e, username) => {
    return configManager.getBotDef(username);
});
ipcMain.handle('config:updateBot', (_e, oldUsername, newDef) => {
    return configManager.updateBotDef(oldUsername, newDef);
});
ipcMain.handle('config:reload', () => {
    configManager.load();
    return configManager.config;
});

// --- Bot control ---
ipcMain.handle('bot:statuses', () => (botManager) ? botManager.getAllStatuses() : []);

function ensureBotManager() {
    return botManager || initializeBotManager();
}

ipcMain.handle('bot:start', (_e, username) => {
    ensureBotManager();

    try {
        const botDef = configManager.getBots().find((b) => b.username.toLowerCase() === username.toLowerCase());
        if (!botDef) return { ok: false, error: 'Bot not found in config' };

        const enforceRequirements = configManager.getSettings().enforceAnarchiaPasswordRequirements !== false;
        const passwordResult = require('./src/config/ConfigManager').validatePassword(botDef.password, enforceRequirements);
        if (!passwordResult.valid) return { ok: false, error: passwordResult.message };

        let bot = botManager.getBot(username);
        if (!bot) {
            bot = botManager.addBot(
                configManager.getServer(),
                configManager.getSettings(),
                botDef
            );
        }
        bot.start();
        return { ok: true };
    } catch (e) {
        return { ok: false, error: e.message };
    }
});

ipcMain.handle('bot:stop', (_e, username) => {
    if (!botManager) return { ok: true };
    const bot = botManager.getBot(username);
    if (bot) bot.stop();
    return { ok: true };
});

ipcMain.handle('bot:remove', (_e, username) => {
    if (!botManager) return { ok: true };
    botManager.removeBot(username);
    return { ok: true };
});

ipcMain.handle('bot:stay', (_e, username, opts) => {
    ensureBotManager();
    const bot = botManager.getBot(username);
    if (!bot) return { ok: false, error: 'Bot not found' };
    return { ok: bot.stay(opts || {}) };
});

ipcMain.handle('bot:stopStay', (_e, username) => {
    if (!botManager) return { ok: false, error: 'Bot not found' };
    const bot = botManager.getBot(username);
    if (!bot) return { ok: false, error: 'Bot not found' };
    return { ok: bot.stopStaying() };
});

ipcMain.handle('bot:tpa', (_e, username, enable) => {
    ensureBotManager();
    const bot = botManager.getBot(username);
    if (!bot) return { ok: false, error: 'Bot not found' };
    return { ok: true, value: bot.tpa(enable) };
});

ipcMain.handle('bot:chat', (_e, username, text) => {
    ensureBotManager();
    const bot = botManager.getBot(username);
    if (!bot) return { ok: false, error: 'Bot not found' };
    try { bot.chat(text); return { ok: true }; }
    catch (e) { return { ok: false, error: e.message }; }
});

ipcMain.handle('bot:mute', (_e, username, enable) => {
    ensureBotManager();
    const bot = botManager.getBot(username);
    if (!bot) return { ok: false, error: 'Bot not found' };
    return { ok: true, value: bot.mute(enable) };
});

ipcMain.handle('bot:powerSave', (_e, username, enable) => {
    ensureBotManager();
    const bot = botManager.getBot(username);
    if (!bot) return { ok: false, error: 'Bot not found' };
    return { ok: enable ? bot.enterPowerSave() : bot.exitPowerSave() };
});

// --- Bulk ---
ipcMain.handle('bot:startAll', () => {
    ensureBotManager();

    const server = configManager.getServer();
    const settings = configManager.getSettings();
    const delay = Number(settings.joinDelayMs) || 12000;

    const defs = configManager.getEnabledBots().filter((botDef) => {
        const enforceRequirements = settings.enforceAnarchiaPasswordRequirements !== false;
        const passwordResult = require('./src/config/ConfigManager').validatePassword(botDef.password, enforceRequirements);
        if (!passwordResult.valid) {
            console.error(`Cannot start ${botDef.username}: ${passwordResult.message}`);
            return false;
        }
        return true;
    });

    let i = 0;
    for (const botDef of defs) {
        const d = i * delay;
        setTimeout(() => {
            if (!botManager) return;
            try {
                let bot = botManager.getBot(botDef.username);
                if (!bot) {
                    bot = botManager.addBot(server, settings, botDef);
                }
                if (!bot.bot) bot.start();
            } catch (e) {
                console.error(`Failed to start ${botDef.username}: ${e.message}`);
            }
        }, d);
        i++;
    }
    return { ok: true, count: defs.length };
});

ipcMain.handle('bot:stopAll', () => {
    if (!botManager) return { ok: true };
    botManager.stopAll();
    return { ok: true };
});
ipcMain.handle('bot:stayAll', (_e, opts) => {
    ensureBotManager();
    botManager.stayAll(opts || {});
    return { ok: true };
});
ipcMain.handle('bot:stopStayAll', () => {
    if (!botManager) return { ok: true };
    botManager.stopStayAll();
    return { ok: true };
});

// --- Window control ---
ipcMain.handle('window:minimize', () => {
    if (mainWindow) mainWindow.minimize();
});
ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
});
ipcMain.handle('window:close', () => {
    if (mainWindow) mainWindow.close();
});

// --- Discord RPC ---
let discordRpc = null;

async function initializeDiscordRpc() {
    try {
        const { Client } = require('@xhayper/discord-rpc');
        discordRpc = new Client({ clientId: '1577034667918364784' });

        discordRpc.on('ready', () => {
            discordRpc.user?.setActivity({
                details: 'Używa AnaBota',
                state: 'Anarchia.gg AFK Bot',
                startTimestamp: Date.now()
            }).catch(() => {});
        });

        await discordRpc.login();
    } catch (_) {
        discordRpc = null;
    }
}


app.on('before-quit', () => {
    if (discordRpc) {
        void discordRpc.destroy().catch(() => {});
        discordRpc = null;
    }
});
