'use strict';
/**
 * preload.js – Secure bridge between renderer and main process
 */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('anabot', {
    // Config
    config: {
        get: () => ipcRenderer.invoke('config:get'),
        getServer: () => ipcRenderer.invoke('config:getServer'),
        updateServer: (data) => ipcRenderer.invoke('config:updateServer', data),
        getSettings: () => ipcRenderer.invoke('config:getSettings'),
        updateSettings: (data) => ipcRenderer.invoke('config:updateSettings', data),
        getBots: () => ipcRenderer.invoke('config:getBots'),
        getBotDef: (username) => ipcRenderer.invoke('config:getBotDef', username),
        addBot: (username, password) => ipcRenderer.invoke('config:addBot', username, password),
        removeBot: (username) => ipcRenderer.invoke('config:removeBot', username),
        updateBot: (oldUsername, newDef) => ipcRenderer.invoke('config:updateBot', oldUsername, newDef),
        reload: () => ipcRenderer.invoke('config:reload')
    },

    // Bot control
    bot: {
        statuses: () => ipcRenderer.invoke('bot:statuses'),
        start: (username) => ipcRenderer.invoke('bot:start', username),
        stop: (username) => ipcRenderer.invoke('bot:stop', username),
        remove: (username) => ipcRenderer.invoke('bot:remove', username),
        stay: (username, opts) => ipcRenderer.invoke('bot:stay', username, opts),
        stopStay: (username) => ipcRenderer.invoke('bot:stopStay', username),
        tpa: (username, enable) => ipcRenderer.invoke('bot:tpa', username, enable),
        chat: (username, text) => ipcRenderer.invoke('bot:chat', username, text),
        mute: (username, enable) => ipcRenderer.invoke('bot:mute', username, enable),
        powerSave: (username, enable) => ipcRenderer.invoke('bot:powerSave', username, enable),
        startAll: () => ipcRenderer.invoke('bot:startAll'),
        stopAll: () => ipcRenderer.invoke('bot:stopAll'),
        stayAll: (opts) => ipcRenderer.invoke('bot:stayAll', opts),
        stopStayAll: () => ipcRenderer.invoke('bot:stopStayAll')
    },

    // Window control
    window: {
        minimize: () => ipcRenderer.invoke('window:minimize'),
        maximize: () => ipcRenderer.invoke('window:maximize'),
        close: () => ipcRenderer.invoke('window:close')
    },

    // Events from main → renderer
    on: (channel, callback) => {
        const validChannels = [
            'bot:log', 'bot:state', 'bot:chat', 'bot:kicked',
            'bot:end', 'bot:error', 'bot:added', 'bot:removed'
        ];
        if (validChannels.includes(channel)) {
            const listener = (_event, ...args) => callback(...args);
            ipcRenderer.on(channel, listener);
            return () => ipcRenderer.removeListener(channel, listener);
        }
    }
});
