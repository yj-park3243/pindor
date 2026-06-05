import UIKit
import Flutter
import FirebaseCore
import UserNotifications

@main
@objc class AppDelegate: FlutterAppDelegate {
    override func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
    ) -> Bool {
        FirebaseApp.configure()
        GeneratedPluginRegistrant.register(with: self)

        // Flutter ↔ Native bridge: 앱 아이콘 배지/전달된 알림 초기화
        let controller = window?.rootViewController as? FlutterViewController
        if let controller = controller {
            let channel = FlutterMethodChannel(
                name: "kr.pins/badge",
                binaryMessenger: controller.binaryMessenger
            )
            channel.setMethodCallHandler { (call, result) in
                if call.method == "clearBadge" {
                    if #available(iOS 16.0, *) {
                        UNUserNotificationCenter.current().setBadgeCount(0) { _ in }
                    } else {
                        DispatchQueue.main.async {
                            UIApplication.shared.applicationIconBadgeNumber = 0
                        }
                    }
                    UNUserNotificationCenter.current().removeAllDeliveredNotifications()
                    result(nil)
                } else {
                    result(FlutterMethodNotImplemented)
                }
            }

            // Cauly 광고 설정 채널 — Flutter 의 CaulyBannerCard 가 initialize 호출.
            // Cauly 는 device 전용(libCauly arm64) 이라 시뮬레이터에선 제외한다.
            #if !targetEnvironment(simulator)
            let caulyChannel = FlutterMethodChannel(
                name: "samples.flutter.dev/caulyIos",
                binaryMessenger: controller.binaryMessenger
            )
            caulyChannel.setMethodCallHandler { (call, result) in
                if call.method == "initialize" {
                    let args = call.arguments as? [String: Any]
                    let code = (args?["code"] as? String) ?? ""
                    if let setting = CaulyAdSetting.global() {
                        setting.appCode = code
                        setting.adSize = CaulyAdSize_IPhone
                        setting.reloadTime = CaulyReloadTime_30
                        setting.animType = CaulyAnimNone
                        setting.useDynamicReloadTime = (args?["useDynamicReload"] as? Bool) ?? true
                        setting.closeOnLanding = (args?["closeLanding"] as? Bool) ?? true
                    }
                    result("ok")
                } else {
                    result(FlutterMethodNotImplemented)
                }
            }
            #endif
        }

        // Cauly 배너 PlatformView ("bannerViewType") 등록 (device 전용 — 시뮬 제외)
        #if !targetEnvironment(simulator)
        if let registrar = self.registrar(forPlugin: "CaulyBannerPlugin"),
           let factory = FLNativeViewFactory(messenger: registrar.messenger()) {
            registrar.register(factory, withId: "bannerViewType")
        }
        #endif

        return super.application(application, didFinishLaunchingWithOptions: launchOptions)
    }
}
