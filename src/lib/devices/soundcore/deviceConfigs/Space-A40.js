'use strict';

export default {
    name: 'Soundcore Space A40', // model code: A3936
    pattern: /.*Soundcore Space A40.*/,
    modelCode: '3936',
    batteryDual: true,
    batteryCase: true,
    batteryMaxLevel: 5,
    caseBatteryMaxLevel: 10,
    ambientSoundControl: true,
    // Can't notice any difference when switching NC modes, but I can't notice
    // it with OpenSCQ30 either, so hiding the UI
    noiseCancellingSubModes: true,
    noiseCancellingSubModesUiHidden: true,
    albumArtIcon: 'earbuds',
    budsIcon: 'earbuds',
    case: 'case-oval',
};
