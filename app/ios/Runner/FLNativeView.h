//
//  FLNativeView.h
//  Runner
//
//  Cauly 배너 광고용 Flutter PlatformView (viewType: "bannerViewType")
//
#import <Flutter/Flutter.h>

// Cauly 는 device(iOS) 전용 — libCauly-universal.a 가 arm64-device 라
// 시뮬레이터 빌드에선 링크가 불가하므로 시뮬에선 전체 제외한다.
#if !TARGET_OS_SIMULATOR
#import "Cauly.h"
#import "CaulyAdView.h"
#import "CaulyInterstitialAd.h"
#import "CaulyNativeAd.h"

@interface FLNativeViewFactory : NSObject <FlutterPlatformViewFactory, CaulyAdViewDelegate, CaulyNativeAdDelegate>
- (instancetype)initWithMessenger:(NSObject<FlutterBinaryMessenger>*)messenger;
@end

@interface FLNativeView : NSObject <FlutterPlatformView>

- (instancetype)initWithFrame:(CGRect)frame
               viewIdentifier:(int64_t)viewId
                    arguments:(id _Nullable)args
              binaryMessenger:(NSObject<FlutterBinaryMessenger>*)messenger;

- (UIView*)view;

- (CaulyAdView*)caulyAdView;

@end
#endif
