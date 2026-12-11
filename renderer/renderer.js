'use strict';
/**
 * renderer.js – AnaBot UI logic
 */
const api = window.anabot;

// ================================================================
//  STATE
// ================================================================
let selectedBot = null;   // username string
let botStatuses = [];
let currentBotDef = null; // config entry of selected bot
let enforceAnarchiaPasswordRequirements = true;
let debugEnabled = false;

// ================================================================
//  DOM REFS
// ================================================================
const $ = (sel) => document.querySelector(sel);

const botListEl = $('#bot-list');
const botDetail = $('#bot-detail');
const logOutput = $('#log-output');
const settingsModal = $('#settings-modal');
const addBotModal = $('#add-bot-modal');
const dashboardPanel = $('#dashboard-panel');
const dashboardBots = $('#dashboard-bots');
const dashboardSummary = $('#dashboard-summary');

// ================================================================
//  STARTUP
// ================================================================
let statusPollTimer = null;

function startStatusPolling() {
    if (statusPollTimer) return;
    statusPollTimer = setInterval(async () => {
        botStatuses = await api.bot.statuses();
        const config = await api.config.get();
        renderBotList(config.bots);
        if (selectedBot && dashboardPanel.classList.contains('hidden')) renderBotDetail();
    }, 2000);
}

async function enterApp() {
    await refreshBotList();
    startStatusPolling();
}

enterApp().catch((error) => appendLog(`Startup error: ${error.message}`, 'error'));

// ================================================================
//  BOT LIST (sidebar)
// ================================================================
async function refreshBotList() {
    const config = await api.config.get();
    enforceAnarchiaPasswordRequirements = config.settings?.enforceAnarchiaPasswordRequirements !== false;
    debugEnabled = config.settings?.debug === true;
    botStatuses = await api.bot.statuses();
    renderBotList(config.bots);
    renderDashboard(config.bots);
}

function renderBotList(configBots) {
    const allBots = configBots || [];
    const statusMap = {};
    for (const s of botStatuses) statusMap[s.name.toLowerCase()] = s;

    botListEl.innerHTML = '';
    for (const def of allBots) {
        const status = statusMap[def.username.toLowerCase()];
        const item = document.createElement('div');
        item.className = 'bot-item' + (selectedBot === def.username ? ' active' : '');

        const visibleState = status ? displayBotState(status.state) : 'ready';
        const dotClass = visibleState === 'staying'
            ? 'staying'
            : (visibleState === 'game' ? 'connected' : (visibleState === 'kicked' || visibleState === 'disconnected' ? 'disconnected' : ''));
        const stateText = status ? displayBotState(status.state) : (def.enabled !== false ? 'ready' : 'disabled');

        item.innerHTML = `
            <div class="bot-dot ${dotClass}"></div>
            <div class="bot-item-info">
                <div class="bot-item-name">${def.username}</div>
                <div class="bot-item-state">${stateText}</div>
            </div>
        `;

        item.addEventListener('click', async () => {
            selectedBot = def.username;
            currentBotDef = await api.config.getBotDef(def.username);

            dashboardPanel.classList.add('hidden');
            botDetail.classList.remove('hidden');
            $('#tab-dashboard').classList.remove('active');

            renderBotList(allBots);
            loadBotDetail();
            renderBotDetail();
            renderActiveLogs();
        });

        botListEl.appendChild(item);
    }
}

// ================================================================
//  BOT DETAIL PANEL
// ================================================================

/** Load credentials fields from config (only on click, not every 2s) */
function loadBotDetail() {
    if (!currentBotDef) return;
    $('#detail-username').value = currentBotDef.username || '';
    $('#detail-password').value = currentBotDef.password || '';
    $('#detail-save-msg').textContent = '';
}

/** Update live status (called every 2s) */
function renderBotDetail() {
    if (!selectedBot) { botDetail.classList.add('hidden'); return; }

    const status = botStatuses.find((s) => s.name.toLowerCase() === selectedBot.toLowerCase());
    botDetail.classList.remove('hidden');

    $('#detail-name').textContent = selectedBot;

    const stateEl = $('#detail-state');
    if (status) {
        stateEl.textContent = displayBotState(status.state);
        stateEl.className = 'badge ' + stateBadgeClass(displayBotState(status.state));
        const botConnected = status.modeSelected || status.state === 'mode_selected';
        $('#detail-connected').textContent = botConnected ? '✅ Connected' : '❌ Disconnected';
        $('#detail-staying').textContent = status.staying ? '🧍 Active' : '—';
        $('#detail-powersave').textContent = status.powerSave ? '💤 On' : '—';
        $('#detail-tpa').textContent = status.acceptTpa ? '✅ On' : '❌ Off';
        $('#detail-muted').textContent = status.muted ? '🔇 Muted' : '🔊 Enabled';

        const muteBtn = botDetail.querySelector('[data-action="toggleMute"]');
        if (muteBtn) muteBtn.textContent = status.muted ? '🔊 Unmute' : '🔇 Mute';
    } else {
        stateEl.textContent = 'not started';
        stateEl.className = 'badge badge-gray';
        $('#detail-connected').textContent = '—';
        $('#detail-staying').textContent = '—';
        $('#detail-powersave').textContent = '—';
        $('#detail-tpa').textContent = '—';
        $('#detail-muted').textContent = '—';
    }
}

function displayBotState(state) {
    if (['walking', 'logging_in', 'logged_in', 'spawned', 'walk_done', 'selecting_mode'].includes(state)) return 'connecting';
    if (['mode_selected', 'connected'].includes(state)) return 'game';
    if (state === 'staying') return 'staying';
    if (state === 'power_save') return 'power_save';
    if (state === 'kicked') return 'kicked';
    if (state === 'disconnected') return 'disconnected';
    if (state === 'ready' || state === 'idle') return 'ready';
    return state;
}

function stateBadgeClass(state) {
    if (state === 'staying') return 'badge-blue';
    if (state === 'power_save') return 'badge-yellow';
    if (state === 'game' || state === 'mode_selected') return 'badge-green';
    if (state === 'connecting') return 'badge-yellow';
    if (state === 'kicked' || state === 'disconnected') return 'badge-red';
    return 'badge-gray';
}

// ================================================================
//  SAVE CREDENTIALS
// ================================================================
$('#detail-save-creds').addEventListener('click', async () => {
    if (!selectedBot) return;
    const newUsername = $('#detail-username').value.trim();
    const newPassword = $('#detail-password').value;

    if (!newUsername || !newPassword) {
        $('#detail-save-msg').textContent = '❌ Username and password required';
        $('#detail-save-msg').style.color = 'var(--danger)';
        return;
    }

    if (!validatePassword(newPassword)) {
        showPasswordError($('#detail-save-msg'));
        return;
    }

    // Stop bot if running (credentials changed)
    await api.bot.stop(selectedBot);
    await api.bot.remove(selectedBot);

    // Update in config
    const updateResult = await api.config.updateBot(selectedBot, {
        username: newUsername,
        password: newPassword
    });

    if (!updateResult?.ok) {
        showPasswordError($('#detail-save-msg'), updateResult?.error);
        await refreshBotList();
        return;
    }

    selectedBot = newUsername;
    currentBotDef = await api.config.getBotDef(newUsername);

    $('#detail-save-msg').textContent = '✅ Saved!';
    $('#detail-save-msg').style.color = 'var(--success)';
    setTimeout(() => { $('#detail-save-msg').textContent = ''; }, 2000);

    await refreshBotList();
});

// Toggle password visibility
$('#detail-toggle-pw').addEventListener('click', () => {
    const pw = $('#detail-password');
    pw.type = pw.type === 'password' ? 'text' : 'password';
});

// ================================================================
//  BOT ACTIONS
// ================================================================
botDetail.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || !selectedBot) return;

    const action = btn.dataset.action;
    switch (action) {
        case 'start': {
            const startResult = await api.bot.start(selectedBot);
            if (!startResult?.ok) appendLog(`[${selectedBot}] ${startResult?.error || 'Nie udało się uruchomić bota'}`, 'error', selectedBot);
            break;
        }
        case 'stop':     await api.bot.stop(selectedBot); break;
        case 'stay':     await api.bot.stay(selectedBot); break;
        case 'stopStay': await api.bot.stopStay(selectedBot); break;
        case 'toggleTpa': {
            const st = botStatuses.find((s) => s.name.toLowerCase() === selectedBot.toLowerCase());
            await api.bot.tpa(selectedBot, !(st && st.acceptTpa));
            break;
        }
        case 'toggleMute': {
            const sm = botStatuses.find((s) => s.name.toLowerCase() === selectedBot.toLowerCase());
            await api.bot.mute(selectedBot, !(sm && sm.muted));
            break;
        }
        case 'remove': {
            if (!confirm(`Remove bot "${selectedBot}"?`)) return;
            await api.bot.remove(selectedBot);
            await api.config.removeBot(selectedBot);
            selectedBot = null;
            currentBotDef = null;
            botDetail.classList.add('hidden');
            await refreshBotList();
            break;
        }
    }
});

// ================================================================
//  HEADER BUTTONS
// ================================================================
$('#btn-start-all').addEventListener('click', () => api.bot.startAll());
$('#btn-stop-all').addEventListener('click', () => api.bot.stopAll());
$('#btn-stay-all').addEventListener('click', () => api.bot.stayAll());
$('#btn-unstay-all').addEventListener('click', () => api.bot.stopStayAll());
$('#btn-settings').addEventListener('click', openSettings);
$('#window-minimize').addEventListener('click', () => api.window.minimize());
$('#window-maximize').addEventListener('click', () => api.window.maximize());
$('#window-close').addEventListener('click', () => api.window.close());

// ================================================================
//  CHAT INPUT
// ================================================================
const chatInput = $('#chat-input');
$('#chat-send').addEventListener('click', sendChat);
chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });

let pendingSentChat = null;

async function sendChat() {
    const text = chatInput.value.trim();
    if (!text || !selectedBot) return;
    pendingSentChat = { bot: selectedBot.toLowerCase(), text };
    const result = await api.bot.chat(selectedBot, text);
    if (result.ok) {
        appendLog(`[${selectedBot}] → ${text}`, 'success', selectedBot);
        chatInput.value = '';
    } else {
        appendLog(`[${selectedBot}] Chat error: ${result.error}`, 'error', selectedBot);
        pendingSentChat = null;
    }
    setTimeout(() => { pendingSentChat = null; }, 3000);
}

// ================================================================
//  LOG
// ================================================================
const MAX_LOG_LINES = 500;

const dashboardLogs = [];
const botLogs = new Map();

function normalizeBotName(name) {
    return String(name || '').toLowerCase();
}

function getBotLogs(name) {
    const key = normalizeBotName(name);
    if (!botLogs.has(key)) botLogs.set(key, []);
    return botLogs.get(key);
}

function appendLog(text, type = '', botName = null) {
    const entry = { text, type, time: new Date().toLocaleTimeString() };

    dashboardLogs.push(entry);
    if (dashboardLogs.length > MAX_LOG_LINES) dashboardLogs.shift();

    if (botName) {
        const botEntries = getBotLogs(botName);
        botEntries.push(entry);
        if (botEntries.length > MAX_LOG_LINES) botEntries.shift();
    }

    renderActiveLogs();
}

function renderActiveLogs() {
    const entries = !dashboardPanel.classList.contains('hidden')
        ? dashboardLogs
        : (selectedBot ? getBotLogs(selectedBot) : []);

    logOutput.innerHTML = '';
    for (const entry of entries) {
        const line = document.createElement('div');
        line.className = 'log-line' + (entry.type ? ` ${entry.type}` : '');
        line.textContent = `[${entry.time}] ${entry.text}`;
        logOutput.appendChild(line);
    }
    logOutput.scrollTop = logOutput.scrollHeight;
}

$('#btn-clear-log').addEventListener('click', () => {
    if (!dashboardPanel.classList.contains('hidden')) {
        dashboardLogs.length = 0;
    } else if (selectedBot) {
        getBotLogs(selectedBot).length = 0;
    }
    renderActiveLogs();
});

api.on('bot:log', (name, msg) => appendLog(msg, '', name));
api.on('bot:state', (name, state, detail) => {
    const important = ['connecting', 'registering', 'kicked', 'disconnected', 'mode_selected'];
    if (state === 'mode_selected') {
        appendLog(`[${name}] → Bot in game`, 'success', name);
    } else if (debugEnabled || important.includes(state)) {
        appendLog(`[${name}] → ${state}${detail ? ` (${detail})` : ''}`, 'info', name);
    }
});
api.on('bot:kicked', (name, reason) => appendLog(`[${name}] ⛔ KICKED: ${reason}`, 'error', name));
api.on('bot:end', (name, reason) => appendLog(`[${name}] ⛔ DISCONNECTED: ${reason}`, 'error', name));
api.on('bot:error', (name, err) => appendLog(`[${name}] ❌ ERROR: ${err}`, 'error', name));
api.on('bot:added', () => refreshBotList());
api.on('bot:removed', (name) => { appendLog(`[${name}] Removed`, 'info'); refreshBotList(); });

// ================================================================
//  SETTINGS MODAL
// ================================================================
async function openSettings() {
    const config = await api.config.get();
    const s = config.server || {};
    const st = config.settings || {};

    $('#set-host').value = s.host || '';
    $('#set-port').value = s.port || '';
    $('#set-version').value = s.version || '';
    $('#set-stay-vd').value = st.stayViewDistance || 2;
    $('#set-stay-interval').value = st.stayIntervalSec || 15;
    $('#set-reconnect').checked = !!st.autoReconnect;
    $('#set-anarchia-password').checked = st.enforceAnarchiaPasswordRequirements !== false;
    $('#set-reconnect-delay').value = st.reconnectDelay || 5000;
    $('#set-join-delay').value = st.joinDelayMs || 12000;
    $('#set-debug').checked = st.debug === true;

    enforceAnarchiaPasswordRequirements = st.enforceAnarchiaPasswordRequirements !== false;
    $('#set-anarchia-password').checked = enforceAnarchiaPasswordRequirements;

    debugEnabled = st.debug === true;
    $('#set-debug').checked = debugEnabled;

    settingsModal.classList.remove('hidden');
}

$('#settings-close').addEventListener('click', () => settingsModal.classList.add('hidden'));
$('#settings-save').addEventListener('click', async () => {
    await api.config.updateServer({
        host: $('#set-host').value,
        port: Number($('#set-port').value) || 25565,
        version: $('#set-version').value
    });
    enforceAnarchiaPasswordRequirements = $('#set-anarchia-password').checked;
    await api.config.updateSettings({
        stayViewDistance: Number($('#set-stay-vd').value) || 2,
        stayIntervalSec: Number($('#set-stay-interval').value) || 15,
        autoReconnect: $('#set-reconnect').checked,
        enforceAnarchiaPasswordRequirements,
        reconnectDelay: Number($('#set-reconnect-delay').value) || 5000,
        joinDelayMs: Number($('#set-join-delay').value) || 12000,
        debug: $('#set-debug').checked,
    });
    settingsModal.classList.add('hidden');
    appendLog('Settings saved ✅', 'success');
});

settingsModal.addEventListener('click', (e) => { if (e.target === settingsModal) settingsModal.classList.add('hidden'); });
addBotModal.addEventListener('click', (e) => { if (e.target === addBotModal) addBotModal.classList.add('hidden'); });

// ================================================================
//  ADD BOT MODAL
// ================================================================
$('#btn-add-bot').addEventListener('click', () => {
    $('#add-username').value = 'new-bot';
    $('#add-password').value = '';
    $('#add-password-error').textContent = '';
    $('#add-password-error').style.color = '';
    addBotModal.classList.remove('hidden');
});

$('#add-bot-close').addEventListener('click', () => addBotModal.classList.add('hidden'));
$('#add-bot-save').addEventListener('click', async () => {
    const username = $('#add-username').value.trim();
    const password = $('#add-password').value;

    if (!username || !password) return;

    const config = await api.config.get();
    const duplicate = (config.bots || []).some((bot) =>
        String(bot.username || '').trim().toLowerCase() === username.toLowerCase()
    );
    if (duplicate) {
        showPasswordError($('#add-password-error'), `Bot o nicku „${username}” już istnieje.`);
        return;
    }

    if (!validatePassword(password)) {
        showPasswordError($('#add-password-error'));
        return;
    }

    const addResult = await api.config.addBot(username, password);
    if (!addResult?.ok) {
        showPasswordError($('#add-password-error'), addResult?.error);
        return;
    }

    addBotModal.classList.add('hidden');
    await refreshBotList();
    appendLog(`Bot "${username}" added to config`, 'success');
});

// ================================================================
//  PASSWORD VALIDATION
// ================================================================
const PASSWORD_REQUIREMENTS = 'To hasło nie spełnia wymagań dla serwera anarchia.gg: wymagane 14–32 znaki, duża i mała litera, cyfra oraz znak specjalny.';

function validatePassword(password) {
    if (!enforceAnarchiaPasswordRequirements) return true;
    const value = String(password || '');
    return value.length >= 14
        && value.length <= 32
        && /[A-Z]/.test(value)
        && /[a-z]/.test(value)
        && /\d/.test(value)
        && /[^A-Za-z0-9\s]/.test(value);
}

function showPasswordError(element, message = PASSWORD_REQUIREMENTS) {
    element.textContent = `❌ ${message}`;
    element.style.color = 'var(--danger)';
}

// ================================================================
//  DASHBOARD VIEW
// ================================================================
$('#tab-dashboard').addEventListener('click', async () => {
    settingsModal.classList.add('hidden');
    addBotModal.classList.add('hidden');

    selectedBot = null;
    currentBotDef = null;

    botDetail.classList.add('hidden');
    dashboardPanel.classList.remove('hidden');
    $('#tab-dashboard').classList.add('active');

    await refreshBotList();
    renderActiveLogs();
});

function renderDashboard(configBots = []) {
    const statusMap = {};
    for (const s of botStatuses) statusMap[s.name.toLowerCase()] = s;

    dashboardSummary.textContent = `${configBots.length} bot${configBots.length === 1 ? '' : 's'}`;
    dashboardBots.innerHTML = '';

    for (const def of configBots) {
        const status = statusMap[def.username.toLowerCase()];
        const state = status ? displayBotState(status.state) : 'ready';
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'dashboard-bot-card';
        card.innerHTML = `<strong>${def.username}</strong><span>${state}</span>`;
        card.addEventListener('click', async () => {
            selectedBot = def.username;
            currentBotDef = await api.config.getBotDef(def.username);
            dashboardPanel.classList.add('hidden');
            botDetail.classList.remove('hidden');
            $('#tab-dashboard').classList.remove('active');
            loadBotDetail();
            renderBotDetail();
            renderActiveLogs();
        });
        dashboardBots.appendChild(card);
    }
}
