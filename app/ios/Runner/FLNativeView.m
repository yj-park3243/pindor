//
//  FLNativeView.m
//  Runner
//
#import "FLNativeView.h"

// Cauly 는 device 전용 — 시뮬레이터에선 구현 전체를 제외한다(헤더와 동일 가드).
#if !TARGET_OS_SIMULATOR

/**
 Flutter Native View 생성을 위한 클래스
 */
@implementation FLNativeViewFactory {
    NSObject<FlutterBinaryMessenger>* _messenger;
    FLNativeView* _flNativeView;
}

- (instancetype)initWithMessenger:(NSObject<FlutterBinaryMessenger>*)messenger {
  self = [super init];
  if (self) {
    _messenger = messenger;
  }
  return self;
}

- (NSObject<FlutterPlatformView>*)createWithFrame:(CGRect)frame
                                   viewIdentifier:(int64_t)viewId
                                        arguments:(id _Nullable)args {

    // 1. Create Flutter Native View
    _flNativeView = [[FLNativeView alloc] initWithFrame:frame
                                        viewIdentifier:viewId
                                             arguments:args
                                        binaryMessenger:_messenger];

    // 2. Set CaulyAdView callbacks to FlutterNativeViewFactory
    _flNativeView.caulyAdView.delegate = self;

    // 3. Start Cauly Ad Banner Request
    [_flNativeView.caulyAdView startBannerAdRequest];

    return _flNativeView;
}

- (NSObject<FlutterMessageCodec>*)createArgsCodec {
    return [FlutterStandardMessageCodec sharedInstance];
}

#pragma - CaulyAdViewDelegate
- (void)didReceiveAd:(CaulyAdView *)adView isChargeableAd:(BOOL)isChargeableAd {
  NSLog(@"[Cauly]didReceiveAd");
}

- (void)didFailToReceiveAd:(CaulyAdView *)adView errorCode:(int)errorCode errorMsg:(NSString *)errorMsg {
  NSLog(@"[Cauly]didFailToReceiveAd : %d(%@)", errorCode, errorMsg);
}

- (void)willShowLandingView:(CaulyAdView *)adView {
  NSLog(@"[Cauly]willShowLandingView");
}

- (void)didCloseLandingView:(CaulyAdView *)adView {
  NSLog(@"[Cauly]didCloseLandingView");
}

#pragma - CaulyNativeAdDelegate
- (void)didReceiveNativeAd:(CaulyNativeAd *)nativeAd isChargeableAd:(BOOL)isChargeableAd{
  NSLog(@"[Cauly]didReceiveNativeAd");
}

-(void)didFailToReceiveNativeAd:(CaulyNativeAd *)nativeAd errorCode:(int)errorCode errorMsg:(NSString *)errorMsg{
  NSLog(@"[Cauly]didFailToReceiveNativeAd");
}

@end


/**
 Flutter Native View 클래스
 */
@implementation FLNativeView {
    UIView *_view;
    CaulyAdView *_caulyAdView;
}

- (instancetype)initWithFrame:(CGRect)frame
               viewIdentifier:(int64_t)viewId
                    arguments:(id _Nullable)args
              binaryMessenger:(NSObject<FlutterBinaryMessenger>*)messenger {

  if (self = [super init]) {

      // 1. create empty UIView
      _view = [[UIView alloc] init];

      // 2. create CaulyAdView
      _caulyAdView = [[CaulyAdView alloc] initWithParentViewController:self];
      _caulyAdView.frame = _view.bounds;

      // 3. Attach CaulyAdView to UIView
      [_view addSubview:_caulyAdView];
      _caulyAdView.frame = _view.bounds;
      [_view bringSubviewToFront:_caulyAdView];
  }
  return self;
}

- (UIView*)view {
  return _view;
}

-(CaulyAdView*)caulyAdView {
    return _caulyAdView;
}

@end

#endif
