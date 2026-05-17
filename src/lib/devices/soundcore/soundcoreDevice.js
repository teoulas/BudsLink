'use strict';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import {gettext as _} from 'gettext';

import {createLogger} from '../logger.js';
import {getBluezDeviceProxy} from '../../bluezDeviceProxy.js';
import {buds2to1BatteryLevel, validateProperties, launchConfigureWindow} from '../deviceUtils.js';
import {createConfig, createProperties, DataHandler} from '../../dataHandler.js';
import {SoundcoreSocket} from './soundcoreSocket.js';
import {
    SoundcoreConfiguration, vendorUuidForModel, AmbientSoundMode, ManualNoiseCanceling,
    A3936NoiseCancelingMode
} from './soundcoreConfig.js';

export const DeviceTypeSoundcore = 'soundcore';

export function isSoundcore(bluezDeviceProxy, _uuids) {
    const bluezProps = ['Name'];
    let supported = 'no';

    const name = bluezDeviceProxy.Name;
    if (!name) {
        supported = 'pending';
        return {supported, bluezProps};
    }

    const isCompatible = SoundcoreConfiguration.some(model =>
        model.pattern && model.pattern.test(name)
    );
    if (isCompatible)
        supported = 'yes';

    return {supported, bluezProps};
}

export const SoundcoreDevice = GObject.registerClass({
    GTypeName: 'BudsLink_SoundcoreDevice',
}, class SoundcoreDevice extends GObject.Object {
    _init(settings, devicePath, alias, extPath, profileManager, updateDeviceMapCb) {
        super._init();
        const identifier = devicePath.slice(-2);
        const tag = `SoundcoreDevice-${identifier}`;
        this._log = createLogger(tag);
        this._log.info('------------------- SoundcoreDevice init -------------------');
        this._settings = settings;
        this._devicePath = devicePath;
        this._alias = alias;
        this._extPath = extPath;
        this._profileManager = profileManager;
        this.updateDeviceMapCb = updateDeviceMapCb;

        this._initialize(profileManager);
    }

    _initialize(profileManager) {
        this._bluezDeviceProxy = getBluezDeviceProxy(this._devicePath);
        const name = this._bluezDeviceProxy.Name;

        const modelData = SoundcoreConfiguration.find(model =>
            model.pattern && model.pattern.test(name)
        );

        if (!modelData)
            return;

        this._log.info(`Configuration: ${JSON.stringify(modelData, null, 2)}`);

        this._config = createConfig();
        this._props = createProperties();
        this._ambientMode = AmbientSoundMode.NORMAL;
        this._ncMode = A3936NoiseCancelingMode.MANUAL;
        this._manualNc = ManualNoiseCanceling.STRONG;
        this._adaptiveNc = 0;

        this._callbacks = {
            updateBatteryProps: this.updateBatteryProps.bind(this),
            updateSoundMode: this.updateSoundMode.bind(this),
        };

        this._batteryDualSupported = modelData.batteryDual ?? false;
        this._batteryCaseSupported = modelData.batteryCase ?? false;
        this._batterySingleSupported = modelData.batterySingle ?? false;

        this._ambientSoundControlSupported = modelData.ambientSoundControl ?? false;
        this._noiseCancellingSubModesSupported = modelData.noiseCancellingSubModes ?? false;
        // Some models accept the 6-byte sound-mode body (so we keep subModes
        // wired in the protocol layer) but the strength values don't audibly
        // differ on the device — hide the radios when that's the case.
        this._noiseCancellingSubModesUiHidden =
            modelData.noiseCancellingSubModesUiHidden ?? false;

        this._config.commonIcon = modelData.budsIcon;
        this._config.albumArtIcon = modelData.albumArtIcon;
        this._config.showSettingsButton = true;

        this._commonIcon = modelData.budsIcon;

        if (this._batteryCaseSupported)
            this._caseIcon = `${modelData.case}`;

        if (this._ambientSoundControlSupported) {
            this._config.toggle1Title = _('Noise Control');
            this._config.toggle1Button1Icon = 'bbm-anc-off-symbolic.svg';
            this._config.toggle1Button1Name = _('Off');
            this._config.toggle1Button2Icon = 'bbm-transperancy-symbolic.svg';
            this._config.toggle1Button2Name = _('Ambient');
            this._config.toggle1Button3Icon = 'bbm-anc-on-symbolic.svg';
            this._config.toggle1Button3Name = _('Noise Cancellation');

            if (this._noiseCancellingSubModesSupported && !this._noiseCancellingSubModesUiHidden) {
                this._config.optionsBox1 = ['radio-button'];
                this._config.box1RadioTitle = _('Noise Cancellation Strength');
                this._config.box1RadioButton = [_('Weak'), _('Moderate'), _('Strong')];
            }
        }

        this._createDefaultSettings(modelData.name);

        const devicesList = this._settings.get_strv('soundcore-list').map(JSON.parse);

        if (devicesList.length === 0 ||
                !devicesList.some(device => device.path === this._devicePath)) {
            this._addPropsToSettings(devicesList);
        } else {
            validateProperties(this._settings, 'soundcore-list', devicesList,
                this._defaultsDeviceSettings, this._devicePath);
        }

        this._updateInitialValues();
        this._monitorSoundcoreListGsettings(true);
        this._updateIcons();

        const profile = {
            type: `${DeviceTypeSoundcore}${modelData.modelCode}`,
            uuid: vendorUuidForModel(modelData.modelCode),
        };

        this._soundcoreSocket = new SoundcoreSocket(
            this._devicePath,
            profileManager,
            profile,
            modelData,
            this._callbacks
        );
    }

    _updateIcons() {
        this._config.commonIcon = this._commonIcon;
        this._config.albumArtIcon = this._commonIcon;

        this._config.battery1ShowOnDisconnect = true;
        if (this._batteryDualSupported) {
            this._config.battery2ShowOnDisconnect = true;
            this._config.battery1Icon = `${this._commonIcon}-left`;
            this._config.battery2Icon = `${this._commonIcon}-right`;
        } else {
            this._config.battery1Icon = this._commonIcon;
        }

        if (this._batteryCaseSupported)
            this._config.battery3Icon = this._caseIcon;

        this.dataHandler?.setConfig(this._config);
    }

    _createDefaultSettings(name) {
        this._defaultsDeviceSettings = {
            path: this._devicePath,
            name,
            alias: this._alias,
            icon: this._commonIcon,
            'fw-version': '',

            ...this._batteryCaseSupported && {
                'case': this._caseIcon,
            },
        };
    }

    _addPropsToSettings(devicesList) {
        devicesList.push(this._defaultsDeviceSettings);
        this._settings.set_strv('soundcore-list', devicesList.map(JSON.stringify));
    }

    _updateInitialValues() {
        const devicesList = this._settings.get_strv('soundcore-list').map(JSON.parse);
        const existingPathIndex = devicesList.findIndex(item => item.path === this._devicePath);
        if (existingPathIndex === -1)
            return;

        this._settingsItems = devicesList[existingPathIndex];

        this._commonIcon = this._settingsItems['icon'];

        if (this._batteryCaseSupported)
            this._caseIcon = this._settingsItems['case'];
    }

    _updateGsettingsProps() {
        const devicesList = this._settings.get_strv('soundcore-list').map(JSON.parse);
        const existingPathIndex = devicesList.findIndex(item => item.path === this._devicePath);
        if (existingPathIndex === -1)
            return;

        this._settingsItems = devicesList[existingPathIndex];

        const icon = this._settingsItems['icon'];
        if (this._commonIcon !== icon) {
            this._commonIcon = icon;
            this._updateIcons();
        }

        if (this._batteryCaseSupported) {
            const caseIcon = this._settingsItems['case'];
            if (this._caseIcon !== caseIcon) {
                this._caseIcon = caseIcon;
                this._updateIcons();
            }
        }
    }

    _monitorSoundcoreListGsettings(monitor) {
        if (monitor) {
            if (this._settingsHandlerId)
                this._settings?.disconnect(this._settingsHandlerId);

            this._settingsHandlerId = this._settings?.connect('changed::soundcore-list', () =>
                this._updateGsettingsProps());
        } else {
            if (this._settingsHandlerId)
                this._settings?.disconnect(this._settingsHandlerId);
            this._settingsHandlerId = null;
        }
    }

    _updateGsettings() {
        this._monitorSoundcoreListGsettings(false);

        const currentList = this._settings.get_strv('soundcore-list').map(JSON.parse);
        const index = currentList.findIndex(d => d.path === this._devicePath);

        if (index !== -1) {
            currentList[index] = this._settingsItems;
            this._settings.set_strv('soundcore-list', currentList.map(JSON.stringify));
        }

        this._monitorSoundcoreListGsettings(true);
    }

    _startConfiguration(battInfo) {
        const bat1level = battInfo.battery1Level ?? 0;
        const bat2level = battInfo.battery2Level ?? 0;
        const bat3level = battInfo.battery3Level ?? 0;

        if (bat1level <= 0 && bat2level <= 0 && bat3level <= 0)
            return;

        this._battInfoRecieved = true;

        this.dataHandler = new DataHandler(this._config, this._props);

        this.updateDeviceMapCb(this._devicePath, this.dataHandler);

        this._props.toggle1Visible = this._ambientSoundControlSupported;

        this._dataHandlerId = this.dataHandler.connect(
            'ui-action', (o, command, value) => {
                if (command === 'toggle1State')
                    this._toggle1ButtonClicked(value);

                if (command === 'box1RadioButtonState')
                    this._box1RadioButtonStateChanged(value);

                if (command === 'settingsButtonClicked')
                    this._settingsButtonClicked();
            }
        );
    }

    updateBatteryProps(props) {
        this._props = {...this._props, ...props};
        if (!this._battInfoRecieved)
            this._startConfiguration(props);

        if (this._batteryDualSupported)
            this._props.computedBatteryLevel = buds2to1BatteryLevel(props);
        else
            this._props.computedBatteryLevel = props.battery1Level;


        this.dataHandler?.setProps(this._props);
    }

    updateSoundMode(ambientMode, ncMode, manualNc, adaptiveNc) {
        if (!this._ambientSoundControlSupported)
            return;

        this._ambientMode = ambientMode;
        this._ncMode = ncMode;
        this._manualNc = manualNc;
        this._adaptiveNc = adaptiveNc;

        if (ambientMode === AmbientSoundMode.NORMAL) {
            this._props.toggle1State = 1;
            this._props.optionsBoxVisible = 0;
        } else if (ambientMode === AmbientSoundMode.TRANSPARENCY) {
            this._props.toggle1State = 2;
            this._props.optionsBoxVisible = 0;
        } else if (ambientMode === AmbientSoundMode.NOISE_CANCELLING) {
            this._props.toggle1State = 3;
            this._props.optionsBoxVisible =
                this._noiseCancellingSubModesSupported && !this._noiseCancellingSubModesUiHidden ? 1 : 0;
        }

        if (this._noiseCancellingSubModesSupported)
            this._props.box1RadioButtonState = manualNc;

        this.dataHandler?.setProps(this._props);
    }

    _toggle1ButtonClicked(index) {
        if (!this._ambientSoundControlSupported)
            return;

        if (index === 1) {
            this._ambientMode = AmbientSoundMode.NORMAL;
            this._props.optionsBoxVisible = 0;
            this._props.toggle1State = 1;
        } else if (index === 2) {
            this._ambientMode = AmbientSoundMode.TRANSPARENCY;
            this._props.optionsBoxVisible = 0;
            this._props.toggle1State = 2;
        } else if (index === 3) {
            this._ambientMode = AmbientSoundMode.NOISE_CANCELLING;
            this._props.optionsBoxVisible =
                this._noiseCancellingSubModesSupported && !this._noiseCancellingSubModesUiHidden ? 1 : 0;
            this._props.toggle1State = 3;
        }
        this.dataHandler?.setProps(this._props);
        this._soundcoreSocket.setSoundMode(this._ambientMode, this._ncMode,
            this._manualNc, this._adaptiveNc);
    }

    _box1RadioButtonStateChanged(value) {
        if (!this._ambientSoundControlSupported || !this._noiseCancellingSubModesSupported)
            return;

        if (value < ManualNoiseCanceling.WEAK || value > ManualNoiseCanceling.STRONG)
            return;

        if (this._manualNc !== value) {
            this._manualNc = value;
            this._soundcoreSocket.setSoundMode(this._ambientMode, this._ncMode,
                this._manualNc, this._adaptiveNc);
        }
    }

    _settingsButtonClicked() {
        this._configureWindowLauncherCancellable = new Gio.Cancellable();
        launchConfigureWindow(this._devicePath, 'soundcore', this._extPath,
            this._configureWindowLauncherCancellable);
        this._configureWindowLauncherCancellable = null;
    }

    destroy() {
        this._configureWindowLauncherCancellable?.cancel();
        this._configureWindowLauncherCancellable = null;
        this._bluezDeviceProxy = null;
        this._soundcoreSocket?.destroy();
        this._soundcoreSocket = null;

        if (this._dataHandlerId)
            this.dataHandler?.disconnect(this._dataHandlerId);
        this._dataHandlerId = null;
        this.dataHandler = null;
        if (this._settingsHandlerId)
            this._settings?.disconnect(this._settingsHandlerId);
        this._settingsHandlerId = null;
        this._battInfoRecieved = false;
    }
});
