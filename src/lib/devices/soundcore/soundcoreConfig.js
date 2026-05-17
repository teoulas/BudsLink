'use strict';

import SpaceA40 from './deviceConfigs/Space-A40.js';

export const SoundcoreConfiguration = [
    SpaceA40,
];

export const SoundcoreVendorUuidPrefix = '0cf12d31-fac3-4553-bd80-d6832e7b';
export const SoundcoreSppUuid = '00001101-0000-1000-8000-00805f9b34fb';

export function vendorUuidForModel(modelCode) {
    return `${SoundcoreVendorUuidPrefix}${modelCode.toLowerCase()}`;
}

export const Direction = {
    OUTBOUND: [0x08, 0xee, 0x00, 0x00, 0x00],
    INBOUND:  [0x09, 0xff, 0x00, 0x00, 0x01],
};

export const Command = {
    REQUEST_STATE:           [0x01, 0x01],
    STATE_UPDATE:            [0x01, 0x01],
    BATTERY_LEVEL_UPDATE:    [0x01, 0x03],
    BATTERY_CHARGING_UPDATE: [0x01, 0x04],
    SOUND_MODE_UPDATE:       [0x06, 0x01],
    SET_SOUND_MODE:          [0x06, 0x81],
};

export const AmbientSoundMode = {
    NOISE_CANCELLING: 0x00,
    TRANSPARENCY:     0x01,
    NORMAL:           0x02,
};

export const ManualNoiseCanceling = {
    WEAK:     0x01,
    MODERATE: 0x02,
    STRONG:   0x03,
};

export const AdaptiveNoiseCanceling = {
    LOW:    0x00,
    MEDIUM: 0x01,
    HIGH:   0x02,
};

export const A3936NoiseCancelingMode = {
    MANUAL:   0x00,
    ADAPTIVE: 0x01,
};
