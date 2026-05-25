package kr.pins.spots

import android.content.Intent
import io.flutter.embedding.android.FlutterActivity

class MainActivity : FlutterActivity() {
    /**
     * 카카오 OAuth 콜백(kakao{appKey}://oauth?code=...)은 별도
     * AuthCodeHandlerActivity 에서 처리돼야 하는데, 일부 디바이스/OS 동작에서
     * MainActivity 의 onNewIntent 로 흘러와 Flutter 라우터(GoRouter)에 전달되면
     *   Uri.origin → "Bad state: Origin is only applicable to schemes
     *   http and https"
     * 가 던져져 앱이 크래시한다.
     *
     * 여기서는 카카오 스킴 인텐트의 data 만 비워 Flutter 측에 라우트 변경
     * 신호가 가지 않게 한다. (실제 콜백 처리는 카카오 SDK 가 이미 완료한 상태.)
     */
    override fun onNewIntent(intent: Intent) {
        val scheme = intent.data?.scheme
        if (scheme != null && scheme.startsWith("kakao")) {
            val safe = Intent(intent).apply { data = null }
            super.onNewIntent(safe)
            return
        }
        super.onNewIntent(intent)
    }
}
