import GObject from 'gi://GObject';

import {createLogger} from '../logger.js';
import {SocketHandler} from '../socketByProfile.js';
import {
    Direction, Command, AmbientSoundMode, ManualNoiseCanceling, AdaptiveNoiseCanceling,
    A3936NoiseCancelingMode
} from './soundcoreConfig.js';

const HEADER_LEN = 5;
const COMMAND_LEN = 2;
const LENGTH_LEN = 2;
const CHECKSUM_LEN = 1;
const MIN_PACKET = HEADER_LEN + COMMAND_LEN + LENGTH_LEN + CHECKSUM_LEN;

/**
Soundcore module for Bluetooth battery meter service to provide,
battery information and ANC mode on devices that support it.

Credits:
https://github.com/Oppzippy/OpenSCQ30
Kyle Scheuing

State parsing strategy:
On RequestState (01 01) the device responds with a single state-update
packet whose body concatenates every supported feature back-to-back. The
buds do NOT spontaneously push 01 03 / 01 04 battery updates on connect —
the 01 01 reply is the only source of first-connect battery state.

Battery sits at a fixed offset across all observed Soundcore models:
  body[0..2]   TwsStatus (host_device, is_connected)
  body[2..6]   DualBattery: left_level, right_level, left_charging,
                            right_charging  (or just first two for single-
                            battery models)
So we parse battery out of the 01 01 body unconditionally.

Sound mode lives much deeper in the body and its offset depends on
variable-length earlier fields (firmware, serial, EQ, hear-id, etc.) that
differ per model. For initial sound-mode state we rely on the 06 01
SOUND_MODE_UPDATE push that the device emits whenever the mode changes
(button press, in-app toggle, etc.). If a model needs the initial sound
mode from the 01 01 body, add a per-model offset table; OpenSCQ30's
per-model state_update_packet.rs files (e.g. devices/soundcore/a3936/
packets/state_update_packet.rs) document the field order and
common/structures/ documents each field's byte width.
**/

export const SoundcoreSocket = GObject.registerClass({
    GTypeName: 'BudsLink_SoundcoreSocket',
}, class SoundcoreSocket extends SocketHandler {
    _init(devicePath, profileManager, profile, modelData, callbacks) {
        super._init(devicePath, profileManager, profile);
        const identifier = devicePath.slice(-2);
        const tag = `SoundcoreSocket-${identifier}`;
        this._log = createLogger(tag);
        this._callbacks = callbacks;

        this._battProps = {
            battery1Level: 0,
            battery1Status: '',
            battery2Level: 0,
            battery2Status: '',
            battery3Level: 0,
            battery3Status: '',
        };

        this._batteryDualSupported = modelData.batteryDual ?? false;
        this._batteryCaseSupported = modelData.batteryCase ?? false;
        this._batterySingleSupported = modelData.batterySingle ?? false;
        // Soundcore reports battery as 0..maxLevel (typically 5 for buds, 10 for case);
        // scale to a 0..100 percentage before handing off.
        this._batteryMaxLevel = modelData.batteryMaxLevel ?? 5;
        this._caseBatteryMaxLevel = modelData.caseBatteryMaxLevel ?? 10;
        this._ambientSoundControlSupported = modelData.ambientSoundControl ?? false;
        this._noiseCancellingSubModes = modelData.noiseCancellingSubModes ?? false;

        this._halfPacket = null;

        this.startSocket();
    }

    _encodePacket(command, body = []) {
        const totalLength = HEADER_LEN + COMMAND_LEN + LENGTH_LEN + body.length + CHECKSUM_LEN;
        const packet = new Uint8Array(totalLength);
        let offset = 0;

        for (const b of Direction.OUTBOUND)
            packet[offset++] = b;

        packet[offset++] = command[0];
        packet[offset++] = command[1];
        packet[offset++] = totalLength & 0xff;
        packet[offset++] = totalLength >>> 8 & 0xff;

        for (const b of body)
            packet[offset++] = b;

        packet[offset] = this._calcChecksum(packet, offset);
        return packet;
    }

    _calcChecksum(buf, end) {
        let sum = 0;
        for (let i = 0; i < end; i++)
            sum = sum + buf[i] & 0xff;
        return sum;
    }

    _matchesInboundHeader(buf, offset) {
        if (buf.length - offset < HEADER_LEN)
            return false;
        for (let i = 0; i < HEADER_LEN; i++) {
            if (buf[offset + i] !== Direction.INBOUND[i])
                return false;
        }
        return true;
    }

    processData(chunk) {
        let buffer = chunk;
        if (this._halfPacket && this._halfPacket.length > 0) {
            const merged = new Uint8Array(this._halfPacket.length + buffer.length);
            merged.set(this._halfPacket, 0);
            merged.set(buffer, this._halfPacket.length);
            buffer = merged;
            this._halfPacket = null;
        }

        let offset = 0;
        while (buffer.length - offset >= 1) {
            const start = buffer.indexOf(Direction.INBOUND[0], offset);
            if (start === -1)
                return;

            offset = start;

            if (buffer.length - offset < MIN_PACKET) {
                this._halfPacket = buffer.slice(offset);
                return;
            }

            if (!this._matchesInboundHeader(buffer, offset)) {
                offset += 1;
                continue;
            }

            const totalLen = buffer[offset + HEADER_LEN + COMMAND_LEN] |
                buffer[offset + HEADER_LEN + COMMAND_LEN + 1] << 8;

            if (totalLen < MIN_PACKET || totalLen > 1024) {
                offset += 1;
                continue;
            }

            if (buffer.length - offset < totalLen) {
                this._halfPacket = buffer.slice(offset);
                return;
            }

            const frame = buffer.slice(offset, offset + totalLen);

            const expectedChecksum = this._calcChecksum(frame, totalLen - 1);
            if (expectedChecksum !== frame[totalLen - 1]) {
                this._log.info(`Checksum mismatch ${frame[totalLen - 1]} != ${expectedChecksum}`);
                offset += 1;
                continue;
            }

            const command = [frame[HEADER_LEN], frame[HEADER_LEN + 1]];
            const body = frame.slice(HEADER_LEN + COMMAND_LEN + LENGTH_LEN, totalLen - 1);

            this._parseData(command, body);
            offset += totalLen;
        }
    }

    _parseData(command, body) {
        if (command[0] === Command.SOUND_MODE_UPDATE[0] &&
                command[1] === Command.SOUND_MODE_UPDATE[1])
            this._parseSoundModeUpdate(body);
        else if (command[0] === Command.BATTERY_LEVEL_UPDATE[0] &&
                command[1] === Command.BATTERY_LEVEL_UPDATE[1])
            this._parseBatteryLevelUpdate(body);
        else if (command[0] === Command.BATTERY_CHARGING_UPDATE[0] &&
                command[1] === Command.BATTERY_CHARGING_UPDATE[1])
            this._parseBatteryChargingUpdate(body);
        else if (command[0] === Command.STATE_UPDATE[0] &&
                command[1] === Command.STATE_UPDATE[1])
            this._parseStateUpdate(body);
    }

    _scaleBudLevel(raw) {
        return Math.max(0, Math.min(Math.round(raw * 100 / this._batteryMaxLevel), 100));
    }

    _scaleCaseLevel(raw) {
        return Math.max(0, Math.min(Math.round(raw * 100 / this._caseBatteryMaxLevel), 100));
    }

    _parseStateUpdate(body) {
        // body[0..2] = TwsStatus (skip), body[2..6] = DualBattery
        // (left_level, right_level, left_charging, right_charging).
        // See class header comment for the full body layout rationale.
        if (body.length < 4)
            return;


        const levelOffset = 2;
        const chargingOffset = this._batteryDualSupported ? 4 : 3;

        if (this._batteryDualSupported && body.length >= levelOffset + 4) {
            this._battProps.battery1Level = this._scaleBudLevel(body[levelOffset]);
            this._battProps.battery2Level = this._scaleBudLevel(body[levelOffset + 1]);
            this._battProps.battery1Status =
                body[chargingOffset] === 0x01 ? 'charging' : 'discharging';
            this._battProps.battery2Status =
                body[chargingOffset + 1] === 0x01 ? 'charging' : 'discharging';
        } else if (this._batterySingleSupported && body.length >= levelOffset + 2) {
            this._battProps.battery1Level = this._scaleBudLevel(body[levelOffset]);
            this._battProps.battery1Status =
                body[chargingOffset] === 0x01 ? 'charging' : 'discharging';
        }

        this._callbacks?.updateBatteryProps?.(this._battProps);
    }

    _parseBatteryLevelUpdate(body) {
        if (body.length < 1)
            return;


        if (this._batteryDualSupported && body.length >= 2) {
            this._battProps.battery1Level = this._scaleBudLevel(body[0]);
            this._battProps.battery2Level = this._scaleBudLevel(body[1]);
        } else if (this._batterySingleSupported) {
            this._battProps.battery1Level = this._scaleBudLevel(body[0]);
        }

        if (this._batteryCaseSupported && this._batteryDualSupported && body.length >= 3)
            this._battProps.battery3Level = this._scaleCaseLevel(body[2]);
        else if (this._batteryCaseSupported && this._batterySingleSupported && body.length >= 2)
            this._battProps.battery3Level = this._scaleCaseLevel(body[1]);


        this._callbacks?.updateBatteryProps?.(this._battProps);
    }

    _parseBatteryChargingUpdate(body) {
        if (body.length < 1)
            return;


        if (this._batteryDualSupported && body.length >= 2) {
            this._battProps.battery1Status = body[0] === 0x01 ? 'charging' : 'discharging';
            this._battProps.battery2Status = body[1] === 0x01 ? 'charging' : 'discharging';
        } else if (this._batterySingleSupported) {
            this._battProps.battery1Status = body[0] === 0x01 ? 'charging' : 'discharging';
        }

        this._callbacks?.updateBatteryProps?.(this._battProps);
    }

    _parseSoundModeUpdate(body) {
        if (!this._ambientSoundControlSupported)
            return;

        if (body.length < 1)
            return;


        const ambientMode = body[0];
        if (!Object.values(AmbientSoundMode).includes(ambientMode))
            return;

        let manualNc = ManualNoiseCanceling.STRONG;
        let adaptiveNc = AdaptiveNoiseCanceling.LOW;
        let ncMode = A3936NoiseCancelingMode.MANUAL;

        if (this._noiseCancellingSubModes && body.length >= 4) {
            manualNc = (body[1] & 0xf0) >>> 4;
            adaptiveNc = body[1] & 0x0f;
            ncMode = body[3];
        }

        this._callbacks?.updateSoundMode?.(ambientMode, ncMode, manualNc, adaptiveNc);
    }

    setSoundMode(ambientMode, ncMode, manualNc, adaptiveNc) {
        this._log.info(
            `SET SoundMode: Ambient: ${ambientMode} NC: ${ncMode} ` +
            `Manual: ${manualNc} Adaptive: ${adaptiveNc}`);

        const ncByte = (manualNc & 0x0f) << 4 | adaptiveNc & 0x0f;
        const body = this._noiseCancellingSubModes
            ? [ambientMode, ncByte, 0x00, ncMode, 0x00, 0x00]
            : [ambientMode, 0x00, 0x00, 0x00];

        this.sendMessage(this._encodePacket(Command.SET_SOUND_MODE, body));
    }

    _requestState() {
        this.sendMessage(this._encodePacket(Command.REQUEST_STATE));
    }

    postConnectInitialization() {
        this._requestState();
    }
});
