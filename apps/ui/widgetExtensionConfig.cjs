const widgetExtensionTarget = 'ExpoWidgetsTarget';

const widgetExtension = {
    widgetName: 'HappierWidgetExtension',
    sourceFiles: [
        './widgets/native/HappierActivityDesign.swift',
        './widgets/native/HappierFocusLiveActivityView.swift',
        './widgets/native/HappierActivityWidgets.swift',
        './widgets/native/HappierWidgetTemplates.swift',
        './widgets/native/HappierWidgetGallery.swift',
    ],
};

module.exports = { widgetExtensionTarget, widgetExtension };
