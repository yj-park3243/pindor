//
//  FLNativeView.h
//  Runner
//
//  Cauly 배너 광고용 Flutter PlatformView (viewType: "bannerViewType")
//
#import <Flutter/Flutter.h>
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
