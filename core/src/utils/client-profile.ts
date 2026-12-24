export {};
const { CONFIG, DEFAULT_WX_CLIENT_VERSION } = require('../config/config');

function getClientVersion(): string {
    return String(CONFIG.wxClientVersion || '').trim() || DEFAULT_WX_CLIENT_VERSION;
}

function getLoginDeviceInfo(clientVersion = getClientVersion()): Record<string, any> {
    const device = CONFIG.deviceInfo || {};
    const info: Record<string, any> = {
        client_version: clientVersion,
        sys_software: device.sysSoftware || 'Windows',
    };
    if (device.network) info.network = String(device.network);
    if (device.deviceId) info.device_id = String(device.deviceId);
    const memory = Number(device.memory);
    if (Number.isSafeInteger(memory) && memory > 0) info.memory = memory;
    return info;
}

module.exports = { getClientVersion, getLoginDeviceInfo };
